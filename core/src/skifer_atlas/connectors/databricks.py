"""Connecteur Databricks : API REST d'exécution de requêtes SQL (plan 0008, ADR 0011).

`POST /api/2.0/sql/statements` sur le SQL warehouse du point d'accès, résultat en
JSON, en ligne. Le warehouse ne renvoie jamais plus de `max_rows + 1` lignes
(`row_limit`) ; au-delà de `max_rows`, la requête est refusée avant de lire les blocs
suivants (`result_too_large`). Le délai et l'annulation passent par
`/statements/{id}/cancel`.
"""

from __future__ import annotations

import datetime
import threading
import time
from decimal import Decimal, InvalidOperation
from typing import Any

from ..masking import mask_secrets
from ..repo.git import RepoError
from .access_points import AccessPoint
from .base import MAX_ROWS, QUERY_TIMEOUT, AuthRejected, QueryResult
from .http import message_of, request

POLL_SECONDS = 1.0
_DONE = {"SUCCEEDED", "FAILED", "CANCELED", "CLOSED"}


def _value(text: str | None, kind: str) -> Any:
    if text is None:
        return None
    try:
        if kind in ("byte", "short", "int", "long"):
            return int(text)
        if kind == "decimal":
            return Decimal(text)
        if kind in ("float", "double"):
            return float(text)
        if kind == "boolean":
            if not isinstance(text, str) or text.lower() not in ("true", "false"):
                raise ValueError("booléen invalide")
            return text.lower() == "true"
        if kind == "date":
            return datetime.date.fromisoformat(text)
        if kind in ("timestamp", "timestamp_ntz"):
            return datetime.datetime.fromisoformat(text)
    except (ValueError, TypeError, InvalidOperation):
        raise RepoError("query_failed", f"Valeur {kind} invalide dans la réponse "
                        "Databricks.") from None
    return text


class DatabricksConnector:
    def __init__(self, point: AccessPoint, token: str):
        self.point = point
        self._token = token

    def _call(self, method: str, path: str, body: Any = None, timeout: float = 60):
        reply = request(method, f"{self.point.base_url}{path}", token=self._token,
                        json_body=body, timeout=timeout)
        message = reply.body.get("message") if isinstance(reply.body, dict) else None
        if (reply.status == 401 or (reply.status == 403 and isinstance(message, str)
                                    and message.lstrip().lower().startswith("invalid access token"))):
            raise AuthRejected
        if reply.status >= 300:
            # Le jeton envoyé est masqué dans ce que Databricks renvoie, avant de le restituer.
            detail = message_of(reply.body, self._token)
            if reply.status == 403:
                raise RepoError("platform_forbidden", f"Accès refusé par Databricks : {detail}")
            if reply.status == 404:
                raise RepoError("platform_not_found", f"Introuvable sur Databricks (warehouse "
                                f"{self.point.warehouse()} ?) : {detail}")
            raise RepoError("query_failed", f"Databricks a répondu HTTP {reply.status} : "
                            f"{detail}")
        return reply.body if isinstance(reply.body, dict) else {}

    def test(self) -> None:
        self.run_aggregate("SELECT 1 AS ok", max_rows=1, timeout=60)

    def run_aggregate(self, sql: str, max_rows: int = MAX_ROWS,
                      timeout: float = QUERY_TIMEOUT,
                      cancel: threading.Event | None = None) -> QueryResult:
        catalog, schema = self.point.catalog_and_schema()
        body = {"statement": sql, "warehouse_id": self.point.warehouse(),
                "wait_timeout": "10s", "on_wait_timeout": "CONTINUE",
                "disposition": "INLINE", "format": "JSON_ARRAY", "row_limit": max_rows + 1}
        if catalog:
            body["catalog"] = catalog
        if schema:
            body["schema"] = schema
        deadline = time.monotonic() + timeout
        reply = self._call("POST", "/api/2.0/sql/statements", body)
        statement = reply.get("statement_id")
        if not isinstance(statement, str) or not statement:
            raise RepoError("query_failed", "Réponse Databricks sans identifiant de requête.")
        while reply.get("status", {}).get("state") not in _DONE:
            if cancel is not None and cancel.is_set():
                self._cancel(statement)
                raise RepoError("query_canceled", "Requête annulée.")
            if time.monotonic() >= deadline:
                self._cancel(statement)
                raise RepoError("query_timeout", f"Requête interrompue après {timeout:g} s.")
            time.sleep(POLL_SECONDS)
            reply = self._call("GET", f"/api/2.0/sql/statements/{statement}")
        status = reply["status"]
        if status["state"] != "SUCCEEDED":
            error = status.get("error") or {}
            text = error.get("message", "") if isinstance(error, dict) else ""
            state = error.get("sql_state") if isinstance(error, dict) else None
            code = error.get("error_code") if isinstance(error, dict) else None
            if (state == "42501" or code == "PERMISSION_DENIED"
                    or str(text).startswith(("[INSUFFICIENT_PERMISSIONS]", "[INSUFFICIENT_PRIVILEGES]",
                                             "[PERMISSION_DENIED]")) or "SQLSTATE: 42501" in str(text)):
                raise RepoError("platform_forbidden", "Lecture refusée par Databricks.")
            if state in ("42P01", "42704") or str(text).startswith(("[TABLE_OR_VIEW_NOT_FOUND]", "[SCHEMA_NOT_FOUND]")):
                raise RepoError("platform_relation_missing", "Table ou schéma introuvable sur Databricks.")
            raise RepoError("query_failed", f"Requête en échec ({status['state']}) : "
                            f"{mask_secrets(str(text), self._token)[:500]}")
        manifest = reply.get("manifest") or {}
        total = manifest.get("total_row_count") or 0
        if total > max_rows or manifest.get("truncated"):
            self._cancel(statement)  # libère le résultat retenu par le warehouse
            raise RepoError("result_too_large", f"Le résultat dépasse {max_rows} lignes : "
                            "seul un résultat agrégé est rapatrié.")
        columns = (manifest.get("schema") or {}).get("columns") or []
        kinds = [str(c.get("type_name", "string")).lower() for c in columns]
        rows: list[tuple] = []
        chunk = reply.get("result") or {}
        while True:
            data = chunk.get("data_array") or []
            if len(rows) + len(data) > max_rows:
                self._cancel(statement)
                raise RepoError("result_too_large", f"Le résultat dépasse {max_rows} lignes.")
            for raw in data:
                if not isinstance(raw, (list, tuple)) or len(raw) != len(kinds):
                    raise RepoError("query_failed", "Ligne incomplète dans la réponse "
                                    "Databricks.")
                rows.append(tuple(_value(v, k) for v, k in zip(raw, kinds, strict=True)))
            following = chunk.get("next_chunk_internal_link")
            if not following:
                break
            chunk = self._call("GET", following)
        if "total_row_count" in manifest and len(rows) != total:
            raise RepoError("query_failed", "Le nombre de lignes reçues diffère du total annoncé par Databricks.")
        return QueryResult([c["name"] for c in columns], kinds, rows)

    def _cancel(self, statement: str | None) -> None:
        if statement:
            try:
                self._call("POST", f"/api/2.0/sql/statements/{statement}/cancel")
            except (RepoError, AuthRejected):
                pass  # au mieux : le warehouse finira par abandonner la requête
