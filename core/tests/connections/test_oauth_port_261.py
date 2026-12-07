"""Libération du port de retour entre deux connexions OAuth."""

import threading
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen

import pytest
from fake_databricks import free_port

from skifer_atlas.connectors import oauth
from skifer_atlas.connectors.access_points import AccessPoint
from skifer_atlas.vault.model import Credential


@pytest.fixture
def setup_flows(monkeypatch):
    monkeypatch.setattr(oauth, "discover", lambda point: oauth.Endpoints("http://example.test/auth", "http://example.test/token"))
    monkeypatch.setattr(oauth, "exchange", lambda *args: Credential(kind="oauth", access_token="test"))
    flows = oauth.Flows()
    point = AccessPoint.model_validate({"id": "dbx", "platform": "databricks", "host": "https://example.test", "warehouse_id": "abc", "owner": "test", "oauth_redirect_port": free_port()})
    yield flows, point
    flows.stop_all()


def test_success_then_another_connection_without_waiting(setup_flows, monkeypatch):
    flows, point = setup_flows
    closing = threading.Event()
    release = threading.Event()
    original_close = oauth._close

    def delayed_close(server):
        closing.set()
        assert release.wait(5)
        original_close(server)

    monkeypatch.setattr(oauth, "_close", delayed_close)
    url = flows.start(("ws", "first"), point, lambda credential: None)
    state = parse_qs(urlparse(url).query)["state"][0]
    flow = flows.last(("ws", "first"))
    callback = threading.Thread(target=lambda: urlopen(f"http://127.0.0.1:{point.redirect_port}/?code=x&state={state}", timeout=10).read())
    callback.start()
    try:
        assert closing.wait(5)
        assert flow.status == "pending"  # statut final seulement après fermeture effective
        release.set()
        callback.join(10)
        assert not callback.is_alive()
        assert flow.status == "connected"
        flows.start(("ws", "second"), point, lambda credential: None)
        assert flows.last(("ws", "second")).status == "pending"
    finally:
        release.set()
        callback.join(10)


def test_other_pending_flow_is_replaced(setup_flows):
    flows, point = setup_flows
    flows.start(("ws", "first"), point, lambda credential: None)
    previous = flows.last(("ws", "first"))
    flows.start(("ws", "second"), point, lambda credential: None)
    assert (previous.status, previous.error) == ("failed", "Remplacé par une nouvelle connexion.")
    assert flows.last(("ws", "second")).status == "pending"


def test_new_connection_waits_for_a_flow_being_closed(setup_flows, monkeypatch):
    flows, point = setup_flows
    closing, release = threading.Event(), threading.Event()
    original_close = oauth._close

    def delayed_close(server):
        closing.set()
        assert release.wait(5)
        original_close(server)

    monkeypatch.setattr(oauth, "_close", delayed_close)
    flows.start(("ws", "first"), point, lambda credential: None)
    first = flows.last(("ws", "first"))
    with ThreadPoolExecutor(max_workers=2) as pool:
        finishing = pool.submit(first.finish, "expired")
        try:
            assert closing.wait(5)
            starting = pool.submit(flows.start, ("ws", "second"), point, lambda credential: None)
            assert not starting.done()
            release.set()
            finishing.result(timeout=5)
            starting.result(timeout=5)
            assert first.status == "expired"
            assert flows.last(("ws", "second")).status == "pending"
        finally:
            release.set()


def test_relaunch_replaces_pending_flow(setup_flows):
    flows, point = setup_flows
    flows.start(("ws", "first"), point, lambda credential: None)
    previous = flows.last(("ws", "first"))
    flows.start(("ws", "first"), point, lambda credential: None)
    assert previous.status == "failed"
    assert flows.last(("ws", "first")).status == "pending"


@pytest.mark.parametrize("status", ["connected", "failed", "expired"])
def test_final_status_waits_for_port_close(monkeypatch, status):
    closing = threading.Event()
    release = threading.Event()
    closed = threading.Event()

    def close(server):
        closing.set()
        release.wait(5)
        closed.set()

    monkeypatch.setattr(oauth, "_close", close)
    flow = oauth.Flow(("ws", "first"), "state", "verifier", "http://localhost:8020",
                      "client", oauth.Endpoints("auth", "token"), lambda credential: None)
    flow.server = object()
    worker = threading.Thread(target=flow.finish, args=(status,))
    worker.start()
    try:
        assert closing.wait(2)
        assert flow.status == "pending"
    finally:
        release.set()
        worker.join(5)
        assert closed.wait(5)
    assert flow.status == status
