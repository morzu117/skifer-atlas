"""Éditeur de graphe (plan 0013) : ouverture, validation à la frappe, YAML plein écran,
brouillon local, aperçu de la proposition. La soumission passe par `POST …/proposals`."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ... import editor
from ...index.build import Analysis, analyze
from ...model.io import read_yaml
from ...paths import workspace_dir
from ...proposals.common import checkout, open_context, parse_body
from ...repo.git import RepoError, head
from ...repo.layout import read_meta
from ...workspaces import repo_dir
from .common import WorkspaceRoute, document_id_or_404, workspace_or_404

router = APIRouter(route_class=WorkspaceRoute, prefix="/api/workspaces/{ws}/editor")

# La validation tourne à chaque frappe (temporisée à 300 ms) : l'analyse de l'espace et
# ses calendriers ne se relisent que quand le commit courant change.
_cache: dict[Path, tuple[str, Analysis, dict]] = {}
_guard = threading.Lock()
MAX_CACHED_WORKSPACES = 8


def _context(ws: str) -> tuple[Path, Analysis, dict]:
    repo = repo_dir(workspace_or_404(ws).id)
    commit = head(repo)
    with _guard:
        cached = _cache.get(repo)
        if cached is None or cached[0] != commit:
            cached = (commit, analyze(repo), editor.calendars_of(repo))
            if repo not in _cache and len(_cache) >= MAX_CACHED_WORKSPACES:
                _cache.pop(next(iter(_cache)))
            _cache[repo] = cached
    return repo, cached[1], cached[2]


class CheckRequest(BaseModel):
    document: Any
    node_id: str | None = None
    document_id: str | None = None


class ParseRequest(BaseModel):
    text: str


class NewRequest(BaseModel):
    kind: Literal["concept", "kpi"]
    id: str
    label: str = Field(min_length=1)
    domain: str = Field(min_length=1)
    owner: str = Field(min_length=1)


class NewVariantRequest(BaseModel):
    kpi_id: str
    entity: str
    mode: Literal["override", "from_scratch"]
    owner: str = Field(min_length=1)
    justification: str = Field(min_length=1)


class DraftRequest(BaseModel):
    document: Any
    positions: dict[str, Any] = Field(default_factory=dict)
    highest: int = 0
    base_version: int | None = None
    yaml_text: str | None = None


class PreviewRequest(BaseModel):
    document: Any


@router.post("/check")
def post_check(ws: str, body: CheckRequest) -> dict:
    repo, analysis, calendars = _context(ws)
    return editor.check(body.document, analysis.library, calendars, body.node_id,
                        read_meta(repo).entity_ids, body.document_id)


@router.post("/parse")
def post_parse(ws: str, body: ParseRequest) -> dict:
    workspace_or_404(ws)
    return editor.parse(body.text)


@router.get("/drafts")
def get_drafts(ws: str) -> list[dict]:
    workspace = workspace_or_404(ws)
    if workspace.role == "lecteur":
        return []
    folder = workspace_dir(workspace.id)
    if not any((folder / ".atlas" / "drafts").glob("*.json")):
        return []
    _, analysis, _ = _context(ws)
    return editor.creation_drafts(folder, analysis)


@router.post("/documents", status_code=201)
def post_document(ws: str, body: NewRequest) -> dict:
    workspace = workspace_or_404(ws)
    if workspace.role == "lecteur":
        raise RepoError("forbidden", "Un lecteur ne crée pas de document.")
    repo, analysis, _ = _context(ws)
    return editor.new_document(repo, analysis, workspace_dir(workspace.id), body.kind,
                               body.id, body.label.strip(), body.domain.strip(),
                               body.owner.strip())


@router.post("/variants", status_code=201)
def post_variant(ws: str, body: NewVariantRequest) -> dict:
    workspace = workspace_or_404(ws)
    if workspace.role == "lecteur":
        raise RepoError("forbidden", "Un lecteur ne crée pas de déclinaison.")
    repo, analysis, _ = _context(ws)
    return editor.new_variant(repo, analysis, workspace_dir(workspace.id), body.kpi_id,
                              body.entity, body.mode, body.owner.strip(),
                              body.justification.strip())


@router.get("/documents/{document_id}")
def get_document(ws: str, document_id: str) -> dict:
    workspace = workspace_or_404(ws)
    repo, analysis, _ = _context(ws)
    return editor.open_document(repo, analysis, workspace_dir(workspace.id),
                                document_id_or_404(document_id))


@router.put("/documents/{document_id}/draft")
def put_draft(ws: str, document_id: str, body: DraftRequest) -> dict:
    workspace = workspace_or_404(ws)
    if workspace.role == "lecteur":
        raise RepoError("forbidden", "Un lecteur ne modifie pas de brouillon.")
    return editor.save_draft(workspace_dir(workspace.id), document_id_or_404(document_id),
                             body.model_dump())


@router.delete("/documents/{document_id}/draft", status_code=204)
def delete_draft(ws: str, document_id: str, discard_layout: bool = False) -> None:
    workspace = workspace_or_404(ws)
    if workspace.role == "lecteur":
        raise RepoError("forbidden", "Un lecteur ne supprime pas de brouillon.")
    editor.delete_draft(workspace_dir(workspace.id), document_id_or_404(document_id), discard_layout)


@router.post("/preview")
def post_preview(ws: str, body: PreviewRequest) -> dict:
    repo, analysis, _ = _context(ws)
    return editor.preview(repo, analysis, body.document)


def _revision_context(ws: str, number: int):
    context = open_context(workspace_or_404(ws).id)
    pull = context.host.get_pull_request(number)
    if pull.state != "open":
        raise RepoError("not_open", "La proposition n'est plus ouverte.")
    if pull.author != context.account:
        raise RepoError("forbidden", "Seul l'auteur peut réviser la proposition.")
    _, block = parse_body(pull.body)
    if not block or block["target"]["kind"] not in ("concept", "kpi", "variant"):
        raise RepoError("not_found", "Document de la proposition introuvable.")
    folder = workspace_dir(context.workspace.id) / ".atlas" / "proposal-drafts" / str(number)
    return context, pull, block, folder


@router.get("/proposals/{number}")
def get_revision_editor(ws: str, number: int) -> dict:
    context, pull, block, folder = _revision_context(ws, number)
    target = block["target"]
    with checkout(context.repo, pull.head) as root:
        analysis = analyze(root, context.repo)
        info = editor.open_document(context.repo, analysis, folder, target["id"])
    raw, _ = read_yaml(context.show(target["path"], pull.head) or "")
    info["document"] = raw
    info["base_version"] = block.get("base_version")
    return info


@router.put("/proposals/{number}/draft")
def put_revision_draft(ws: str, number: int, body: DraftRequest) -> dict:
    _, _, block, folder = _revision_context(ws, number)
    return editor.save_draft(folder, block["target"]["id"], body.model_dump())


@router.delete("/proposals/{number}/draft", status_code=204)
def delete_revision_draft(ws: str, number: int, discard_layout: bool = False) -> None:
    _, _, block, folder = _revision_context(ws, number)
    editor.delete_draft(folder, block["target"]["id"], discard_layout)
