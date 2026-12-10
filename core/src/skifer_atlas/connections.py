"""Mes connexions dans un espace : points d'accès, coffre, OAuth, test, requête (plan 0008).

Le registre des points d'accès se lit dans le clone de l'espace ; les identifiants de
l'utilisateur, dans son coffre, sous `<espace>/<point d'accès>`. L'API ne rend que des
états (`connected`, `expired`, `never`) ; `rest_key` est la seule lecture interne de
clé REST, pour le runner, jamais une route d'API (plan 0036, ADR 0053).

Snowflake (plan 0018) : SSO par le navigateur ou paire de clés, selon le point d'accès.
L'identifiant Snowflake de l'utilisateur et le chemin de sa clé privée vont dans son
registre local (`connectors/logins.py`) ; la passphrase et les jetons de session, au coffre.
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import ValidationError

from .connectors import drafts, logins, oauth
from .connectors import snowflake as snowflake_connector
from .connectors.access_points import FILE, AccessPoint, parse_access_points
from .connectors.base import MAX_ROWS, QUERY_TIMEOUT, AuthRejected, Connector, QueryResult
from .connectors.bigquery import BigQueryConnector
from .connectors.databricks import DatabricksConnector
from .connectors.fabric import FabricConnector
from .connectors.logins import Login
from .connectors.rest_access_points import FILE as REST_FILE
from .connectors.rest_access_points import RestAccessPoint, parse_rest_access_points
from .connectors.snowflake import LIVE, SSO_FLOWS, SnowflakeConnector
from .model.errors import Issue, issues_from_validation_error
from .repo.git import RepoError
from .repo.layout import read_governance
from .vault import Credential, Vault
from .workspaces import repo_dir

SUPPORTED_PLATFORMS = ("databricks", "snowflake", "bigquery", "fabric", "rest")
# Ordre des verrous, toujours : registre des flux (`Flows`/`SsoFlows`), puis verrou du flux, puis
# `_draft_lock`. On ne prend jamais un verrou de registre en tenant `_draft_lock` : le retour du
# navigateur tient celui de son flux et attend `_draft_lock` dans `store`.
_draft_lock = threading.Lock()
_draft_attempts: dict[tuple[str, str], object] = {}
_retiring: set[str] = set()
_generations: dict[str, int] = {}
_refresh_locks = [threading.Lock() for _ in range(64)]


def _new_draft_attempt(key: tuple[str, str]) -> object:
    marker = object()
    with _draft_lock:
        if key[0] in _retiring:
            raise RepoError("not_found", "Espace retiré.")
        _draft_attempts[key] = marker
    return marker


def _store_draft(key: tuple[str, str], marker: object, store: Callable[[], None],
                 generation: int | None = None) -> None:
    """Un flux terminé après « Oublier » ne doit pas recréer le jeton du brouillon."""
    with _draft_lock:
        if (_draft_attempts.get(key) is not marker or key[0] in _retiring or
                (generation is not None and _generations.get(key[0], 0) != generation)):
            raise RepoError("not_found", "Connexion de brouillon oubliée.")
        store()
        _draft_attempts.pop(key, None)


def _flow_generation(workspace_id: str) -> int:
    with _draft_lock:
        if workspace_id in _retiring:
            raise RepoError("not_found", "Espace retiré.")
        return _generations.get(workspace_id, 0)


def _store_declared(key: tuple[str, str], store: Callable[[], None],
                    generation: int | None = None) -> None:
    with _draft_lock:
        if (key[0] in _retiring or
                (generation is not None and _generations.get(key[0], 0) != generation)):
            raise RepoError("not_found", "Espace retiré.")
        store()


@dataclass
class ConnectionRegistry:
    access_points: list[AccessPoint | RestAccessPoint]
    diagnostics: list[dict] = field(default_factory=list)
    cleanup_safe: bool = False

    def get(self, access_point_id: str) -> AccessPoint | RestAccessPoint | None:
        return next((p for p in self.access_points if p.id == access_point_id), None)


def registry(workspace_id: str) -> ConnectionRegistry:
    path = repo_dir(workspace_id) / FILE
    present = path.is_file()
    found, issues = parse_access_points(
        path.read_text(encoding="utf-8") if present else "", None)
    if found is None:
        raise RepoError("invalid_access_points", f"{FILE} est invalide.",
                        [i.to_dict() for i in issues])
    rest_path = path.with_name(REST_FILE)
    try:
        rest, rest_issues = parse_rest_access_points(
            rest_path.read_text(encoding="utf-8") if rest_path.exists() else "", None)
    except (OSError, UnicodeError):
        rest, rest_issues = None, [Issue("", None, "invalid_yaml", "Fichier REST illisible.")]
    rest_points = rest.access_points if rest else []
    legacy_ids = {p.id for p in found.access_points}
    conflicts = [{"path": f"/access_points/{i}/id", "node_id": None,
                      "code": "duplicate_access_point", "message": "Identifiant commun aux deux registres.",
                      "file": REST_FILE, "other_file": FILE}
                 for i, p in enumerate(rest_points) if p.id in legacy_ids]
    diagnostics = []
    if rest is None or conflicts:
        diagnostics.append({"code": "invalid_rest_access_points", "file": REST_FILE,
                            "issues": conflicts or [i.to_dict() for i in rest_issues]})
        rest_points = []
    return ConnectionRegistry([*found.access_points, *rest_points], diagnostics,
                              cleanup_safe=present and not issues and not diagnostics)


def _allowed(workspace_id: str) -> set[str]:
    governance = read_governance(repo_dir(workspace_id))
    return set(governance.allowed_platforms) if governance else set()


def _names(workspace_id: str) -> dict[str, str]:
    governance = read_governance(repo_dir(workspace_id))
    return {m.account: m.name for m in governance.members} if governance else {}


def access_point(workspace_id: str, access_point_id: str) -> AccessPoint | RestAccessPoint:
    registered = registry(workspace_id)
    point = registered.get(access_point_id)
    if point is None:
        raise RepoError("not_found", f"Point d'accès « {access_point_id} » inconnu.")
    if point.platform not in _allowed(workspace_id):
        raise RepoError("platform_not_allowed", f"La plateforme « {point.platform} » n'est "
                        "plus autorisée dans cet espace.")
    return point


def _memory_only(workspace_id: str, point: AccessPoint, credential: Credential) -> bool:
    """Session SSO sans jeton exportable : elle ne vit que dans ce processus."""
    return credential.kind == "sso" and not credential.access_token


def _credential_host(point: AccessPoint) -> str:
    if point.platform == "fabric":
        return f"{point.base_url}|{point.tenant_id}|{point.oauth_client_id}"
    return point.base_url


def _bound_to(point: AccessPoint, credential: Credential) -> bool:
    """Une ancienne entrée sans hôte ne peut pas être envoyée à un hôte inconnu."""
    return credential.host == _credential_host(point)


def _host_mismatch(point: AccessPoint) -> RepoError:
    return RepoError("access_host_mismatch", f"L'accès à « {point.id} » a été obtenu pour "
                     "un autre hôte : se reconnecter avant de l'utiliser.")


def _summary(workspace_id: str, point: AccessPoint, credential: Credential | None,
             allowed: set[str], names: dict[str, str] | None = None) -> dict:
    login = logins.get(workspace_id, point.id) if point.platform == "snowflake" else None
    found = {"access_point": point.id, "platform": point.platform, "host": point.host,
             "schema": getattr(point, "schema_", None), "entity": point.entity, "owner": point.owner,
             "declaration": point.model_dump(mode="json", by_alias=True, exclude_none=True),
             "owner_name": (names or {}).get(point.owner), "freshness": point.freshness,
             "allowed": point.platform in allowed,
             "supported": point.platform in SUPPORTED_PLATFORMS,
             "auth_mode": point.auth_mode, "login": login.user if login else None,
             "private_key_file": login.private_key_file if login else None,
             "auth": None, "my_access": "never", "expires_in_days": None}
    if point.platform == "bigquery":
        found["client_secret_known"] = bool(credential and _bound_to(point, credential)
                                            and point.oauth_client_id
                                            and credential.client_id == oauth.client_for(point)
                                            and credential.client_secret)
    if credential is not None:
        state = credential.describe()
        found.update(auth=state["kind"], my_access=state["my_access"],
                     expires_in_days=state["expires_in_days"])
        if not _bound_to(point, credential):
            found["my_access"] = "expired"
        if (_memory_only(workspace_id, point, credential)
                and (workspace_id, point.id) not in LIVE):
            found["my_access"] = "expired"  # Atlas a redémarré : la session est perdue
    return found


def list_connections(workspace_id: str, vault: Vault | None = None) -> list[dict]:
    """Points d'accès de l'espace et mon accès à chacun, sans appel réseau."""
    registered = registry(workspace_id)
    points = registered.access_points
    legacy = [p for p in points if p.platform != "rest"]
    declared = {p.id for p in points}
    # Le trousseau ne s'énumère pas : cet index sans secret conserve les points vus.
    from .connectors import known_connections

    mine = {}
    try:
        vault = vault or Vault()
        # Sérialise le nettoyage avec l'enregistrement d'un nouveau brouillon.
        with _draft_lock:
            known = set(known_connections.list_for(workspace_id)) | set(logins.list_for(workspace_id))
            draft_ids = set(drafts.list_for(workspace_id))
            for orphan in (known - declared - draft_ids) if registered.cleanup_safe else ():
                credential = vault.get(workspace_id, orphan)
                if credential is not None and credential.kind == "apikey":
                    continue
                vault.delete(workspace_id, orphan)
                logins.delete(workspace_id, orphan)
                known_connections.delete(workspace_id, orphan)
            mine = vault.list_my_connections(workspace_id, [p.id for p in legacy])
            for point in legacy:
                known_connections.put(workspace_id, point.id, "")
                if registered.cleanup_safe and point.id in draft_ids:
                    drafts.delete(workspace_id, point.id)
    except RepoError as error:
        if error.code != "vault_unavailable":
            raise
    allowed, names = _allowed(workspace_id), _names(workspace_id)
    return [_status(workspace_id, p, vault) if p.platform == "rest" else
            _summary(workspace_id, p, mine.get(p.id), allowed, names) for p in points]


PLATFORM_LABELS = {"databricks": "Databricks", "snowflake": "Snowflake", "bigquery": "BigQuery",
                   "fabric": "Microsoft Fabric", "redshift": "Redshift", "duckdb": "DuckDB"}


def platforms(workspace_id: str) -> list[dict]:
    """Plateformes autorisées par le référent (0017), et celles qu'Atlas sait déjà
    connecter : le panneau « Nouveau point d'accès » ne propose rien d'autre."""
    allowed = _allowed(workspace_id)
    return [{"id": p, "label": PLATFORM_LABELS.get(p, p), "supported": p in SUPPORTED_PLATFORMS}
            for p in PLATFORM_LABELS if p in allowed]


def platform_catalog(workspace_id: str) -> list[dict]:
    allowed = _allowed(workspace_id)
    return [{"id": p, "label": label, "supported": p in SUPPORTED_PLATFORMS,
             "allowed": p in allowed} for p, label in PLATFORM_LABELS.items()]


def draft_point(workspace_id: str, raw: dict) -> AccessPoint:
    """Un point d'accès pas encore déclaré, pour s'y connecter et le tester avant de le
    proposer (10.6). Rien n'est écrit dans le dépôt."""
    try:
        point = AccessPoint.model_validate(raw)
    except ValidationError as error:
        raise RepoError("invalid_access_point", "Le point d'accès est refusé.",
                        [i.to_dict() for i in issues_from_validation_error(error, raw)]) from None
    if point.platform not in _allowed(workspace_id):
        raise RepoError("platform_not_allowed", f"La plateforme « {point.platform} » n'est pas "
                        "autorisée dans cet espace.")
    if registry(workspace_id).get(point.id) is not None:
        raise RepoError("access_point_exists", f"« {point.id} » est déjà déclaré : s'y "
                        "connecter depuis la liste.")
    return point


def _flow(workspace_id: str, point: AccessPoint) -> dict | None:
    flows = SSO_FLOWS if point.platform == "snowflake" else oauth.FLOWS
    flow = flows.last((workspace_id, point.id))
    if flow is None:
        return None
    result = {"status": flow.status, "error": flow.error}
    if code := getattr(flow, "error_code", None):
        result["error_code"] = code
    return result


def status(workspace_id: str, access_point_id: str, vault: Vault | None = None) -> dict:
    """État de mon accès ; un jeton OAuth près d'expirer est rafraîchi au passage."""
    return _status(workspace_id, access_point(workspace_id, access_point_id), vault)


def draft_status(workspace_id: str, raw: dict, vault: Vault | None = None) -> dict:
    return _status(workspace_id, draft_point(workspace_id, raw), vault)


def _status(workspace_id: str, point: AccessPoint, vault: Vault | None) -> dict:
    if point.platform == "rest":
        found = _summary(workspace_id, point, None, _allowed(workspace_id), _names(workspace_id))
        found.update(key_source=None, flow=None, error=None)
        try:
            _, source = rest_key(workspace_id, point, vault)
            found.update(key_source=source, my_access="connected", auth="apikey")
        except RepoError as error:
            found["error"] = {"code": error.code, "message": error.message}
            if error.code in ("access_expired", "access_host_mismatch"):
                found["my_access"] = "expired"
        return found
    vault = vault or Vault()
    credential = vault.get(workspace_id, point.id)
    error = None
    if credential is not None and not _bound_to(point, credential):
        mismatch = _host_mismatch(point)
        error = {"code": mismatch.code, "message": mismatch.message}
    elif credential is not None and credential.needs_refresh() and not credential.rejected:
        try:
            credential = _refresh(workspace_id, point, credential, vault)
        except RepoError as failure:
            error = {"code": failure.code, "message": failure.message}
            credential = vault.get(workspace_id, point.id)
    found = _summary(workspace_id, point, credential, _allowed(workspace_id),
                     _names(workspace_id))
    found.update(flow=_flow(workspace_id, point), error=error)
    return found


def authorize(workspace_id: str, access_point_id: str, vault: Vault | None = None,
              listen_seconds: float = oauth.LISTEN_SECONDS, user: str | None = None,
              client_secret: str | None = None) -> dict:
    """Lance le flux OAuth ; l'UI ouvre l'URL rendue dans le navigateur système. Pour un
    SSO Snowflake, le connecteur ouvre lui-même le navigateur : pas d'URL rendue."""
    return _authorize(workspace_id, access_point(workspace_id, access_point_id), vault,
                      listen_seconds, user, client_secret=client_secret)


def cancel_authorization(workspace_id: str, access_point_id: str) -> dict:
    """Abandonne la connexion en attente de ce point d'accès (déclaré ou en brouillon) :
    l'écoute de retour est fermée, et la page d'autorisation déjà ouverte ne connecte plus
    rien. `cancelled` dit si un flux en attente a été arrêté ; l'accès, lui, se lit au coffre
    (le retour du navigateur a pu aboutir pendant l'annulation) : l'écran relit l'état."""
    key = (workspace_id, access_point_id)
    flows = [flow for flow in (oauth.FLOWS.cancel(key), SSO_FLOWS.cancel(key)) if flow is not None]
    return {"cancelled": any(flow.status == "failed" for flow in flows)}


def authorize_draft(workspace_id: str, raw: dict, vault: Vault | None = None,
                    listen_seconds: float = oauth.LISTEN_SECONDS,
                    user: str | None = None, client_secret: str | None = None) -> dict:
    """OAuth sur un point d'accès pas encore déclaré : le jeton va au coffre sous son
    identifiant, et sert dès que la proposition est fusionnée."""
    return _authorize(workspace_id, draft_point(workspace_id, raw), vault, listen_seconds,
                      user, draft=True, client_secret=client_secret)


def list_draft_credentials(workspace_id: str, vault: Vault | None = None) -> list[dict]:
    """Brouillons jamais fusionnés, sans secret ; l'utilisateur peut les oublier."""
    declared = {point.id for point in registry(workspace_id).access_points}
    vault = vault or Vault()
    return [{"id": access_point_id, "host": host}
            for access_point_id, host in sorted(drafts.list_for(workspace_id).items())
            if access_point_id not in declared and vault.get(workspace_id, access_point_id)]


def forget_draft_credential(workspace_id: str, access_point_id: str,
                            vault: Vault | None = None) -> dict:
    if registry(workspace_id).get(access_point_id) is not None:
        raise RepoError("access_point_exists", "Ce point d'accès est déclaré.")
    vault = vault or Vault()
    key = (workspace_id, access_point_id)
    # Les flux existants quand l'oubli commence, lus avant `_draft_lock` (ordre des verrous) : un flux
    # démarré ensuite n'est pas visé ; démarré avant le retrait de la tentative, son enregistrement
    # est refusé par `_store_draft`.
    flows = (oauth.FLOWS.last(key), SSO_FLOWS.last(key))
    with _draft_lock:
        if drafts.get(workspace_id, access_point_id) is None:
            raise RepoError("not_found", "Brouillon inconnu.")
        _draft_attempts.pop(key, None)
        removed = vault.delete(workspace_id, access_point_id)
        logins.delete(workspace_id, access_point_id)
        drafts.delete(workspace_id, access_point_id)
        live = LIVE.pop(key, None)
    if live is not None:
        snowflake_connector.close_quietly(live)
    for flow in flows:
        if flow is not None and flow.status == "pending":
            flow.finish("failed", "Connexion de brouillon oubliée.")
    return {"removed": removed}


def _user(workspace_id: str, point: AccessPoint, user: str | None) -> str:
    """Identifiant Snowflake : celui saisi, sinon celui du registre local."""
    if user is None:
        known = logins.get(workspace_id, point.id)
        if known is None:  # depuis Comparer : la première connexion se fait dans Mes connexions
            raise RepoError("invalid_login", "Aucun identifiant Snowflake enregistré : se "
                            "connecter depuis Mes connexions.")
        user = known.user
    user = user.strip()
    if not user or len(user) > 255 or any(c.isspace() for c in user):
        raise RepoError("invalid_login", "Identifiant Snowflake vide ou mal formé.")
    return user


def _wrong_mode(point: AccessPoint) -> RepoError:
    mode = "le SSO" if point.auth_mode == "sso" else "une paire de clés"
    return RepoError("wrong_auth_mode", f"« {point.id} » s'authentifie par {mode}.")


def _authorize_sso(workspace_id: str, point: AccessPoint, vault: Vault | None,
                   user: str | None, draft: bool = False) -> dict:
    if point.auth_mode != "sso":
        raise _wrong_mode(point)
    user = _user(workspace_id, point, user)
    vault = vault or Vault()
    key = (workspace_id, point.id)
    generation = _flow_generation(workspace_id)
    attempt = _new_draft_attempt(key) if draft else None

    def store(connection) -> None:
        tokens = snowflake_connector.session_tokens(connection)

        def save() -> None:
            if draft:
                drafts.put(workspace_id, point.id, point.base_url)
            if tokens is not None:
                vault.put(workspace_id, point.id, Credential("sso", tokens[0], tokens[1],
                                                             expires_at=tokens[2],
                                                             host=point.base_url))
            else:
                vault.put(workspace_id, point.id, Credential("sso", "", host=point.base_url))
            logins.put(workspace_id, point.id, Login(user))
            previous = LIVE.pop(key, None)
            if previous is not None:
                snowflake_connector.close_quietly(previous)
            if tokens is not None:
                snowflake_connector.close_quietly(connection)  # session keep-alive
            else:
                LIVE[key] = connection

        if attempt is not None:
            _store_draft(key, attempt, save, generation)
        else:
            _store_declared(key, save, generation)

    SSO_FLOWS.start(key, point, user, store)
    return {"authorize_url": None}


def _authorize(workspace_id: str, point: AccessPoint, vault: Vault | None,
               listen_seconds: float, user: str | None = None, draft: bool = False,
               client_secret: str | None = None) -> dict:
    if point.platform == "snowflake":
        return _authorize_sso(workspace_id, point, vault, user, draft)
    if point.platform not in ("databricks", "bigquery", "fabric"):
        raise RepoError("platform_not_supported", f"OAuth n'est pas encore pris en charge "
                        f"pour « {point.platform} ».")
    vault = vault or Vault()
    if point.platform == "bigquery":
        if issue := point.bigquery_issue():
            raise RepoError("invalid_access_point", issue)
        client_id = oauth.client_for(point)
        existing = vault.get(workspace_id, point.id)
        if existing and not _bound_to(point, existing):
            raise _host_mismatch(point)
        client_secret = client_secret or (existing.client_secret if existing and
                                           existing.client_id == client_id else None)
        if not client_secret or not client_secret.strip():
            raise RepoError("client_secret_required", "Saisir le secret du client OAuth Google.")
    if point.platform == "fabric":
        client_secret = None
    key = (workspace_id, point.id)
    generation = _flow_generation(workspace_id)
    attempt = _new_draft_attempt(key) if draft else None

    def store(credential: Credential) -> None:
        credential.host = _credential_host(point)

        def save() -> None:
            if draft:
                drafts.put(workspace_id, point.id, point.base_url)
            vault.put(workspace_id, point.id, credential)

        if attempt is not None:
            _store_draft(key, attempt, save, generation)
        else:
            _store_declared(key, save, generation)

    url = oauth.FLOWS.start((workspace_id, point.id), point, store, listen_seconds,
                            client_secret=client_secret)
    return {"authorize_url": url}


def store_personal_token(workspace_id: str, access_point_id: str, token: str,
                         expires_at: float | None = None, vault: Vault | None = None) -> dict:
    """Repli : le token personnel va droit au coffre, et n'en ressort jamais."""
    point = access_point(workspace_id, access_point_id)
    if point.platform in ("bigquery", "fabric"):
        raise RepoError("wrong_auth_mode", "Cette plateforme s’authentifie par OAuth.")
    token = token.strip()
    if not token or any(c.isspace() for c in token):
        raise RepoError("invalid_token", "Token personnel vide ou mal formé.")
    vault = vault or Vault()
    vault.put(workspace_id, point.id, Credential("pat", token, expires_at=expires_at,
                                                 host=point.base_url))
    return _summary(workspace_id, point, vault.get(workspace_id, point.id),
                    _allowed(workspace_id), _names(workspace_id))


def store_key_pair(workspace_id: str, access_point_id: str, user: str, private_key_file: str,
                   passphrase: str | None = None, vault: Vault | None = None) -> dict:
    """Paire de clés Snowflake : la clé est lue pour vérifier la passphrase, puis laissée
    à sa place ; la passphrase va au coffre, le chemin au registre local."""
    return _store_key_pair(workspace_id, access_point(workspace_id, access_point_id), user,
                           private_key_file, passphrase, vault)


def store_key_pair_draft(workspace_id: str, raw: dict, user: str, private_key_file: str,
                         passphrase: str | None = None, vault: Vault | None = None) -> dict:
    return _store_key_pair(workspace_id, draft_point(workspace_id, raw), user,
                           private_key_file, passphrase, vault, draft=True)


def _store_key_pair(workspace_id: str, point: AccessPoint, user: str, private_key_file: str,
                    passphrase: str | None, vault: Vault | None, draft: bool = False) -> dict:
    if point.platform != "snowflake" or point.auth_mode != "keypair":
        raise _wrong_mode(point) if point.platform == "snowflake" else RepoError(
            "platform_not_supported", f"Pas de paire de clés pour « {point.platform} ».")
    user = _user(workspace_id, point, user)
    path = Path(private_key_file.strip()).expanduser()
    if not path.is_absolute():
        raise RepoError("key_file_unreadable", "Chemin complet du fichier de clé attendu.")
    snowflake_connector.load_private_key(str(path), passphrase or None)
    vault = vault or Vault()
    if draft:
        drafts.put(workspace_id, point.id, point.base_url)
    vault.put(workspace_id, point.id, Credential("keypair", passphrase or "",
                                                 host=point.base_url))
    logins.put(workspace_id, point.id, Login(user, str(path)))
    return _summary(workspace_id, point, vault.get(workspace_id, point.id),
                    _allowed(workspace_id), _names(workspace_id))


def _refresh(workspace_id: str, point: AccessPoint, credential: Credential,
             vault: Vault, force: bool = False) -> Credential:
    lock = _refresh_locks[hash((workspace_id, point.id)) % len(_refresh_locks)]
    with lock:
        current = vault.get(workspace_id, point.id)
        if current is None:
            raise RepoError("not_connected", f"Pas encore connecté à « {point.id} ».")
        if not _bound_to(point, current):
            raise _host_mismatch(point)
        if current.rejected:
            raise RepoError("access_expired", "Session expirée : se reconnecter.")
        if (current.kind != "oauth" or
                (force and current.access_token != credential.access_token) or
                (not force and not current.needs_refresh())):
            return current
        try:
            endpoints = oauth.discover(point)
            if point.platform == "bigquery":
                oauth.client_for(point)
                if not current.client_secret:
                    raise RepoError("client_secret_required", "Saisir le secret du client OAuth Google.")
            renewed = oauth.refresh(endpoints, current)
        except oauth.RefreshRefused:
            current.rejected = True
            vault.put(workspace_id, point.id, current)
            raise RepoError("access_expired", "Session expirée : se reconnecter.") from None
        renewed.host = _credential_host(point)
        vault.put(workspace_id, point.id, renewed)
        return renewed


def _usable(workspace_id: str, point: AccessPoint, vault: Vault) -> Credential:
    credential = vault.get(workspace_id, point.id)
    if credential is None:
        raise RepoError("not_connected", f"Pas encore connecté à « {point.id} ».")
    if not _bound_to(point, credential):
        raise _host_mismatch(point)
    if credential.rejected or (credential.kind in ("pat", "sso") and credential.expired()):
        raise RepoError("access_expired", "Accès expiré : se reconnecter.")
    if (_memory_only(workspace_id, point, credential)
            and (workspace_id, point.id) not in LIVE):
        raise RepoError("access_expired", "Session SSO terminée : se reconnecter.")
    if point.platform == "snowflake" and logins.get(workspace_id, point.id) is None:
        raise RepoError("not_connected", f"Pas encore connecté à « {point.id} ».")
    if credential.needs_refresh():
        credential = _refresh(workspace_id, point, credential, vault)
    return credential


def ensure_usable(workspace_id: str, access_point_id: str, vault: Vault | None = None) -> None:
    """Lève `not_connected` ou `access_expired` si mon accès ne permet pas d'exécuter ;
    rafraîchit au passage un jeton OAuth près d'expirer."""
    point = access_point(workspace_id, access_point_id)
    if point.platform == "rest":
        rest_key(workspace_id, point, vault)
        return
    _usable(workspace_id, point, vault or Vault())


def rest_key_variable(point_id: str) -> str:
    return "ATLAS_REST_KEY_" + point_id.upper().replace("-", "_")


def _api_key_value(key: str) -> str:
    key = key.strip()
    if not key or any(c.isspace() for c in key):
        raise RepoError("invalid_token", "Clé d'API vide ou mal formée.")
    return key


def rest_key(workspace_id: str, point: RestAccessPoint, vault: Vault | None = None
             ) -> tuple[str, str]:
    """Seule lecture de clé REST ; aucune écriture lors du repli environnement."""
    try:
        credential = (vault or Vault()).get(workspace_id, point.id)
    except RepoError as error:
        if error.code != "vault_unavailable":
            raise
        value = os.environ.get(rest_key_variable(point.id), "")
        if not value.strip():
            raise
        return _api_key_value(value), "env"
    if credential is None or credential.kind != "apikey":
        raise RepoError("not_connected", f"Pas encore connecté à « {point.id} ».")
    if not _bound_to(point, credential):
        raise _host_mismatch(point)
    if credential.rejected:
        raise RepoError("access_expired", "Clé d'API refusée : se reconnecter.")
    return _api_key_value(credential.access_token), "vault"


def store_api_key(workspace_id: str, access_point_id: str, key: str,
                  vault: Vault | None = None) -> dict:
    point = access_point(workspace_id, access_point_id)
    if point.platform != "rest":
        raise RepoError("platform_not_supported", "Une clé d'API exige un point REST.")
    value = _api_key_value(key)
    vault = vault or Vault()
    vault.put(workspace_id, point.id, Credential("apikey", value, host=point.base_url))
    return _status(workspace_id, point, vault)


def _connector(workspace_id: str, point: AccessPoint, credential: Credential) -> Connector:
    if point.platform == "fabric":
        return FabricConnector(point, credential.access_token)
    if point.platform == "bigquery":
        return BigQueryConnector(point, credential.access_token)
    if point.platform == "databricks":
        return DatabricksConnector(point, credential.access_token)
    if point.platform == "snowflake":
        login = logins.get(workspace_id, point.id)
        if login is None:
            raise RepoError("not_connected", f"Pas encore connecté à « {point.id} ».")
        if credential.kind == "keypair":
            key = snowflake_connector.load_private_key(login.private_key_file or "",
                                                       credential.access_token or None)
            return SnowflakeConnector(point, login.user, private_key=key)
        if credential.access_token:
            return SnowflakeConnector(point, login.user, session=(
                credential.access_token, credential.refresh_token or ""))
        return SnowflakeConnector(point, login.user, live=LIVE.get((workspace_id, point.id)))
    raise RepoError("platform_not_supported", f"Pas encore de connecteur pour "
                    f"« {point.platform} ».")


def _attempt(workspace_id: str, point: AccessPoint, credential: Credential, vault: Vault,
             action):
    """Un essai ; des jetons de session renouvelés par le connecteur vont au coffre."""
    connector = _connector(workspace_id, point, credential)
    try:
        return action(connector)
    finally:
        renewed = getattr(connector, "renewed", None)
        if renewed is not None:
            vault.put(workspace_id, point.id, Credential("sso", renewed[0], renewed[1],
                                                         expires_at=renewed[2],
                                                         host=point.base_url))


def _with_connector(workspace_id: str, access_point_id: str | AccessPoint, vault: Vault | None,
                    action):
    """Exécute `action(connector)` ; un refus d'authentification déclenche un
    rafraîchissement, puis un seul nouvel essai. Un refus persistant marque l'accès expiré."""
    point = (access_point_id if isinstance(access_point_id, AccessPoint)
             else access_point(workspace_id, access_point_id))
    if point.platform == "rest":
        raise RepoError("platform_not_supported", "Un point REST n'exécute pas de push-down.")
    vault = vault or Vault()
    credential = _usable(workspace_id, point, vault)
    try:
        return _attempt(workspace_id, point, credential, vault, action)
    except AuthRejected:
        if credential.kind == "oauth" and credential.refresh_token:
            credential = _refresh(workspace_id, point, credential, vault, force=True)
            try:
                return _attempt(workspace_id, point, credential, vault, action)
            except AuthRejected:
                pass
        credential = vault.get(workspace_id, point.id) or credential
        credential.rejected = True
        vault.put(workspace_id, point.id, credential)
        live = LIVE.pop((workspace_id, point.id), None)
        if live is not None:
            snowflake_connector.close_quietly(live)
        raise RepoError("access_expired", "La plateforme refuse vos identifiants : se "
                        "reconnecter.") from None


def check_connection(workspace_id: str, access_point_id: str, vault: Vault | None = None) -> dict:
    return _check(workspace_id, access_point_id, vault)


def check_draft(workspace_id: str, raw: dict, vault: Vault | None = None) -> dict:
    return _check(workspace_id, draft_point(workspace_id, raw), vault)


def _check(workspace_id: str, point: str | AccessPoint, vault: Vault | None) -> dict:
    started = time.monotonic()
    try:
        _with_connector(workspace_id, point, vault, lambda c: c.test())
    except RepoError as error:
        if error.code in ("not_found", "platform_not_allowed"):
            raise
        return {"ok": False, "latency_ms": None,
                "error": {"code": error.code, "message": error.message}}
    return {"ok": True, "latency_ms": round((time.monotonic() - started) * 1000),
            "error": None}


def revoke(workspace_id: str, access_point_id: str, vault: Vault | None = None) -> dict:
    """Supprime l'entrée du coffre ; révoque aussi le jeton OAuth côté plateforme quand
    elle le permet. Les autres espaces ne sont pas touchés."""
    point = registry(workspace_id).get(access_point_id)
    if point is None:
        raise RepoError("not_found", f"Point d'accès « {access_point_id} » inconnu.")
    vault = vault or Vault()
    credential = vault.get(workspace_id, point.id)
    remote = False
    if credential is not None and credential.kind == "oauth" and _bound_to(point, credential):
        try:
            remote = oauth.revoke(oauth.discover(point), credential, google=point.platform == "bigquery")
        except RepoError:
            remote = False  # hôte injoignable : la suppression locale suffit
    if point.platform == "snowflake":
        login = logins.get(workspace_id, point.id)
        if credential is not None and credential.kind == "sso" and credential.access_token \
                and login is not None and not credential.rejected and _bound_to(point, credential):
            remote = snowflake_connector.logout(point, login.user, (
                credential.access_token, credential.refresh_token or ""))
        live = LIVE.pop((workspace_id, point.id), None)
        if live is not None:
            snowflake_connector.close_quietly(live)
        logins.delete(workspace_id, point.id)
    return {"revoked": vault.delete(workspace_id, point.id), "remote_revoked": remote}


def run_aggregate(workspace_id: str, access_point_id: str, sql: str, max_rows: int = MAX_ROWS,
                  timeout: float = QUERY_TIMEOUT, cancel: threading.Event | None = None,
                  vault: Vault | None = None) -> QueryResult:
    """Requête en push-down ; plus de `max_rows` lignes donne `result_too_large`."""
    return _with_connector(workspace_id, access_point_id, vault,
                           lambda c: c.run_aggregate(sql, max_rows, timeout, cancel))
