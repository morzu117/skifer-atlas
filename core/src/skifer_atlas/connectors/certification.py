"""Trois lectures du backend de DeltaCertificationStore. Une instance par contrôle."""

from __future__ import annotations

import json
import re
from contextlib import ExitStack, contextmanager
from functools import cache

import duckdb
from sqlglot import exp

from ..repo.git import RepoError
from .base import MAX_ROWS, QueryResult


def duckdb_query(connection, sql):
    try:
        cursor = connection.execute(sql)
        rows = cursor.fetchmany(MAX_ROWS + 1)
    except duckdb.PermissionException:
        raise PermissionError from None
    if len(rows) > MAX_ROWS:
        raise RepoError("result_too_large", "Le registre ou la sortie dépasse la limite de lecture.")
    return QueryResult([c[0] for c in cursor.description], [], rows)


@contextmanager
def duckdb_reader(path):
    # Ouvrir à la première requête : un refus du système de fichiers reçoit
    # les mêmes verdicts qu’un refus SQL, après identification du réexport.
    with ExitStack() as stack:
        connection = None

        def query(sql):
            nonlocal connection
            if connection is None:
                try:
                    connection = stack.enter_context(duckdb.connect(path, read_only=True))
                except duckdb.IOException as error:
                    if "permission denied" in str(error).lower() or "access is denied" in str(error).lower():
                        raise PermissionError from None
                    raise
            return duckdb_query(connection, sql)

        yield query


class RegistryReader:
    def __init__(self, query, target):
        self.query = query
        self.target = target
        # Le moteur relit la promotion dans get_certified_provenance. Épingler les
        # lignes pour la durée de ce contrôle, y compris si une publication intervient.
        self.promotions = {}
        self.get_certification_contract_by_hash = cache(self._contract)
        self.get_certification_check_results = cache(self._checks)

    def _select(self, schema, delta, local, fields, *, latest=False, one=False):
        parts = schema.split(".")
        if len(parts) > 2 or not all(re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", p) for p in parts):
            raise ValueError("Schéma du registre invalide.")
        duck = self.target == "duckdb"
        quote = '"' if duck else "`"
        namespace = ".".join(f"{quote}{part}{quote}" for part in parts)
        predicates = []
        for field, value in fields.items():
            literal = exp.Literal.string(value).sql(dialect=self.target)
            if duck and field == "dataset":
                # Comme le publisher DuckDB, accepter aussi le catalogue courant.
                name = "lower(payload ->> 'dataset')"
                predicates.append(f"({name} = lower({literal}) OR "
                                  f"lower(current_database() || '.' || (payload ->> 'dataset')) = lower({literal}) "
                                  f"OR {name} = lower(current_database() || '.' || {literal}))")
            else:
                column = f"(payload ->> '{field}')" if duck else field
                predicates.append(f"{column} = {literal}")
        sql = (f"SELECT {'payload' if duck else '*'} FROM {namespace}.{local if duck else delta} "
               f"WHERE {' AND '.join(predicates)}")
        if latest:
            order = "(payload ->> 'occurred_at')::TIMESTAMPTZ DESC, rowid DESC" if duck else "occurred_at DESC"
            sql += f" ORDER BY {order}"
        if one:
            sql += " LIMIT 1"
        try:
            result = self.query(sql)
        except RepoError as error:
            if error.code != "platform_relation_missing":
                raise
            return None if one else []
        except duckdb.CatalogException:
            # Les tables DuckDB se créent au premier événement.
            return None if one else []
        rows = ([json.loads(row[0]) for row in result.rows] if duck else
                [dict(zip(result.columns, row, strict=True)) for row in result.rows])
        return (next(iter(rows), None) if one else rows)

    def get_latest_certification_promotion(self, schema, dataset):
        key = (schema, dataset)
        if key not in self.promotions:
            row = self._select(schema, "materialization_runs", "runs",
                               {"dataset": dataset, "state": "PROMOTED"}, latest=True, one=True)
            self.promotions[key] = row
            if row:
                self.promotions[schema, row["dataset"]] = row
        return self.promotions[key]

    def _contract(self, schema, contract_id, definition_hash):
        return self._select(schema, "contract_definitions", "contracts",
                            {"contract_id": contract_id, "definition_hash": definition_hash}, one=True)

    def _checks(self, schema, run_id):
        return self._select(schema, "check_results", "checks", {"run_id": run_id})
