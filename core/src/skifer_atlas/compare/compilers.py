"""Comparaison d'un export pipeline au grain du KPI (0054)."""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from decimal import Decimal
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import duckdb
from pydantic import BaseModel, ConfigDict, Field
from skifer.semantic import compile_export
from skifer.semantic.atlas_export import CompiledExport

from .. import connections
from ..compile import CompileError, NotCompilable
from ..connectors.base import MAX_ROWS, QueryResult
from ..export import ExportContext, write_export
from ..governance.model import DEFAULT_TOLERANCE
from ..repo.git import RepoError
from ..repo.layout import read_governance
from ..run import DataLoadError, MissingData, open_database
from ..workspaces import index_path, repo_dir
from . import store
from .reconcile import keyed, reconcile
from .service import _workspace, local_data


class CompilerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kpi_id: str
    point: str | None = Field(default=None, min_length=1)
    variant: str | None = Field(default=None, min_length=1)
    schema_name: str = Field(default="main", alias="schema")
    tolerance: float | None = Field(default=None, ge=0, le=100)


def _values(result: QueryResult, dimensions: list[str], metrics: list[str], side: str):
    if len(result.rows) > MAX_ROWS:
        raise RepoError("result_too_large", f"Le résultat dépasse {MAX_ROWS} lignes.")
    columns = [c.lower() for c in result.columns]
    expected = [n.lower() for n in [*dimensions, *metrics]]
    if sorted(columns) != sorted(expected) or len(set(columns)) != len(columns) or any(
            len(row) != len(columns) for row in result.rows):
        raise RepoError("query_failed", f"Colonnes du résultat {side} différentes du modèle livré.")
    positions = [columns.index(name.lower()) for name in dimensions]
    for metric in metrics:
        position = columns.index(metric.lower())
        for row in result.rows:
            value = row[position]
            if value is not None and (type(value) not in (int, float, Decimal) or not math.isfinite(value)):
                raise RepoError("query_failed", f"Mesure {metric} du résultat {side} non numérique ou non finie.")
    return {m: keyed(result.rows, positions, columns.index(m.lower()), side) for m in metrics}


def _query_local(connection: duckdb.DuckDBPyConnection, sql: str) -> QueryResult:
    cursor = connection.execute(sql)
    rows = cursor.fetchmany(MAX_ROWS + 1)
    if len(rows) > MAX_ROWS:
        raise RepoError("result_too_large", f"Le résultat dépasse {MAX_ROWS} lignes.")
    return QueryResult([c[0] for c in cursor.description], [str(c[1]) for c in cursor.description], rows)


def execute(compiled: CompiledExport, context: ExportContext, query: Callable[[str], QueryResult],
            tolerance: float) -> dict:
    model, = compiled.models  # Un KPI par export 0053.
    for sql in model.join_checks:
        check = query(sql)
        if (len(check.columns) != 1 or len(check.rows) != 1 or len(check.rows[0]) != 1
                or type(check.rows[0][0]) not in (int, Decimal) or check.rows[0][0] != 0):
            raise RepoError("join_check_failed", f"{model.model_key} : pré-contrôle de jointure en échec.")
    dims, metrics = context.dimensions, context.metrics
    engine = _values(query(model.kpi_sql), dims, metrics, "moteur")
    atlas = None if compiled.target == "fabric" else _values(query(context.reference.sql), dims, metrics, "Atlas")
    cells = []
    for metric in metrics:
        if atlas is None:
            cells.extend({"dims": dict(zip(dims, json.loads(key), strict=True)), "metric": metric,
                          "skifer_value": value} for key, value in sorted(engine[metric].items()))
            continue
        # Atlas est la base du pourcentage historique. Aucune valeur n'est arbitrée.
        for cell in reconcile(dims, atlas[metric], engine[metric], tolerance):
            key = json.dumps(list(cell.dims.values()), ensure_ascii=False, default=str)
            cells.append({"dims": cell.dims, "metric": metric, "atlas_value": atlas[metric].get(key),
                          "skifer_value": engine[metric].get(key), "gap_pct": cell.gap_pct,
                          "within_tolerance": cell.within,
                          "missing": {"canonical": "atlas", "variant": "skifer", None: None}[cell.missing]})
    return {"mode": "skifer" if atlas is None else "parity", "cells": cells,
            "versions": {"skifer": compiled.skifer_version, "sqlglot": compiled.sqlglot_version}}


def _freshness(result):
    result["needs_rerun"] = any(result["versions"].get(name) != version(name) for name in ("skifer", "sqlglot"))
    return result


def compare(root: Path, db: Path, request: CompilerRequest, workspace_id: str | None, data: Path | None):
    entity = request.variant
    if request.point:
        if workspace_id is None:
            raise RepoError("invalid_scope", "Le point d’accès exige un espace enregistré.")
        point = connections.access_point(workspace_id, request.point)
        if point.entity and entity and point.entity != entity:
            raise RepoError("access_point_mismatch", "Point d’accès d’une autre entité.")
        connections.ensure_usable(workspace_id, point.id)
        target, selected = point.platform, point.entity
    elif data is not None:
        if db.resolve() == data.resolve() or (db.exists() and data.exists() and db.samefile(data)):
            raise RepoError("invalid_scope", "La base de résultats doit être distincte des données en lecture seule.")
        target, selected = "duckdb", None
    else:
        raise RepoError("invalid_scope", "Choisir un point d’accès ou fournir les données DuckDB.")
    try:
        with TemporaryDirectory() as scratch:
            out = Path(scratch) / "pipeline"
            context = write_export(root, request.kpi_id, target if request.point else None, out,
                                   request.schema_name, selected, entity, "pipeline")
            compiled = compile_export(out, target)
        governance = read_governance(root)
        tolerance = next(t for t in (request.tolerance,
                                     context.document.tolerance.percent if context.document.tolerance else None,
                                     governance.tolerance_percent if governance else DEFAULT_TOLERANCE) if t is not None)
        if request.point:
            result = connections._with_connector(
                workspace_id, point, None, lambda reader: execute(compiled, context, reader.run_aggregate, tolerance))
        else:
            folder = data / entity if entity and (data / entity).is_dir() else data
            # Un fichier DuckDB publié peut aussi fournir les préparations et les kpi_ref de 0053.
            database = duckdb.connect(str(data), read_only=True) if data.is_file() else open_database(
                context.reference.sources, folder)
            with database as conn:
                result = execute(compiled, context, lambda sql: _query_local(conn, sql), tolerance)
    except (ValueError, CompileError, NotCompilable, OSError) as error:
        raise RepoError("not_compilable", str(error)) from error
    except (duckdb.Error, DataLoadError, MissingData) as error:
        raise RepoError("query_failed", str(error)) from error
    result.update(id=str(uuid4()), target=target, point=request.point, kpi_id=request.kpi_id,
                  variant=entity, schema=request.schema_name, commit=context.commit, entities=context.members,
                  tolerance_pct=tolerance, kpi_version=context.document.data_product.version)
    try:
        # Les DECIMAL restent textuels en JSON pour garder tous leurs chiffres.
        payload = json.dumps(result, default=str, allow_nan=False)
    except ValueError as error:
        raise RepoError("query_failed", "Valeur de cellule non représentable en JSON.") from error
    store.save_compiler_result(db, result["id"], payload)
    return _freshness(json.loads(payload))


def for_workspace(ws: str, request: CompilerRequest):
    _workspace(ws)
    return compare(repo_dir(ws), index_path(ws), request, ws, local_data())


def saved_for_workspace(ws: str, identifier: str):
    _workspace(ws)
    return saved(index_path(ws), identifier)


def saved(db: Path, identifier: str):
    result = store.compiler_result(db, identifier)
    if result is None:
        raise RepoError("not_found", "Comparaison des compilateurs introuvable.")
    return _freshness(result)
