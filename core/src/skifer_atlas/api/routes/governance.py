"""Gouvernance d'un espace (plans 0006 et 0017)."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from ...admin import admin_state, save_governance
from ...governance.model import parse_governance, role_of, space_referents
from ...proposals import create_governance_proposal
from ...repo.layout import GOVERNANCE_FILE
from ...workspaces import repo_dir
from .common import WorkspaceRoute, workspace_or_404

router = APIRouter(route_class=WorkspaceRoute, prefix="/api/workspaces/{ws}")


class GovernanceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    governance: dict
    justification: str = Field(min_length=1)


class AdminSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    governance: dict
    base_digest: str
    entities_added: list[str] = Field(default_factory=list)
    entities_changed: list[dict] = Field(default_factory=list)
    entities_removed: list[str] = Field(default_factory=list)


@router.get("/governance")
def get_governance(ws: str) -> dict:
    """La gouvernance du clone, ses avertissements et la situation de l'utilisateur."""
    workspace = workspace_or_404(ws)
    path = repo_dir(workspace.id) / GOVERNANCE_FILE
    governance, issues = parse_governance(path.read_text(encoding="utf-8")
                                          if path.exists() else "")
    referents = space_referents(governance) if governance else set()
    return {
        "governance": governance.model_dump(mode="json") if governance else None,
        "issues": [i.to_dict() for i in issues],
        "account": workspace.account,
        "role": role_of(governance, workspace.account) if governance else "lecteur",
        "single_referent": len(referents) == 1,
        "git_remote": workspace.git_remote,
    }


@router.post("/governance", status_code=201)
def post_governance(ws: str, body: GovernanceRequest) -> dict:
    return create_governance_proposal(workspace_or_404(ws).id, body.governance,
                                      body.justification)


@router.get("/admin")
def get_admin(ws: str) -> dict:
    """Écran 10.7 : réservé aux référents de l'espace (403 `forbidden` sinon)."""
    return admin_state(workspace_or_404(ws).id)


@router.post("/admin/governance", status_code=201)
def post_admin_governance(ws: str, body: AdminSaveRequest) -> dict:
    """Proposition « Gouvernance », fusionnée aussitôt par un référent seul (ADR 0008)."""
    return save_governance(workspace_or_404(ws).id, body.governance, body.base_digest, body.entities_added, body.entities_changed, body.entities_removed)

