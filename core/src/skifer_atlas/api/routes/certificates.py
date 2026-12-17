"""Contrôle d'un certificat par un point déclaré de l'espace."""

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from ...certificate import DEFAULT_REGISTRY, check_point
from .common import workspace_or_404

router = APIRouter(prefix="/api/workspaces/{ws}/certificates")


class CertificateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    table: str = Field(min_length=1)
    point: str = Field(min_length=1)
    export_schema: str = Field(default="main", alias="schema")
    entities: str | None = None
    registry_schema: str = DEFAULT_REGISTRY


@router.post("/{kpi}/check")
def check(ws: str, kpi: str, request: CertificateRequest) -> dict:
    workspace_or_404(ws)
    return check_point(ws, kpi, **request.model_dump(by_alias=True))
