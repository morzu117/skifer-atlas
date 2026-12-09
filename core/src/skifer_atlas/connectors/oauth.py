"""OAuth U2M avec PKCE (plan 0008, ADR 0011).

L'API rend l'URL d'autorisation ; le shell Tauri l'ouvre dans le navigateur système.
Atlas écoute le retour sur `127.0.0.1:<port>` cinq minutes au plus, vérifie `state`,
échange le code contre des jetons et les range au coffre. Rien d'autre ne garde de
jeton : ni fichier de cache, ni journal.

Le client public `databricks-cli` n'accepte que l'adresse de retour
`http://localhost:8020` ; un client propre au client déclare son port dans le point
d'accès (`oauth_redirect_port`).

BigQuery utilise les points d'entrée Google fixes et le secret du client déclaré,
conservé au coffre avec les jetons. La boucle locale sert aux tests.
"""

from __future__ import annotations

import base64
import hashlib
import html
import os
import re
import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse

from ..masking import mask_secrets
from ..repo.git import RepoError
from ..vault.model import Credential
from .access_points import AccessPoint
from .http import message_of, request

DEFAULT_CLIENT_ID = "databricks-cli"
SCOPES = "all-apis offline_access"
LISTEN_SECONDS = 300
PORT_RELEASE_WAIT_SECONDS = 2.0
SERVER_POLL_INTERVAL_SECONDS = 0.05


@dataclass(frozen=True)
class Endpoints:
    authorization: str
    token: str
    revocation: str | None = None


def discover(point: AccessPoint) -> Endpoints:
    """Points d'entrée Google fixes ou métadonnées OIDC de l'espace Databricks."""
    if point.platform == "fabric":
        root = os.environ.get("ATLAS_ENTRA_URL", "https://login.microsoftonline.com").rstrip("/")
        parsed = urlparse(root)
        if root != "https://login.microsoftonline.com" and not (
            parsed.scheme in ("http", "https") and parsed.hostname in ("localhost", "127.0.0.1")
            and not parsed.username and not parsed.password and not parsed.path
            and not parsed.query and not parsed.fragment
        ):
            raise RepoError("oauth_unavailable", "Adresse Entra de test invalide : boucle locale requise.")
        base = f"{root}/{point.tenant_id}/oauth2/v2.0"
        return Endpoints(base + "/authorize", base + "/token")
    if point.platform == "bigquery":
        if issue := point.bigquery_issue():
            raise RepoError("invalid_access_point", issue)
        if urlparse(point.base_url).hostname in ("localhost", "127.0.0.1"):
            root = point.base_url
            return Endpoints(root + "/o/oauth2/v2/auth", root + "/token", root + "/revoke")
        return Endpoints("https://accounts.google.com/o/oauth2/v2/auth",
                         "https://oauth2.googleapis.com/token",
                         "https://oauth2.googleapis.com/revoke")
    url = f"{point.base_url}/oidc/.well-known/oauth-authorization-server"
    reply = request("GET", url)
    body = reply.body if isinstance(reply.body, dict) else {}
    if reply.status != 200 or "authorization_endpoint" not in body or "token_endpoint" not in body:
        raise RepoError("oauth_unavailable", f"OAuth indisponible sur {point.host} "
                        f"(HTTP {reply.status}) : utiliser un token personnel.")
    origin = urlparse(point.base_url)
    endpoints = (body["authorization_endpoint"], body["token_endpoint"],
                 body.get("revocation_endpoint"))
    for endpoint in endpoints:
        if endpoint is None:
            continue
        if not isinstance(endpoint, str):
            raise RepoError("oauth_unavailable", "Métadonnées OAuth invalides : adresse "
                            "de point d'entrée incorrecte.")
        try:
            parsed = urlparse(endpoint)
        except ValueError:
            raise RepoError("oauth_unavailable", "Métadonnées OAuth invalides : adresse "
                            "de point d'entrée incorrecte.") from None
        if (parsed.scheme != origin.scheme or parsed.netloc.lower() != origin.netloc.lower()
                or parsed.username or parsed.password or not parsed.path or parsed.fragment):
            raise RepoError("oauth_unavailable", "Métadonnées OAuth invalides : les points "
                            "d'entrée doivent appartenir à l'hôte du point d'accès.")
    return Endpoints(*endpoints)


def client_for(point: AccessPoint) -> str:
    """Client déclaré ; futur point de repli pour un client de la build."""
    if point.platform in ("bigquery", "fabric") and not point.oauth_client_id:
        raise RepoError("oauth_client_required", "Déclarer oauth_client_id pour ce point BigQuery.")
    return point.oauth_client_id or DEFAULT_CLIENT_ID


def pkce() -> tuple[str, str]:
    """(verifier, challenge S256), RFC 7636."""
    verifier = secrets.token_urlsafe(64)[:96]
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return verifier, base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def _credential(body: dict, client_id: str, previous: Credential | None = None) -> Credential:
    if not isinstance(body.get("access_token"), str):
        raise RepoError("oauth_failed", "Réponse OAuth sans jeton d'accès.")
    expires_in = body.get("expires_in")
    return Credential(
        kind="oauth",
        access_token=body["access_token"],
        refresh_token=body.get("refresh_token") or (previous.refresh_token if previous else None),
        expires_at=time.time() + float(expires_in) if expires_in is not None else None,
        client_id=client_id,
        host=previous.host if previous else None,
        client_secret=previous.client_secret if previous else None,
    )


ENTRA_ERRORS = {
    "650052": "Le principal de service Azure SQL Database manque. Étape 3 du mode opératoire : créer le principal de service Azure SQL Database.",
    "500113": "L'URI de redirection est absente. Étape 2.2 du mode opératoire : ajouter la plateforme Applications mobiles et de bureau avec http://localhost.",
    "7000218": "Les flux clients publics sont désactivés. Étape 2.3 du mode opératoire : les autoriser.",
    "65001": "Le consentement est requis ou refusé. Étape 2.5 du mode opératoire : accorder le consentement nécessaire.",
    "700016": "Application introuvable dans le tenant. Étape 2.6 du mode opératoire : vérifier les ID d'application et de l'annuaire.",
}


def entra_error(message: str) -> tuple[str | None, str]:
    match = re.search(r"AADSTS(650052|500113|7000218|65001|700016)\b", message, re.IGNORECASE)
    if match:
        number = match.group(1)
        return "aadsts" + number, ENTRA_ERRORS[number]
    return None, message


def exchange(endpoints: Endpoints, client_id: str, code: str, verifier: str,
             redirect_uri: str, client_secret: str | None = None) -> Credential:
    form = {
        "grant_type": "authorization_code", "client_id": client_id, "code": code,
        "code_verifier": verifier, "redirect_uri": redirect_uri,
    }
    if client_secret is not None:
        form["client_secret"] = client_secret
    reply = _secret_request(endpoints.token, form, client_secret)
    if reply.status != 200 or not isinstance(reply.body, dict):
        message = message_of(reply.body, code, verifier, client_secret)
        error_code, message = entra_error(message)
        raise RepoError(error_code or "oauth_failed", message)
    credential = _credential(reply.body, client_id)
    credential.client_secret = client_secret
    return credential


def _secret_request(url: str, form: dict, secret: str | None):
    try:
        return request("POST", url, form=form)
    except RepoError as error:
        raise RepoError(error.code, mask_secrets(error.message, secret, form.get("code"),
                                                 form.get("code_verifier"),
                                                 form.get("refresh_token"))) from None


class RefreshRefused(Exception):
    """Le serveur refuse le jeton de rafraîchissement : il faut se reconnecter."""


def refresh(endpoints: Endpoints, credential: Credential) -> Credential:
    if not credential.refresh_token:
        raise RefreshRefused
    client_id = credential.client_id or DEFAULT_CLIENT_ID
    form = {"grant_type": "refresh_token", "client_id": client_id,
            "refresh_token": credential.refresh_token}
    if credential.client_secret is not None:
        form["client_secret"] = credential.client_secret
    reply = _secret_request(endpoints.token, form, credential.client_secret)
    if reply.status in (400, 401):
        raise RefreshRefused
    if reply.status != 200 or not isinstance(reply.body, dict):
        raise RepoError("oauth_failed", f"Rafraîchissement impossible (HTTP {reply.status}).")
    return _credential(reply.body, client_id, credential)


def revoke(endpoints: Endpoints, credential: Credential, google: bool = False) -> bool:
    """Révocation côté serveur, si le serveur en publie le point d'entrée."""
    if endpoints.revocation is None:
        return False
    if google:
        token = credential.refresh_token or credential.access_token
        return request("POST", endpoints.revocation, form={"token": token}).status == 200
    done = True
    for token, hint in ((credential.refresh_token, "refresh_token"),
                        (credential.access_token, "access_token")):
        if token:
            reply = request("POST", endpoints.revocation, form={
                "token": token, "token_type_hint": hint,
                "client_id": credential.client_id or DEFAULT_CLIENT_ID})
            done = done and reply.status == 200
    return done


# --- flux d'autorisation ------------------------------------------------------------------

@dataclass
class Flow:
    key: tuple[str, str]  # (espace, point d'accès)
    state: str
    verifier: str
    redirect_uri: str
    client_id: str
    endpoints: Endpoints
    on_success: Callable[[Credential], None]
    client_secret: str | None = field(default=None, repr=False)
    status: str = "pending"  # pending | connected | failed | expired
    error: str | None = None
    error_code: str | None = None
    server: ThreadingHTTPServer | None = field(default=None, repr=False)
    # Tenu par le retour du navigateur de l'échange du code jusqu'à l'enregistrement : abandonner
    # le flux attend la fin de l'enregistrement en cours, ou l'empêche de commencer.
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    closing: threading.Event = field(default_factory=threading.Event, repr=False)
    closed: threading.Event = field(default_factory=threading.Event, repr=False)
    finish_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def abandon(self, error: str) -> None:
        """Arrête le flux (annulé ou remplacé) : l'écoute est fermée et un retour tardif du
        navigateur, état PKCE compris, ne peut plus rien enregistrer."""
        with self.lock:
            self.finish("failed", error, wait=True)

    def finish(self, status: str, error: str | None = None, wait: bool = False) -> None:
        """Ferme l'écoute avant de publier l'issue du flux."""
        with self.finish_lock:
            if self.status != "pending":
                return
            self.closing.set()
            try:
                if self.server is not None:
                    _close(self.server)
                    self.server = None
                self.status, self.error = status, error
                self.client_secret = None
            finally:
                self.closed.set()


def _close(server: ThreadingHTTPServer) -> None:
    server.shutdown()
    server.server_close()


_PAGE = """<!doctype html><html lang="fr"><meta charset="utf-8"><title>Skifer Atlas</title>
<body style="font-family: system-ui, sans-serif; margin: 3rem"><p>{message}</p></body></html>"""


def _handler(flow: Flow) -> type[BaseHTTPRequestHandler]:
    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *args) -> None:  # l'URL porte le code : rien au journal
            pass

        def do_GET(self) -> None:
            query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            if not query:
                self._reply(404, "Adresse inconnue.")
                return
            if query.get("state") != flow.state:
                self._reply(400, "Réponse OAuth inattendue : relancer la connexion depuis Atlas.")
                return
            with flow.lock:
                if flow.status != "pending":  # annulé, remplacé ou expiré : rien ne s'enregistre
                    self._reply(410, "Cette connexion a été annulée ou remplacée. Revenir dans "
                                "Atlas et la relancer.")
                    return
                if "error" in query:
                    message = mask_secrets(query.get("error_description") or query["error"],
                                           flow.client_secret, query.get("code"), flow.verifier)
                    flow.error_code, message = entra_error(message)
                    flow.finish("failed", message)
                    self._reply(400, "Connexion refusée. Revenir dans Atlas pour réessayer.")
                    return
                try:
                    credential = exchange(flow.endpoints, flow.client_id, query.get("code", ""),
                                          flow.verifier, flow.redirect_uri, flow.client_secret)
                    flow.on_success(credential)
                except RepoError as error:
                    flow.error_code = error.code
                    flow.finish("failed", error.message)
                    self._reply(502, "La connexion a échoué. Revenir dans Atlas pour réessayer.")
                    return
                flow.finish("connected")
            self._reply(200, "Connexion réussie : vous pouvez fermer cet onglet et revenir "
                        "dans Atlas.")

        def _reply(self, status: int, message: str) -> None:
            body = _PAGE.format(message=html.escape(message)).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

    return Callback


class Flows:
    """Flux en cours, un par port d'écoute : en relancer un remplace le précédent."""

    def __init__(self) -> None:
        self._by_port: dict[int, Flow] = {}
        self._last: dict[tuple[str, str], Flow] = {}
        self._lock = threading.Lock()

    def start(self, key: tuple[str, str], point: AccessPoint,
              on_success: Callable[[Credential], None],
              listen_seconds: float = LISTEN_SECONDS,
              client_secret: str | None = None) -> str:
        endpoints = discover(point)
        port = point.redirect_port
        client_id = client_for(point)
        verifier, challenge = pkce()
        flow = Flow(key, secrets.token_urlsafe(24), verifier, f"http://localhost:{port}",
                    client_id, endpoints, on_success, client_secret)
        with self._lock:
            previous = self._by_port.get(port)
            if previous is not None:
                if previous.closing.is_set():
                    if not previous.closed.wait(PORT_RELEASE_WAIT_SECONDS):
                        raise RepoError("oauth_port_busy", f"Le port {port} est en cours de libération.")
                elif previous.status == "pending":
                    previous.abandon("Remplacé par une nouvelle connexion.")
                del self._by_port[port]
            try:
                # 127.0.0.1 seulement : le retour ne vient que du navigateur de ce poste.
                server = ThreadingHTTPServer(("127.0.0.1", port), _handler(flow))
            except OSError:
                raise RepoError("oauth_port_busy", f"Le port {port} est occupé : fermer "
                                "l'autre connexion OAuth en cours (CLI Databricks…) puis "
                                "réessayer.") from None
            server.daemon_threads = True
            flow.server = server
            self._by_port[port] = flow
            self._last[key] = flow
            threading.Thread(target=server.serve_forever,
                             kwargs={"poll_interval": SERVER_POLL_INTERVAL_SECONDS},
                             daemon=True).start()

        def expire() -> None:
            with flow.lock:
                flow.finish("expired", "Délai de connexion dépassé (5 minutes).")

        timer = threading.Timer(listen_seconds, expire)
        timer.daemon = True
        timer.start()
        params = {
            "client_id": client_id, "response_type": "code", "redirect_uri": flow.redirect_uri,
            "scope": SCOPES, "state": flow.state, "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
        if point.platform == "bigquery":
            params.update(scope="https://www.googleapis.com/auth/bigquery",
                          access_type="offline", prompt="consent")
        if point.platform == "fabric":
            params.update(scope="https://database.windows.net/user_impersonation offline_access",
                          prompt="select_account")
        return endpoints.authorization + "?" + urlencode(params)

    def cancel(self, key: tuple[str, str]) -> Flow | None:
        """Abandonne le flux en cours de ce point d'accès, s'il attend encore : le port est
        libéré et le retour tardif du navigateur ne connecte rien. Rend ce flux, ou `None` s'il
        n'y en avait pas en attente : un ancien flux du même identifiant ne compte pas. Un
        enregistrement déjà en cours est attendu, pas interrompu. Sous le verrou des démarrages,
        une autre autorisation ne voit jamais le port à moitié libéré."""
        with self._lock:
            flow = self._last.get(key)
            if flow is None or flow.status != "pending":
                return None
            flow.abandon("Connexion annulée.")
            for port, held in list(self._by_port.items()):
                if held is flow:
                    del self._by_port[port]
        return flow

    def last(self, key: tuple[str, str]) -> Flow | None:
        with self._lock:
            return self._last.get(key)

    def forget_workspace(self, workspace_id: str) -> None:
        with self._lock:
            keys = [key for key in self._last if key[0] == workspace_id]
        for key in keys:
            self.cancel(key)
        with self._lock:
            for key in keys:
                self._last.pop(key, None)

    def stop_all(self) -> None:
        with self._lock:
            flows, self._by_port = list(self._by_port.values()), {}
        for flow in flows:
            flow.finish("failed", "Arrêt.", wait=True)


FLOWS = Flows()
