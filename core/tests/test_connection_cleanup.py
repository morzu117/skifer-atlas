"""Les erreurs d'initialisation ne doivent pas retenir de connexion ouverte."""

import duckdb
import pytest

from skifer_atlas.compare import store
from skifer_atlas.connectors import rest_budget
from skifer_atlas.index import build


def assert_closed(connection):
    with pytest.raises(duckdb.ConnectionException):
        connection.execute("SELECT 1")


def test_store_closes_connection_when_schema_initialization_fails(tmp_path, monkeypatch):
    connection = duckdb.connect()
    monkeypatch.setattr(store, "open_db", lambda db: connection)
    monkeypatch.setattr(store, "DDL", "invalid SQL")
    with pytest.raises(duckdb.Error):
        store.connect(tmp_path / "atlas.duckdb")
    assert_closed(connection)


def test_rest_closes_connection_when_schema_initialization_fails(tmp_path, monkeypatch):
    connection = duckdb.connect()
    monkeypatch.setattr(rest_budget, "index_path", lambda workspace_id: tmp_path / "atlas.duckdb")
    monkeypatch.setattr(rest_budget, "open_db", lambda db: connection)
    monkeypatch.setattr(rest_budget, "_DDL", "invalid SQL")
    with pytest.raises(duckdb.Error):
        rest_budget._connect("workspace")
    assert_closed(connection)


@pytest.mark.parametrize("failure_on_second_reader", [False, True])
def test_index_closes_reader_if_state_check_fails(tmp_path, monkeypatch, failure_on_second_reader):
    connections = []

    def reader(db):
        connection = duckdb.connect()
        connections.append(connection)
        return connection

    def state(connection):
        if failure_on_second_reader and len(connections) == 1:
            return
        raise RuntimeError("state check failed")

    monkeypatch.setattr(build, "head", lambda repo: "commit")
    monkeypatch.setattr(build, "_reader", reader)
    monkeypatch.setattr(build, "index_state", state)
    with pytest.raises(RuntimeError, match="state check failed"):
        build.ensure_index(tmp_path, tmp_path / "atlas.duckdb")
    assert len(connections) == 1 + failure_on_second_reader
    for connection in connections:
        assert_closed(connection)
