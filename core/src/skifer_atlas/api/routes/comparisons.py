"""Comparaisons chiffrées d'un espace (plan 0009).

La comparaison démarre en tâche de fond : `POST` rend son identifiant, `GET …/{id}`
donne la progression par plateforme, puis les résultats.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Response

from ...certificate import DEFAULT_REGISTRY, check_point
from ...compare import (
    CompareRequest,
    cancel_comparison,
    comparison_matrix,
    comparison_setup,
    compilers,
    get_comparison,
    list_comparisons,
    preview_comparison,
    start_comparison,
)

router = APIRouter(prefix="/api/workspaces/{ws}/comparisons")


@router.post("", status_code=202, responses={201: {"description": "Comparaison des compilateurs enregistrée"}})
def post_comparison(ws: str, request: CompareRequest | compilers.CompilerRequest, response: Response) -> dict:
    if isinstance(request, compilers.CompilerRequest):
        result = compilers.for_workspace(ws, request)
        response.status_code = 201
        return result
    return start_comparison(ws, request)


@router.get("")
def get_comparisons(ws: str, kpi: str | None = None,
                    limit: int = Query(default=50, ge=1, le=500)) -> list[dict]:
    return list_comparisons(ws, kpi, limit)


@router.get("/setup")
def get_setup(ws: str, kpi: str) -> dict:
    return comparison_setup(ws, kpi)


@router.post("/preview")
def post_preview(ws: str, request: CompareRequest) -> dict:
    return preview_comparison(ws, request)


@router.get("/matrix")
def get_matrix(ws: str, domain: str | None = None) -> list[dict]:
    return comparison_matrix(ws, domain)


@router.get("/compilers/{identifier}")
def get_compilers(ws: str, identifier: str) -> dict:
    return compilers.saved_for_workspace(ws, identifier)


@router.get("/{number}")
def get_one(ws: str, number: int, table: str | None = None, point: str | None = None,
            schema: str = "main", entities: str | None = None, registry_schema: str = DEFAULT_REGISTRY) -> dict:
    if bool(table) != bool(point):
        raise HTTPException(422, "Le contrôle requiert table et point ensemble.")
    result = get_comparison(ws, number)
    if table and point:
        result["certificate_check"] = check_point(ws, result["kpi_id"], table, point, schema, entities, registry_schema)
    return result


@router.post("/{number}/cancel")
def post_cancel(ws: str, number: int) -> dict:
    return cancel_comparison(ws, number)
