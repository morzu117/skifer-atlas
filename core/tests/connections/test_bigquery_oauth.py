"""OAuth Google : contrats vérifiables sans réseau et parcours sur le faux service."""

import socket
import time
import urllib.error
import urllib.request
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode, urlparse

import pytest
from fake_bigquery import FakeBigQuery
from fake_databricks import free_port
from test_connections import client, env, space  # noqa: F401

from skifer_atlas.connectors import oauth
from skifer_atlas.connectors.access_points import AccessPoint
from skifer_atlas.connectors.http import Response
from skifer_atlas.repo.git import RepoError
from skifer_atlas.vault import Credential, Vault


def point(**changes):
    raw = {"id": "bq-fr", "platform": "bigquery", "host": "https://bigquery.googleapis.com",
           "project": "projet-test", "owner": "claire.m", "oauth_client_id": "client"}
    raw.update(changes)
    return AccessPoint.model_validate(raw)


def test_points_fixes_et_refus_sans_reseau(monkeypatch):
    monkeypatch.setattr(oauth, "request", lambda *a, **kw: pytest.fail("appel réseau"))
    endpoints = oauth.discover(point())
    assert endpoints.token == "https://oauth2.googleapis.com/token"
    assert endpoints.authorization == "https://accounts.google.com/o/oauth2/v2/auth"
    assert endpoints.revocation == "https://oauth2.googleapis.com/revoke"
    with pytest.raises(RepoError, match="host"):
        oauth.discover(point(host="https://malveillant.example"))
    with pytest.raises(RepoError) as error:
        oauth.client_for(point(oauth_client_id=None))
    assert error.value.code == "oauth_client_required"


def test_secret_coffre_echange_rafraichissement_et_masquage(monkeypatch):
    forms = []

    def request(method, url, *, form):
        forms.append(form)
        return Response(200, {"access_token": "acces", "refresh_token": "rafraichissement"})

    monkeypatch.setattr(oauth, "request", request)
    endpoints = oauth.discover(point())
    credential = oauth.exchange(endpoints, "client", "code", "verif", "retour", "secret-client")
    renewed = oauth.refresh(endpoints, credential)
    assert all(form["client_secret"] == "secret-client" for form in forms)
    assert renewed.client_secret == "secret-client"
    assert "secret-client" not in repr(renewed) + str(renewed.describe())
    assert Credential.from_json('{"kind":"oauth","access_token":"ancien"}').client_secret is None
    monkeypatch.setattr(oauth, "request", lambda *a, **kw: Response(400, {"error": "secret-client code-unique verif-unique"}))
    with pytest.raises(RepoError) as error:
        oauth.exchange(endpoints, "client", "code-unique", "verif-unique", "retour", "secret-client")
    assert all(value not in error.value.message for value in ("secret-client", "code-unique", "verif-unique"))


def test_parcours_google(client, env):  # noqa: F811
    fake = FakeBigQuery()
    try:
        raw = point(host=fake.url, oauth_redirect_port=free_port()).public()
        space("nordis", [raw])
        # La gouvernance de l'exemple ne déclare pas BigQuery.
        import yaml

        from skifer_atlas.workspaces import repo_dir
        path = repo_dir("nordis") / "governance.yaml"
        governance = yaml.safe_load(path.read_text())
        governance["allowed_platforms"].append("bigquery")
        path.write_text(yaml.safe_dump(governance))
        url = "/api/workspaces/nordis/connections/bq-fr"
        assert client.post(url + "/authorize").json()["detail"]["code"] == "client_secret_required"
        response = client.post(url + "/authorize", json={"client_secret": fake.state.client_secret})
        assert response.status_code == 200
        assert fake.state.client_secret not in response.json()["authorize_url"]
        with urllib.request.urlopen(response.json()["authorize_url"], timeout=10) as page:
            assert page.status == 200
        assert oauth.FLOWS.last(("nordis", "bq-fr")).client_secret is None
        credential = Vault().get("nordis", "bq-fr")
        assert credential.client_secret == fake.state.client_secret
        assert client.get(url + "/status").json()["client_secret_known"] is True
        assert client.post(url + "/test").json()["ok"] is True
        assert client.put(url + "/token", json={"token": "personnel"}).json()["detail"]["code"] == "wrong_auth_mode"
        assert client.delete(url + "/token").json()["remote_revoked"] is True
        assert fake.state.revoked == [credential.refresh_token]
        assert Vault().get("nordis", "bq-fr") is None
        assert all(secret not in " ".join(client.bodies) for secret in
                   (fake.state.client_secret, credential.access_token, credential.refresh_token))
    finally:
        fake.close()


def test_ancien_coffre_et_ordre_positionnel():
    old = Credential.from_json('{"kind":"github","access_token":"ancien","account":"alice"}')
    assert old.account == "alice" and old.client_secret is None
    assert Credential("github", "jeton", None, None, None, None, False, "alice").account == "alice"


def test_client_change_ne_reutilise_pas_le_secret(env, monkeypatch):  # noqa: F811
    from skifer_atlas import connections

    p = point()
    vault = Vault()
    vault.put("nordis", p.id, Credential("oauth", "a", client_id="ancien", host=p.base_url,
                                         client_secret="secret"))
    stored = vault.get("nordis", p.id)
    assert not connections._summary("nordis", p, stored, [], {})["client_secret_known"]
    monkeypatch.setattr(oauth.FLOWS, "start", lambda *a, **k: pytest.fail("flux démarré"))
    with pytest.raises(RepoError) as error:
        connections._authorize("nordis", p, vault, 1)
    assert error.value.code == "client_secret_required"
    stored.client_id = "client"
    vault.put("nordis", p.id, stored)
    assert connections._summary("nordis", p, stored, [], {})["client_secret_known"]
    monkeypatch.setattr(oauth.FLOWS, "start", lambda *a, **k: k["client_secret"])
    assert connections._authorize("nordis", p, vault, 1)["authorize_url"] == "secret"


def test_autorisation_refuse_secret_lie_autre_hote(env, monkeypatch):  # noqa: F811
    from skifer_atlas import connections

    p = point()
    vault = Vault()
    credential = Credential("oauth", "acces", client_id="client", host="https://autre.example",
                            client_secret="secret-stocke")
    vault.put("nordis", p.id, credential)
    monkeypatch.setattr(oauth.FLOWS, "start", lambda *a, **kw: pytest.fail("flux démarré"))
    with pytest.raises(RepoError) as error:
        connections._authorize("nordis", p, vault, 1)
    assert error.value.code == "access_host_mismatch"
    assert vault.get("nordis", p.id) == credential


def test_rafraichissement_sans_secret_visible_par_les_appelants(env, monkeypatch):  # noqa: F811
    from skifer_atlas import connections
    from skifer_atlas.compare import service

    p = point()
    vault = Vault()
    credential = Credential("oauth", "acces", "refresh", expires_at=1, client_id="client",
                            host=p.base_url)
    vault.put("nordis", p.id, credential)
    monkeypatch.setattr(oauth, "request", lambda *a, **kw: pytest.fail("appel au jeton"))
    monkeypatch.setattr(connections, "access_point", lambda *a: p)
    monkeypatch.setattr(connections, "_allowed", lambda *a: set())
    monkeypatch.setattr(connections, "_names", lambda *a: {})
    status = connections.status("nordis", p.id, vault)
    assert status["error"]["code"] == "client_secret_required"
    assert status["my_access"] == "connected"
    assert status["client_secret_known"] is False
    result = connections.check_connection("nordis", p.id, vault)
    assert result["ok"] is False and result["error"]["code"] == "client_secret_required"
    prepared = SimpleNamespace(plans=[SimpleNamespace(access_point=p.id)])
    with pytest.raises(RepoError) as error:
        service.missing_access("nordis", prepared)
    assert error.value.code == "client_secret_required"
    assert vault.get("nordis", p.id) == credential


@pytest.mark.parametrize("operation", ["echange", "rafraichissement"])
def test_erreur_reseau_masque_secrets(monkeypatch, operation):
    secret, code, verifier, refresh = "secret-client", "code-prive", "verifier-prive", "refresh-prive"

    def request(method, url, *, form):
        raise RepoError("host_unreachable", "réseau : " + " ".join(form.values()))

    monkeypatch.setattr(oauth, "request", request)
    endpoints = oauth.discover(point())
    with pytest.raises(RepoError) as error:
        if operation == "echange":
            oauth.exchange(endpoints, "client", code, verifier, "retour", secret)
        else:
            oauth.refresh(endpoints, Credential("oauth", "acces", refresh, client_id="client",
                                                client_secret=secret))
    assert error.value.code == "host_unreachable"
    assert all(value not in error.value.message for value in (secret, code, verifier, refresh))


@pytest.mark.parametrize("issue", ["expired", "cancelled", "replaced", "connected"])
def test_secret_efface_en_fin_de_flux(issue):
    flow = oauth.Flow(("ws", "ap"), "state", "verifier", "retour", "client",
                      oauth.Endpoints("a", "b"), lambda c: None, "secret")
    if issue in ("cancelled", "replaced"):
        flow.abandon(issue)
    else:
        flow.finish(issue)
    assert flow.client_secret is None


def setup_bigquery(fake, declared=True):
    import yaml

    from skifer_atlas.workspaces import repo_dir

    raw = point(host=fake.url, oauth_redirect_port=free_port()).public()
    space("nordis", [raw] if declared else [])
    path = repo_dir("nordis") / "governance.yaml"
    governance = yaml.safe_load(path.read_text())
    governance["allowed_platforms"].append("bigquery")
    path.write_text(yaml.safe_dump(governance))
    return raw


def complete(response):
    assert response.status_code == 200, response.text
    url = response.json()["authorize_url"]
    with urllib.request.urlopen(url, timeout=10) as page:
        assert page.status == 200
    # Le flux réussi ferme son écoute dans un fil : une reconnexion immédiate trouverait
    # encore le port de retour occupé. Un utilisateur met des secondes, le test non.
    port = urlparse(parse_qs(urlparse(url).query)["redirect_uri"][0]).port
    deadline = time.monotonic() + 10
    while True:
        try:
            with socket.socket() as probe:
                # Comme le serveur de retour d'Atlas : seule une écoute encore ouverte gêne.
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                probe.bind(("127.0.0.1", port))
            return
        except OSError:
            assert time.monotonic() < deadline, f"port {port} jamais libéré"
            time.sleep(0.05)


def test_brouillon_remplace_et_oublie(client, env):  # noqa: F811
    fake = FakeBigQuery()
    try:
        raw = setup_bigquery(fake, declared=False)
        root = "/api/workspaces/nordis/access-point-draft"
        body = {"access_point": raw, "client_secret": fake.state.client_secret}
        first = client.post(root + "/authorize", json=body)
        previous = oauth.FLOWS.last(("nordis", raw["id"]))
        second = client.post(root + "/authorize", json=body)
        assert previous.status == "failed" and previous.client_secret is None
        complete(second)
        assert first.json()["authorize_url"] != second.json()["authorize_url"]
        credential = Vault().get("nordis", raw["id"])
        assert credential.client_secret == fake.state.client_secret and credential.refresh_token
        assert client.delete(root + "/credentials/" + raw["id"]).status_code == 200
        assert Vault().get("nordis", raw["id"]) is None
    finally:
        fake.close()


def test_rafraichissement_refuse_et_reconnexion(client, env):  # noqa: F811
    fake = FakeBigQuery()
    try:
        setup_bigquery(fake)
        root = "/api/workspaces/nordis/connections/bq-fr"
        complete(client.post(root + "/authorize", json={"client_secret": fake.state.client_secret}))
        vault = Vault()
        old = vault.get("nordis", "bq-fr")
        old.expires_at = 1
        vault.put("nordis", "bq-fr", old)
        fake.state.refuse_refresh = True
        assert client.post(root + "/test").json()["error"]["code"] == "access_expired"
        assert client.get(root + "/status").json()["my_access"] == "expired"
        assert vault.get("nordis", "bq-fr").client_secret == fake.state.client_secret
        fake.state.refuse_refresh = False
        complete(client.post(root + "/authorize"))
        assert vault.get("nordis", "bq-fr").rejected is False
    finally:
        fake.close()


@pytest.mark.parametrize("second_refusal", [False, True])
def test_refus_requete_rafraichit(client, env, second_refusal):  # noqa: F811
    fake = FakeBigQuery()
    try:
        setup_bigquery(fake)
        root = "/api/workspaces/nordis/connections/bq-fr"
        complete(client.post(root + "/authorize", json={"client_secret": fake.state.client_secret}))
        fake.state.valid.clear()
        if second_refusal:
            fake.state.status = 401
        result = client.post(root + "/test").json()
        assert result["ok"] is not second_refusal
        if second_refusal:
            assert result["error"]["code"] == "access_expired"
        assert fake.state.token_requests[-1]["grant_type"] == "refresh_token"
        assert fake.state.token_requests[-1]["client_secret"] == fake.state.client_secret
    finally:
        fake.close()


def test_port_occupe_et_annulation(client, env):  # noqa: F811
    fake = FakeBigQuery()
    try:
        raw = setup_bigquery(fake)
        root = "/api/workspaces/nordis/connections/bq-fr"
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", raw["oauth_redirect_port"]))
            occupied.listen()
            result = client.post(root + "/authorize", json={"client_secret": fake.state.client_secret})
            assert result.json()["detail"]["code"] == "oauth_port_busy"
        response = client.post(root + "/authorize", json={"client_secret": fake.state.client_secret})
        flow = oauth.FLOWS.last(("nordis", "bq-fr"))
        state = parse_qs(urlparse(response.json()["authorize_url"]).query)["state"][0]
        client.post(root + "/authorize/cancel")
        assert flow.client_secret is None
        with pytest.raises((urllib.error.URLError, ConnectionError)):
            urllib.request.urlopen(f"http://127.0.0.1:{raw['oauth_redirect_port']}/?state={state}&code=late", timeout=2)
        assert Vault().get("nordis", "bq-fr") is None
    finally:
        fake.close()


@pytest.mark.parametrize("failure", ["state", "denied", "exchange"])
def test_retour_refuse_sans_secrets(client, env, failure):  # noqa: F811
    fake = FakeBigQuery()
    try:
        raw = setup_bigquery(fake)
        root = "/api/workspaces/nordis/connections/bq-fr"
        secret = fake.state.client_secret if failure != "exchange" else "secret-incorrect"
        response = client.post(root + "/authorize", json={"client_secret": secret})
        flow = oauth.FLOWS.last(("nordis", "bq-fr"))
        if failure == "exchange":
            target = response.json()["authorize_url"]
        else:
            query = {"state": "faux" if failure == "state" else flow.state,
                     "code": "code-prive", "error": "access_denied",
                     "error_description": f"{secret} code-prive {flow.verifier}"}
            target = f"http://127.0.0.1:{raw['oauth_redirect_port']}/?" + urlencode(query)
        with pytest.raises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(target, timeout=5)
        assert error.value.code in (400, 502)
        status = client.get(root + "/status").text
        assert all(value not in status for value in (secret, "code-prive", flow.verifier))
        assert Vault().get("nordis", "bq-fr") is None
    finally:
        fake.close()


@pytest.mark.parametrize("failure", ["secret_echange", "pkce", "secret_refresh"])
def test_faux_serveur_refuse_identifiants_incorrects(failure):
    fake = FakeBigQuery()
    try:
        endpoints = oauth.discover(point(host=fake.url))
        verifier, challenge = oauth.pkce()
        fake.state.challenges["code"] = challenge
        if failure == "secret_refresh":
            issued = fake.state.issue()
            with pytest.raises(oauth.RefreshRefused):
                oauth.refresh(endpoints, Credential("oauth", issued["access_token"],
                              issued["refresh_token"], client_id="client", client_secret="faux"))
        else:
            with pytest.raises(RepoError) as error:
                oauth.exchange(endpoints, "client", "code", "faux" if failure == "pkce" else verifier,
                               "retour", "faux" if failure == "secret_echange" else fake.state.client_secret)
            assert error.value.code == "oauth_failed"
    finally:
        fake.close()


def test_revocation_injoignable_supprime_localement(client, env, monkeypatch):  # noqa: F811
    fake = FakeBigQuery()
    try:
        setup_bigquery(fake)
        root = "/api/workspaces/nordis/connections/bq-fr"
        complete(client.post(root + "/authorize", json={"client_secret": fake.state.client_secret}))
        monkeypatch.setattr(oauth, "revoke", lambda *a, **kw: (_ for _ in ()).throw(RepoError("offline", "hors ligne")))
        assert client.delete(root + "/token").json()["remote_revoked"] is False
        assert Vault().get("nordis", "bq-fr") is None
    finally:
        fake.close()


def test_toutes_reponses_masquent_les_secrets(client, env):  # noqa: F811
    fake = FakeBigQuery()
    try:
        raw = setup_bigquery(fake)
        base = "/api/workspaces/nordis/connections"
        root = base + "/bq-fr"
        complete(client.post(root + "/authorize", json={"client_secret": fake.state.client_secret}))
        credential = Vault().get("nordis", "bq-fr")
        client.get(base)
        client.get(base + "/platforms")
        client.get(root + "/status")
        client.post(root + "/test")
        client.post(root + "/authorize/cancel")
        client.put(root + "/token", json={"token": "personnel"})
        client.put(root + "/key-pair", json={"user": "u", "private_key_file": "f"})
        client.delete(root + "/token")
        client.post(base, json={"access_point": raw, "justification": "test"})
        draft = "/api/workspaces/nordis/access-point-draft"
        raw["id"] = "bq-brouillon"
        body = {"access_point": raw, "client_secret": fake.state.client_secret}
        complete(client.post(draft + "/authorize", json=body))
        draft_credential = Vault().get("nordis", "bq-brouillon")
        client.post(draft + "/status", json=body)
        client.post(draft + "/test", json=body)
        client.post(draft + "/authorize/cancel", json=body)
        client.put(draft + "/key-pair", json={"access_point": raw, "user": "u", "private_key_file": "f"})
        client.get(draft + "/credentials")
        client.delete(draft + "/credentials/bq-brouillon")
        assert all(value not in " ".join(client.bodies) for value in
                   (fake.state.client_secret, credential.access_token, credential.refresh_token,
                    draft_credential.access_token, draft_credential.refresh_token))
    finally:
        fake.close()


def test_hote_non_google_ne_contacte_rien(env, monkeypatch):  # noqa: F811
    from skifer_atlas import connections
    from skifer_atlas.connectors import bigquery

    p = point(host="https://malveillant.example")
    vault = Vault()
    credential = Credential("oauth", "acces", "refresh", expires_at=1, client_id="client",
                            host=p.base_url, client_secret="secret")
    vault.put("nordis", p.id, credential)
    monkeypatch.setattr(oauth, "request", lambda *a, **kw: pytest.fail("appel OAuth"))
    monkeypatch.setattr(bigquery, "request", lambda *a, **kw: pytest.fail("appel BigQuery"))
    monkeypatch.setattr(oauth.FLOWS, "start", lambda *a, **kw: pytest.fail("port ouvert"))
    monkeypatch.setattr(connections, "registry", lambda ws: {p.id: p})
    for operation in (lambda: connections._authorize("nordis", p, vault, 1, client_secret="secret"),
                      lambda: connections._refresh("nordis", p, credential, vault),
                      lambda: connections._connector("nordis", p, credential)):
        with pytest.raises(RepoError) as error:
            operation()
        assert error.value.code == "invalid_access_point"
    assert connections.revoke("nordis", p.id, vault)["remote_revoked"] is False
    assert vault.get("nordis", p.id) is None


def test_expiration_reelle_efface_secret(env):  # noqa: F811
    fake = FakeBigQuery()
    flows = oauth.Flows()
    try:
        p = point(host=fake.url, oauth_redirect_port=free_port())
        flows.start(("nordis", p.id), p, lambda credential: pytest.fail("jeton rangé"),
                    listen_seconds=0.01, client_secret=fake.state.client_secret)
        flow = flows.last(("nordis", p.id))
        deadline = time.monotonic() + 5
        while flow.status == "pending" and time.monotonic() < deadline:
            time.sleep(0.01)
        assert flow.status == "expired" and flow.client_secret is None
    finally:
        flows.stop_all()
        fake.close()
