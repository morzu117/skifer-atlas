"""Mes connexions dans un espace (plan 0008).

Aucune réponse ne contient de jeton : le token personnel du repli entre par
`PUT …/token`, la passphrase d'une clé Snowflake par `PUT …/key-pair` (plan 0018), et
n'en ressortent jamais.
"""

from __future__ import annotations

import json
from typing import Annotated

from fastapi import APIRouter
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from ... import connections
from ...proposals import create_access_point_proposal
from ...proposals.create import remove_access_point_proposal
from .common import workspace_or_404

router = APIRouter(prefix="/api/workspaces/{ws}/connections")
# Un point d'accès pas encore déclaré, dans le corps : se connecter et tester avant de le
# proposer (plan 0016). Préfixe à part : `…/connections/{ap}/…` reste sans ambiguïté.
drafts = APIRouter(prefix="/api/workspaces/{ws}/access-point-draft")
MAX_DRAFT_POINT_BYTES = 16 * 1024


def _bounded_draft_point(raw: dict) -> dict:
    if len(json.dumps(raw, ensure_ascii=False).encode("utf-8")) > MAX_DRAFT_POINT_BYTES:
        raise ValueError("Le point d'accès en brouillon dépasse 16 Kio.")
    return raw


DraftPoint = Annotated[dict, AfterValidator(_bounded_draft_point)]


class DeclareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    access_point: dict
    justification: str = Field(min_length=1)


class RemovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    justification: str = Field(min_length=1)


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_point: DraftPoint
    user: str | None = None  # identifiant Snowflake, pour le SSO
    client_secret: str | None = Field(default=None, repr=False)


class AuthorizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user: str | None = None  # identifiant Snowflake ; sinon celui du registre local
    client_secret: str | None = Field(default=None, repr=False)


class KeyPairRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user: str = Field(min_length=1)
    private_key_file: str = Field(min_length=1)
    passphrase: str | None = Field(default=None, repr=False)


class DraftKeyPairRequest(KeyPairRequest):
    access_point: DraftPoint


class PersonalTokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=1, repr=False)
    expires_at: float | None = None


@router.get("")
def list_connections(ws: str) -> list[dict]:
    return connections.list_connections(workspace_or_404(ws).id)


@router.get("/platforms")
def platforms(ws: str) -> list[dict]:
    """Plateformes autorisées par le référent, et celles qu'Atlas sait connecter."""
    return connections.platforms(workspace_or_404(ws).id)


@router.get("/platform-catalog")
def platform_catalog(ws: str) -> list[dict]:
    """Plateformes du panneau, avec leur disponibilité et leur autorisation."""
    return connections.platform_catalog(workspace_or_404(ws).id)


@router.post("", status_code=201)
def declare(ws: str, body: DeclareRequest) -> dict:
    """Déclarer ou modifier un point d'accès : une proposition sur `access_points.yaml`,
    qu'un référent d'espace approuve (ADR 0011)."""
    return create_access_point_proposal(workspace_or_404(ws).id, body.access_point,
                                        body.justification)


@router.post("/{ap}/removal", status_code=201)
def remove(ws: str, ap: str, body: RemovalRequest) -> dict:
    return remove_access_point_proposal(workspace_or_404(ws).id, ap, body.justification)


@router.get("/{ap}/status")
def status(ws: str, ap: str) -> dict:
    return connections.status(workspace_or_404(ws).id, ap)


@router.post("/{ap}/authorize")
def authorize(ws: str, ap: str, body: AuthorizeRequest | None = None) -> dict:
    return connections.authorize(workspace_or_404(ws).id, ap, user=body.user if body else None,
                                 client_secret=body.client_secret if body else None)


@router.post("/{ap}/authorize/cancel")
def cancel_authorization(ws: str, ap: str) -> dict:
    return connections.cancel_authorization(workspace_or_404(ws).id, ap)


@router.put("/{ap}/key-pair")
def key_pair(ws: str, ap: str, body: KeyPairRequest) -> dict:
    """Paire de clés Snowflake : chemin de la clé au registre local, passphrase au coffre."""
    return connections.store_key_pair(workspace_or_404(ws).id, ap, body.user,
                                      body.private_key_file, body.passphrase)


@router.put("/{ap}/token")
def personal_token(ws: str, ap: str, body: PersonalTokenRequest) -> dict:
    return connections.store_personal_token(workspace_or_404(ws).id, ap, body.token,
                                            body.expires_at)


@router.post("/{ap}/test")
def test_connection(ws: str, ap: str) -> dict:
    return connections.check_connection(workspace_or_404(ws).id, ap)


@router.delete("/{ap}/token")
def revoke(ws: str, ap: str) -> dict:
    return connections.revoke(workspace_or_404(ws).id, ap)


@drafts.post("/authorize")
def authorize_draft(ws: str, body: DraftRequest) -> dict:
    return connections.authorize_draft(workspace_or_404(ws).id, body.access_point,
                                       user=body.user, client_secret=body.client_secret)


@drafts.post("/authorize/cancel")
def cancel_authorization_draft(ws: str, body: DraftRequest) -> dict:
    return connections.cancel_authorization(workspace_or_404(ws).id,
                                            str(body.access_point.get("id", "")))


@drafts.put("/key-pair")
def key_pair_draft(ws: str, body: DraftKeyPairRequest) -> dict:
    return connections.store_key_pair_draft(workspace_or_404(ws).id, body.access_point,
                                            body.user, body.private_key_file, body.passphrase)


@drafts.post("/status")
def draft_status(ws: str, body: DraftRequest) -> dict:
    return connections.draft_status(workspace_or_404(ws).id, body.access_point)


@drafts.post("/test")
def test_draft(ws: str, body: DraftRequest) -> dict:
    return connections.check_draft(workspace_or_404(ws).id, body.access_point)


@drafts.get("/credentials")
def draft_credentials(ws: str) -> list[dict]:
    return connections.list_draft_credentials(workspace_or_404(ws).id)


@drafts.delete("/credentials/{ap}")
def forget_draft_credential(ws: str, ap: str) -> dict:
    return connections.forget_draft_credential(workspace_or_404(ws).id, ap)
