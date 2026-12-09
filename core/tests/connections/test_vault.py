"""Coffre découpé, sans trousseau système ni réseau."""

import pytest

from skifer_atlas import connections
from skifer_atlas.connectors import oauth
from skifer_atlas.connectors.access_points import AccessPoint
from skifer_atlas.connectors.http import Response
from skifer_atlas.repo.git import RepoError
from skifer_atlas.vault.keyring_vault import SERVICE, MemoryKeyring, Vault, _account
from skifer_atlas.vault.model import Credential


class LimiteWindows(MemoryKeyring):
    def set_password(self, service, username, password):
        if len(password.encode("utf-16-le")) > 2560:
            raise RuntimeError("secret du backend")
        super().set_password(service, username, password)


def credential(taille):
    base = Credential("oauth", "")
    return Credential("oauth", "x" * (taille - len(base.to_json())))


@pytest.mark.parametrize("taille", [276, 1274, 1596, 3000, 10000])
def test_aller_retour(taille):
    backend = LimiteWindows()
    vault = Vault(backend)
    valeur = credential(taille)
    assert len(valeur.to_json()) == taille
    vault.put("nordis", "dbx-fr", valeur)
    assert vault.get("nordis", "dbx-fr") == valeur
    assert all(len(v.encode("utf-16-le")) <= 2560 for v in backend._items.values())


def test_remplacements_et_suppression():
    backend = MemoryKeyring()
    vault = Vault(backend)
    vault.put("nordis", "dbx-fr", credential(3000))
    vault.put("nordis", "dbx-fr", credential(276))
    assert list(backend._items) == [(SERVICE, "nordis/dbx-fr")]
    vault.put("nordis", "dbx-fr", credential(10000))
    assert vault.get("nordis", "dbx-fr") == credential(10000)
    assert vault.delete("nordis", "dbx-fr")
    assert not backend._items
    assert not vault.delete("nordis", "dbx-fr")


def test_morceau_manquant_ou_incoherent():
    backend = MemoryKeyring()
    vault = Vault(backend)
    vault.put("nordis", "dbx-fr", credential(3000))
    backend._items.pop((SERVICE, "nordis/dbx-fr:1"))
    assert vault.get("nordis", "dbx-fr") is None
    backend._items[(SERVICE, "nordis/dbx-fr:1")] = "faux"
    assert vault.get("nordis", "dbx-fr") is None


def test_ancienne_entree_et_identifiants_des_morceaux():
    backend = MemoryKeyring()
    vault = Vault(backend)
    backend.set_password(SERVICE, "nordis/dbx-fr", credential(1596).to_json())
    assert vault.get("nordis", "dbx-fr") == credential(1596)
    vault.put("nordis", "dbx-fr", credential(3000))
    for _, compte in backend._items:
        if ":" in compte:
            with pytest.raises(RepoError):
                _account(*compte.split("/"))
    assert vault.delete("nordis", "dbx-fr")
    backend.set_password(SERVICE, "nordis/dbx-fr", credential(1596).to_json())
    assert vault.delete("nordis", "dbx-fr")


def test_interruption_ne_melange_pas_et_permet_le_nettoyage():
    class Interruption(MemoryKeyring):
        fail = False

        def set_password(self, service, username, password):
            if self.fail and username.endswith(":1"):
                raise RuntimeError("secret")
            super().set_password(service, username, password)

    backend = Interruption()
    vault = Vault(backend)
    vault.put("nordis", "dbx-fr", credential(3000))
    backend.fail = True
    with pytest.raises(RepoError):
        vault.put("nordis", "dbx-fr", credential(10000))
    assert vault.get("nordis", "dbx-fr") is None
    backend.fail = False
    vault.put("nordis", "dbx-fr", credential(276))
    assert list(backend._items) == [(SERVICE, "nordis/dbx-fr")]


@pytest.mark.parametrize("operation", ["get_password", "set_password", "delete_password"])
def test_erreur_backend_masquee(operation):
    class Defaillant(MemoryKeyring):
        pass

    backend = Defaillant()
    backend.set_password(SERVICE, "nordis/dbx-fr", credential(276).to_json())

    def erreur(*args):
        raise RuntimeError("secret du backend")

    setattr(backend, operation, erreur)
    vault = Vault(backend)
    action = {"get_password": lambda: vault.get("nordis", "dbx-fr"),
              "set_password": lambda: vault.put("nordis", "dbx-fr", credential(276)),
              "delete_password": lambda: vault.delete("nordis", "dbx-fr")}[operation]
    with pytest.raises(RepoError) as exc:
        action()
    assert exc.value.code == "vault_unavailable"
    assert "secret" not in str(exc.value)
    if operation == "set_password":
        assert "taille" in exc.value.message


@pytest.mark.parametrize("echec", [False, True])
def test_oauth_complet_sans_socket(monkeypatch, echec):
    class Backend(LimiteWindows):
        def set_password(self, service, username, password):
            if echec:
                raise RuntimeError("secret du backend")
            super().set_password(service, username, password)

    backend = Backend()
    vault = Vault(backend)
    point = AccessPoint.model_validate({"id": "dbx-fr", "platform": "databricks",
                                        "host": "https://adb.example.com",
                                        "warehouse_id": "abc", "owner": "claire.m"})
    flows = []

    def start(key, point, store, listen_seconds, client_secret=None):
        flow = oauth.Flow(key, "etat", "verificateur", "http://localhost:8020", "client",
                          oauth.Endpoints("https://example.test/auth", "https://example.test/token"),
                          store)
        flows.append(flow)
        return "https://example.test/auth"

    monkeypatch.setattr(oauth.FLOWS, "start", start)
    monkeypatch.setattr(oauth, "request", lambda *args, **kwargs: Response(
        200, {"access_token": "x" * 962, "refresh_token": "r" * 500}))
    connections._authorize("nordis", point, vault, 60)
    flow = flows[0]
    monkeypatch.setattr(oauth.FLOWS, "last", lambda key: flow)
    callback = object.__new__(oauth._handler(flow))
    callback.path = "/?state=etat&code=code"
    reponses = []
    callback._reply = lambda status, message: reponses.append((status, message))
    callback.do_GET()
    if echec:
        assert flow.status == "failed" and "Trousseau" in flow.error
        assert connections._flow("nordis", point) == {
            "status": "failed", "error": flow.error, "error_code": "vault_unavailable"}
        assert "secret" not in flow.error
        assert reponses[0][0] == 502
    else:
        assert flow.status == "connected" and reponses[0][0] == 200
        assert vault.get("nordis", "dbx-fr").access_token == "x" * 962


def test_jeton_github_long():
    backend = MemoryKeyring()
    vault = Vault(backend)
    token = Credential("github", "x" * 3000)
    vault.put("nordis", "@github", token)
    assert vault.get("nordis", "@github") == token
    assert backend.usernames(SERVICE) == ["nordis/@github"]
    assert vault.list_my_connections("nordis", ["dbx-fr"]) == {}
    assert vault.delete("nordis", "@github")
    assert not backend._items
