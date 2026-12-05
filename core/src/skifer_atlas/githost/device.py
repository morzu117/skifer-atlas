"""Jeton GitHub par le device flow d'OAuth, rangé au coffre de l'espace (plan 0025, ADR 0029).

Atlas affiche un code ; l'utilisateur le saisit sur `github.com/login/device`, depuis le
navigateur de son choix. Aucun champ ne reçoit de jeton, et aucune adresse de retour
n'est à ouvrir sur le poste : c'est le flux prévu par GitHub pour les applications de
bureau.

- Le client OAuth est celui de l'organisation qui distribue Atlas :
  `ATLAS_GITHUB_CLIENT_ID`. Sans lui, `github_not_configured`.
- L'interface relit le flux (`poll`) ; Atlas n'interroge GitHub qu'au rythme demandé
  (`interval`, allongé à chaque `slow_down`).
- Le jeton obtenu va droit au coffre de l'espace (`<espace>/@github`). Pour rejoindre un
  dépôt privé, l'espace n'existe pas encore : le jeton reste en mémoire du processus,
  dans son flux, jusqu'à ce que `join_workspace` le reprenne (`pending`) et le range sous
  l'identifiant lu dans `atlas.yaml`. Un flux expire avec son code.
"""

from __future__ import annotations

import json
import os
import secrets
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field

from ..masking import mask_secrets
from ..paths import is_workspace_id
from ..repo.git import RepoError
from ..tls import TLS_MESSAGE, verification_failed
from ..vault import GITHUB_ENTRY, Credential, Vault

GITHUB_URL = "https://github.com"
SCOPE = "repo"  # dépôts privés, branches et pull requests
GRANT = "urn:ietf:params:oauth:grant-type:device_code"
KEEP_AFTER_CONNECT = 15 * 60  # secondes : délai laissé pour rejoindre l'espace
POLL_LOCK_TIMEOUT = 0.1  # une relecture ne doit pas attendre la réponse réseau (30 s)


def client_id() -> str | None:
    return os.environ.get("ATLAS_GITHUB_CLIENT_ID") or None


def _base() -> str:
    return (os.environ.get("ATLAS_GITHUB_URL") or GITHUB_URL).rstrip("/")


def _post(path: str, fields: dict[str, str]) -> dict:
    request = urllib.request.Request(
        f"{_base()}{path}", method="POST", data=urllib.parse.urlencode(fields).encode(),
        headers={"Accept": "application/json", "User-Agent": "skifer-atlas",
                 "Content-Type": "application/x-www-form-urlencoded"})
    return _open(request)


def _open(request: urllib.request.Request, *, require_success: bool = False) -> dict:
    """Même transport pour le device flow et la sonde HTTPS explicite."""
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        if require_success:
            raise RepoError("host_failed", f"GitHub a répondu {error.code}.") from None
        try:
            return json.loads(error.read() or b"{}")
        except ValueError:
            raise RepoError("device_flow_failed", f"GitHub a répondu {error.code}.") from None
    except (urllib.error.URLError, ssl.SSLCertVerificationError, TimeoutError, ValueError) as error:
        if verification_failed(error):
            raise RepoError("tls_verification_failed", TLS_MESSAGE) from None
        raise RepoError("host_unreachable", f"GitHub injoignable : {error}") from None


@dataclass
class Flow:
    id: str
    workspace_id: str | None
    device_code: str = field(repr=False)
    interval: int
    expires_at: float
    next_poll: float = 0
    status: str = "pending"  # pending, connected, denied, expired, store_failed
    credential: Credential | None = field(default=None, repr=False)
    polling: threading.Lock = field(default_factory=threading.Lock, repr=False)
    generation: int | None = None


_flows: dict[str, Flow] = {}
_lock = threading.Lock()


def _purge(now: float) -> None:
    for key in [k for k, f in _flows.items()
                if now > f.expires_at + (KEEP_AFTER_CONNECT if f.status == "connected" else 0)]:
        del _flows[key]


def start(workspace_id: str | None = None) -> dict:
    """Demande un code à GitHub. Rend ce que l'interface affiche, jamais le `device_code`."""
    if workspace_id is not None and not is_workspace_id(workspace_id):
        raise RepoError("not_found", "Espace invalide.")
    generation = None
    if workspace_id is not None:
        from ..connections import _flow_generation

        generation = _flow_generation(workspace_id)
    client = client_id()
    if client is None:
        raise RepoError("github_not_configured", "Aucun client OAuth GitHub configuré pour "
                        "Atlas (ATLAS_GITHUB_CLIENT_ID).")
    answer = _post("/login/device/code", {"client_id": client, "scope": SCOPE})
    if "device_code" not in answer:
        raise RepoError("device_flow_failed", "GitHub a refusé la demande de code : "
                        f"{answer.get('error_description') or answer.get('error') or '?'}.")
    now = time.time()
    flow = Flow(id=secrets.token_urlsafe(16), workspace_id=workspace_id,
                device_code=answer["device_code"], interval=int(answer.get("interval", 5)),
                expires_at=now + int(answer.get("expires_in") or 900), generation=generation)
    with _lock:
        _purge(now)
        _flows[flow.id] = flow
    return {"flow": flow.id, "user_code": answer["user_code"],
            "verification_uri": answer["verification_uri"],
            "expires_in": int(flow.expires_at - now), "interval": flow.interval}


def _account(token: str) -> str | None:
    from .github import GitHubHost

    try:
        return GitHubHost("", "", token).current_account()
    except RepoError:
        return None


def _flow(flow_id: str) -> Flow:
    with _lock:
        _purge(time.time())
        flow = _flows.get(flow_id)
    if flow is None:
        raise RepoError("not_found", "Connexion GitHub inconnue ou expirée : recommencer.")
    return flow


def poll(flow_id: str) -> dict:
    """Où en est le flux. Au plus une requête à GitHub par intervalle, même pour deux
    relectures simultanées. Si GitHub tarde, la seconde rend l'état courant."""
    flow = _flow(flow_id)
    if not flow.polling.acquire(timeout=POLL_LOCK_TIMEOUT):
        return _state(flow)
    try:
        return _poll(flow)
    finally:
        flow.polling.release()


def _poll(flow: Flow) -> dict:
    now = time.time()
    if flow.status == "pending" and now > flow.expires_at:
        flow.status = "expired"
    if flow.status != "pending" or now < flow.next_poll:
        return _state(flow)
    flow.next_poll = now + flow.interval
    answer = _post("/login/oauth/access_token", {"client_id": client_id() or "",
                                                 "device_code": flow.device_code,
                                                 "grant_type": GRANT})
    error = answer.get("error")
    if error == "slow_down":
        # GitHub rend le nouvel intervalle ; à défaut, +5 s comme le dit sa documentation.
        flow.interval = int(answer["interval"]) if "interval" in answer else flow.interval + 5
        flow.next_poll = now + flow.interval
    elif error == "access_denied":
        flow.status = "denied"
    elif error == "expired_token":
        flow.status = "expired"
    elif error and error != "authorization_pending":
        flow.status = "denied"
        detail = mask_secrets(str(answer.get("error_description") or error), flow.device_code)
        raise RepoError("device_flow_failed", f"GitHub a refusé la connexion : {detail}.")
    elif not error and answer.get("access_token"):
        token = answer["access_token"]
        expires_in = answer.get("expires_in")
        credential = Credential(
            kind="github", access_token=token, refresh_token=answer.get("refresh_token"),
            expires_at=now + int(expires_in) if expires_in else None,
            client_id=client_id(), account=_account(token))
        if flow.workspace_id is not None:
            try:
                from ..connections import _store_declared

                _store_declared((flow.workspace_id, GITHUB_ENTRY),
                                lambda: Vault().put(flow.workspace_id, GITHUB_ENTRY, credential),
                                flow.generation)
            except RepoError:
                # GitHub a consommé le code : une nouvelle connexion est nécessaire.
                # La réponse ne doit contenir aucun jeton ni détail du coffre.
                flow.status = "store_failed"
                return _state(flow)
        # Un second poll peut rendre l'état courant sans prendre le verrou. Ne publier
        # « connected » qu'une fois le jeton réellement disponible dans le coffre.
        flow.credential = credential
        flow.status = "connected"
        if flow.workspace_id is not None:
            with _lock:
                _flows.pop(flow.id, None)
    return _state(flow)


def _state(flow: Flow) -> dict:
    status = ("expired" if flow.status == "pending" and time.time() > flow.expires_at
              else flow.status)
    found: dict = {"status": status, "interval": flow.interval}
    if flow.credential is not None:
        found["account"] = flow.credential.account
    if flow.workspace_id is not None:
        found["workspace"] = flow.workspace_id
    return found


def pending(flow_id: str) -> Credential:
    """Le jeton d'un flux abouti sans espace (adhésion). Il reste dans le flux jusqu'à
    `release` : une adhésion qui échoue peut être retentée sans refaire le flux."""
    flow = _flow(flow_id)
    if flow.status != "connected" or flow.credential is None or flow.workspace_id is not None:
        raise RepoError("not_found", "Connexion GitHub inconnue, inachevée ou expirée.")
    return flow.credential


def release(flow_id: str) -> None:
    with _lock:
        _flows.pop(flow_id, None)


def stored(workspace_id: str) -> Credential | None:
    return Vault().get(workspace_id, GITHUB_ENTRY)


def store(workspace_id: str, credential: Credential) -> None:
    Vault().put(workspace_id, GITHUB_ENTRY, credential)


def forget(workspace_id: str) -> bool:
    return Vault().delete(workspace_id, GITHUB_ENTRY)


def forget_flows(workspace_id: str) -> None:
    with _lock:
        flows = [flow for flow in _flows.values() if flow.workspace_id == workspace_id]
    for flow in flows:
        with flow.polling:
            flow.status = "denied"
            flow.credential = None
            with _lock:
                _flows.pop(flow.id, None)
