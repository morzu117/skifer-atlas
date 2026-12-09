"""Contrat Entra sans réseau et parcours contre un faux serveur local."""
import socket
import urllib.error
import urllib.request

import pytest
from fake_entra import FakeEntra
from test_connections import client, env, space  # noqa: F401

from skifer_atlas import connections
from skifer_atlas.connectors import access_points, oauth
from skifer_atlas.connectors.access_points import AccessPoint
from skifer_atlas.connectors.http import Response
from skifer_atlas.repo.git import RepoError
from skifer_atlas.vault import Vault

TENANT = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
CLIENT = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'


def point():
    return AccessPoint.model_validate({'id': 'fab-fr', 'platform': 'fabric', 'host': 'sql.datawarehouse.fabric.microsoft.com', 'database': 'db', 'schema': 'finance', 'tenant_id': TENANT, 'oauth_client_id': CLIENT, 'owner': 'claire.m'})


def test_echange_public_pkce(monkeypatch):
    forms = []

    def request(method, url, *, form):
        forms.append(form)
        return Response(200, {'access_token': 'access', 'refresh_token': 'refresh'})
    monkeypatch.setattr(oauth, 'request', request)
    credential = oauth.exchange(oauth.discover(point()), CLIENT, 'code', 'verifier', 'http://localhost:8020')
    oauth.refresh(oauth.discover(point()), credential)
    assert forms[0]['code_verifier'] == 'verifier'
    assert all('client_secret' not in form for form in forms)


@pytest.mark.parametrize('code', ['650052', '500113', '7000218', '65001', '700016'])
def test_diagnostics(code):
    found, message = oauth.entra_error('AADSTS' + code + ': refuse')
    assert found == 'aadsts' + code and 'mode opératoire' in message


def test_url_test_limitee(monkeypatch):
    monkeypatch.setenv('ATLAS_ENTRA_URL', 'https://evil.example')
    with pytest.raises(RepoError):
        oauth.discover(point())


def setup(fake, monkeypatch):
    import yaml

    from skifer_atlas.workspaces import repo_dir
    monkeypatch.setenv('ATLAS_ENTRA_URL', fake.url)
    space('nordis', [point().public()])
    path = repo_dir('nordis') / 'governance.yaml'
    governance = yaml.safe_load(path.read_text())
    governance['allowed_platforms'].append('fabric')
    path.write_text(yaml.safe_dump(governance))
    return '/api/workspaces/nordis/connections/fab-fr'


def test_parcours_faux_entra(client, env, monkeypatch):  # noqa: F811
    fake = FakeEntra()
    try:
        root = setup(fake, monkeypatch)
        response = client.post(root + '/authorize')
        with urllib.request.urlopen(response.json()['authorize_url'], timeout=10) as page:
            assert page.status == 200
        vault = Vault()
        credential = vault.get('nordis', 'fab-fr')
        assert credential and credential.client_secret is None
        credential.expires_at = 1
        vault.put('nordis', 'fab-fr', credential)
        renewed = connections._refresh('nordis', point(), credential, vault)
        assert renewed.refresh_token and len(fake.requests) == 2
        assert all('client_secret' not in form for form in fake.requests)
        assert client.delete(root + '/token').json()['remote_revoked'] is False
        assert vault.get('nordis', 'fab-fr') is None
        assert all(secret not in ' '.join(client.bodies) for secret in ('access-fake', 'refresh-fake'))
    finally:
        fake.close()


@pytest.mark.parametrize('code', ['650052', '500113', '7000218', '65001', '700016'])
def test_refus_faux_entra(client, env, monkeypatch, code):  # noqa: F811
    fake = FakeEntra()
    try:
        root = setup(fake, monkeypatch)
        fake.error = 'AADSTS' + code + ': refuse'
        response = client.post(root + '/authorize')
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(response.json()['authorize_url'], timeout=10)
        flow = client.get(root + '/status').json()['flow']
        assert flow['error_code'] == 'aadsts' + code and 'mode opératoire' in flow['error']
        assert Vault().get('nordis', 'fab-fr') is None
    finally:
        fake.close()


def test_port_occupe(client, env, monkeypatch):  # noqa: F811
    fake = FakeEntra()
    try:
        root = setup(fake, monkeypatch)
        with socket.socket() as occupied:
            # Port libre choisi par le système : 8020 peut rester en TIME_WAIT après les
            # parcours précédents, et un bind sans SO_REUSEADDR échouerait alors.
            occupied.bind(('127.0.0.1', 0))
            occupied.listen()
            monkeypatch.setattr(access_points, 'DEFAULT_REDIRECT_PORT', occupied.getsockname()[1])
            assert client.post(root + '/authorize').json()['detail']['code'] == 'oauth_port_busy'
    finally:
        fake.close()
