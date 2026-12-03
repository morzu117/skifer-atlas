"""Certificats système et traduction des erreurs, sans réseau."""

import io
import ssl
import urllib.error
from unittest.mock import patch

import pytest

from skifer_atlas import tls
from skifer_atlas.connectors import http
from skifer_atlas.githost import device
from skifer_atlas.githost.github import GitHubHost
from skifer_atlas.repo.git import RepoError


def test_injection_unique_avant_les_appels(monkeypatch):
    calls = []
    monkeypatch.setattr(tls, "_injected", False)
    monkeypatch.setattr(tls.truststore, "inject_into_ssl", lambda: calls.append("injection"))
    tls.inject()
    tls.inject()
    calls.append("appel")
    assert calls == ["injection", "appel"]


def test_magasin_indisponible(monkeypatch):
    monkeypatch.setattr(tls, "_injected", False)

    def failure():
        raise OSError("indisponible")
    monkeypatch.setattr(tls.truststore, "inject_into_ssl", failure)
    with pytest.raises(RuntimeError, match="magasin de certificats du système est indisponible"):
        tls.inject()


@pytest.mark.parametrize("error,code", [
    (urllib.error.URLError(ssl.SSLCertVerificationError("certificat")), "tls_verification_failed"),
    (ssl.SSLCertVerificationError("certificat"), "tls_verification_failed"),
    (urllib.error.URLError("connexion refusée"), "host_unreachable"),
])
@pytest.mark.parametrize("point", ["device", "github", "request", "get"])
def test_traduction(error, code, point):
    key = http.ApiKey("secret", "header", "Authorization")
    target = "https://example.test/"
    with (patch("urllib.request.urlopen", side_effect=error),
          patch.object(http._OPENER, "open", side_effect=error),
          pytest.raises(RepoError) as found):
        if point == "device":
            device._post("/test", {})
        elif point == "github":
            GitHubHost("a", "b", "secret")._request("GET", "/")
        elif point == "request":
            http.request("GET", target)
        else:
            http.get(target, key=key, origin=target)
    assert found.value.code == code
    assert "désactiver" not in str(found.value).lower()


def test_http_local_sans_tls():
    class Reply(io.BytesIO):
        status = 200
    with patch.object(http._OPENER, "open", return_value=Reply(b'{"ok": true}')) as opened:
        assert http.request("GET", "http://127.0.0.1:1234/").body == {"ok": True}
    assert opened.call_args.args[0].full_url.startswith("http://127.0.0.1:")


@pytest.mark.parametrize("entry", ["server", "cli"])
def test_point_entree_injecte_avant_imports_et_une_seule_fois(entry):
    import subprocess
    import sys

    script = f'''
import sys
import truststore
original = truststore.inject_into_ssl
calls = []
def inject():
    assert "skifer_atlas.connectors.http" not in sys.modules
    calls.append(1)
    original()
truststore.inject_into_ssl = inject
import skifer_atlas.{entry}
from skifer_atlas.tls import inject as again
again()
assert calls == [1]
'''
    result = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True,
                            timeout=30, check=False)
    assert result.returncode == 0, result.stderr


def test_selftest_sonde_https_explicite(monkeypatch):
    from skifer_atlas import selftest

    monkeypatch.setattr(selftest, "_modules", dict)
    monkeypatch.setattr(selftest, "_pipeline", dict)
    calls = []
    monkeypatch.setattr(device, "_open", lambda request, **kwargs: calls.append((request.full_url, kwargs)) or {})
    monkeypatch.delenv("ATLAS_SELFTEST_HTTPS", raising=False)
    found = selftest.run()
    assert found["checks"]["tls"] == "ok" and not calls
    monkeypatch.setenv("ATLAS_SELFTEST_HTTPS", "1")
    found = selftest.run()
    assert found["checks"]["tls_https"] == "ok"
    assert calls == [("https://api.github.com/", {"require_success": True})]
