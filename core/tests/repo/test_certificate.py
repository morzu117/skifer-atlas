"""Registre publié par les méthodes du store Skifer, dans un vrai fichier DuckDB."""

import json
import shutil
import sys
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import duckdb
import pytest
import sqlglot
import yaml
from fastapi.testclient import TestClient
from skifer.core.ir import parse_to_ir
from skifer.core.schema_loader import load_schema
from skifer.observability import (
    CheckStatus,
    ContractScope,
    DeltaCertificationStore,
    RunEvent,
    StoredCheckResult,
)
from skifer.observability.certification import publication_definition
from workspace_helpers import atlas_env, commit_all, git  # noqa: F401

from skifer_atlas.api.app import create_app
from skifer_atlas.certificate import certificate_check
from skifer_atlas.cli import main
from skifer_atlas.connectors.certification import duckdb_query
from skifer_atlas.export import write_export
from skifer_atlas.vault import Credential, Vault
from skifer_atlas.workspaces import Workspace, add_workspace, repo_dir

TESTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TESTS / "connections"))
from fake_databricks import FakeDatabricks

TABLE = "reports.revenu_net"
KPI = "revenu-net"
REGISTRY = "_skifer_certification"


class PublisherBackend:
    def __init__(self, db, target):
        self.db = db
        self.target = target

    def append(self, schema, local, delta, key, row):
        if self.target == "duckdb":
            self.db.execute(f"CREATE TABLE {schema}.{local} (id VARCHAR PRIMARY KEY, payload JSON NOT NULL)")
            self.db.execute(f"INSERT INTO {schema}.{local} VALUES (?, ?)", [json.dumps(key), json.dumps(row)])
        else:
            columns = ", ".join(f"{key} VARCHAR" for key in row)
            self.db.execute(f"CREATE TABLE {schema}.{delta} ({columns})")
            placeholders = ",".join("?" for _ in row)
            self.db.execute(f"INSERT INTO {schema}.{delta} VALUES ({placeholders})", list(row.values()))

    def append_certification_run(self, schema, row):
        self.append(schema, "runs", "materialization_runs", row["event_id"], row)

    def append_certification_check(self, schema, row):
        self.append(schema, "checks", "check_results", row["event_id"], row)

    def append_certification_contract(self, schema, row):
        keys = [row[k] for k in ("contract_id", "contract_version", "definition_hash")]
        self.append(schema, "contracts", "contract_definitions", keys, row)


def publish(root, tmp, target="duckdb", construction=None):
    out = tmp / "export"
    context = write_export(root, KPI, target, out, "main", None, None, construction)
    expected = construction or "pipeline"
    assert yaml.safe_load((out / "export.yaml").read_text())["build"]["path"] == expected
    contract = publication_definition(parse_to_ir(load_schema(out / "bridge.yaml")),
                                      SimpleNamespace(engine_version=lambda: duckdb.__version__), dialect=target)
    dbfile = tmp / "published.duckdb"
    with duckdb.connect(dbfile) as db:
        if target == "databricks":
            db.execute("CREATE MACRO raise_error(message) AS error(message)")
        db.execute("CREATE TABLE ventes(entite VARCHAR, jour DATE, montant INTEGER)")
        db.execute("INSERT INTO ventes VALUES ('A','2026-01-03',2), ('B','2026-01-05',7)")
        db.execute("CREATE SCHEMA reports")
        select = sqlglot.parse_one(context.reference.sql, read=target).sql(dialect="duckdb")
        db.execute(f"CREATE TABLE {TABLE} AS {select}")
        counts = db.execute(f"SELECT entite, mois, count(*) FROM {TABLE} GROUP BY ALL").fetchall()
        db.execute(f"CREATE SCHEMA {REGISTRY}")
        store = DeltaCertificationStore(PublisherBackend(db, target))
        store.register_contract(contract)
        store.append_run_event(RunEvent("event", "run", TABLE, "PROMOTED", contract.contract_id,
                                        contract.contract_version, contract.definition_hash,
                                        datetime.now(UTC), TABLE))
        matrix = [{"entity": e, "period": p.isoformat(), "rows": n} for e, p, n in counts]
        store.append_check_results([StoredCheckResult("check", "run", "RowsPerEntityPeriodCheck",
                                   ContractScope.DATASET, "warning", CheckStatus.PASS, json.dumps(matrix), None, "")])
    return dbfile


def init_repo(root):
    shutil.copytree(TESTS / "fixtures/export", root, dirs_exist_ok=True, ignore=shutil.ignore_patterns("contrat-*"))
    git(root, "init", "-q")
    commit_all(root, "Définition test")


@pytest.fixture(params=[None, "view"], ids=["pipeline", "view"])
def publication(request, tmp_path, monkeypatch, atlas_env):  # noqa: F811
    root = tmp_path / "workspace"
    init_repo(root)
    monkeypatch.chdir(root)
    return publish(root, tmp_path, construction=request.param)


def command(dbfile, *options):
    return main(["certificate", "check", KPI, "--table", TABLE, "--duckdb", str(dbfile), *options])


def test_certificate_and_reference(publication, capsys):
    assert command(publication, "--schema", "main", "--json") == 0
    data = json.loads(capsys.readouterr().out)
    assert [data[k]["status"] for k in ("certificate", "definition", "reading")] == ["certifié", "couverte", "complète"]
    assert data["totals"] == [{"entity": e, "certified": 1, "observed": 1} for e in ("A", "B")]
    assert command(publication, "--schema", "reports") == 3
    text = capsys.readouterr().out
    assert "expiré" in text and "schema=reports" in text
    assert command(publication, "--entities", "entite-a", "--json") == 3
    data = json.loads(capsys.readouterr().out)
    assert data["reexport"]["entities"] == "entite-a"
    assert data["reading"]["status"] == "partielle"


def test_definition_and_partial(publication, capsys):
    prior = git(Path.cwd(), "rev-parse", "HEAD").strip()
    path = Path("kpis/revenu-net.yaml")
    path.write_text(path.read_text().replace("version: 1, owner", "version: 2, owner"))
    commit_all(Path.cwd(), "KPI v2")
    with duckdb.connect(publication) as db:
        db.execute("DELETE FROM ventes WHERE entite='B'")
    assert command(publication, "--json") == 3
    result = json.loads(capsys.readouterr().out)
    assert result["certificate"]["status"] == "certifié"
    assert result["definition"]["status"] == "différente"
    assert prior in result["definition"]["reason"] and "v1" in result["definition"]["reason"]
    assert result["reading"]["status"] == "partielle"
    assert result["totals"][1] == {"entity": "B", "certified": 1, "observed": None}


@pytest.mark.parametrize("stage", [".runs", ".contracts", ".checks", "GROUP BY"])
def test_denial_never_discloses_counts(publication, monkeypatch, stage, capsys):
    def restricted(db, sql):
        if stage in sql:
            raise PermissionError("privé")
        return duckdb_query(db, sql)

    monkeypatch.setattr("skifer_atlas.connectors.certification.duckdb_query", restricted)
    assert command(publication, "--json") == 4
    raw = capsys.readouterr().out
    result = json.loads(raw)
    assert result["reading"]["status"] == "indisponible"
    assert "droits" in result["reading"]["reason"] and "privé" not in raw and "totals" not in result
    assert command(publication) == 4
    text = capsys.readouterr().out
    assert "droits" in text and "Observé" not in text


def test_duckdb_open_denied(publication, monkeypatch, capsys):
    def denied(path, *, read_only):
        assert read_only is True
        raise duckdb.IOException("Permission denied")

    monkeypatch.setattr(duckdb, "connect", denied)
    assert command(publication, "--json") == 4
    result = json.loads(capsys.readouterr().out)
    assert "droits" in result["reading"]["reason"] and "totals" not in result


def test_unreadable_matrix_and_absent_promotion(publication):
    with duckdb.connect(publication) as db:
        db.execute(f"DELETE FROM {REGISTRY}.checks")
    with duckdb.connect(publication, read_only=True) as db:
        query = partial(duckdb_query, db)
        result = certificate_check(Path.cwd(), KPI, TABLE, "duckdb", query)
        assert result["reading"]["status"] == "indisponible" and "totals" not in result
        absent = certificate_check(Path.cwd(), KPI, "reports.absent", "duckdb", query)
        assert absent["certificate"]["status"] == "absent" and "totals" not in absent


@pytest.mark.parametrize("options", [[], ["--point", "db", "--duckdb", "local"]])
def test_one_connection_required(options, capsys):
    assert main(["certificate", "check", KPI, "--table", TABLE, *options]) == 1
    assert "--point et --duckdb" in capsys.readouterr().err


def test_databricks_api(tmp_path, atlas_env, monkeypatch):  # noqa: F811
    monkeypatch.setenv("ATLAS_VAULT", "memory")
    fake = FakeDatabricks()
    try:
        ws = "exemple-export"
        add_workspace(Workspace(id=ws, name=ws))
        root = repo_dir(ws)
        init_repo(root)
        path = root / "kpis/revenu-net.yaml"
        path.write_text(path.read_text().replace("platform: duckdb", "platform: databricks"))
        shutil.copy(TESTS.parents[1] / "examples/espace-nordis/governance.yaml", root)
        point = {"id": "test", "platform": "databricks", "host": fake.url, "warehouse_id": "abc", "owner": "exemple"}
        (root / "access_points.yaml").write_text(yaml.safe_dump({"schema_version": 1, "access_points": [point]}))
        commit_all(root, "Publication Databricks")
        dbfile = publish(root, tmp_path, "databricks")
        Vault().put(ws, "test", Credential("pat", fake.state.issue()["access_token"], host=fake.url))

        def execute(handler, body, token):
            sql = sqlglot.parse_one(body["statement"], read="databricks").sql(dialect="duckdb")
            with duckdb.connect(dbfile, read_only=True) as db:
                cursor = db.execute(sql)
                columns = [{"name": c[0], "type_name": "STRING"} for c in cursor.description]
                rows = cursor.fetchall()
            return 200, {"statement_id": "1", "status": {"state": "SUCCEEDED"},
                         "manifest": {"schema": {"columns": columns}, "total_row_count": len(rows)},
                         "result": {"data_array": rows}}, None, None

        monkeypatch.setattr(fake.server.RequestHandlerClass, "_execute", execute)
        client = TestClient(create_app(token="session"), headers={"Authorization": "Bearer session"})
        url = f"/api/workspaces/{ws}/certificates/{KPI}/check"
        body = {"table": TABLE, "point": "test"}
        response = client.post(url, json=body)
        assert response.status_code == 200, response.text
        assert response.json()["reading"]["status"] == "complète"
        assert response.json()["certificate"]["status"] == "certifié"
        assert response.json()["definition"]["status"] == "couverte"
        assert client.post(url, json={**body, "duckdb": str(dbfile)}).status_code == 422
        monkeypatch.setattr("skifer_atlas.api.routes.comparisons.get_comparison", lambda ws, number: {"kpi_id": KPI})
        compared = client.get(f"/api/workspaces/{ws}/comparisons/1", params=body)
        assert compared.json()["certificate_check"] == response.json()

        def statement_error(state, message):
            def execute(handler, body, token):
                return 200, {"statement_id": "1", "status": {"state": "FAILED", "error": {
                    "sql_state": state, "message": message}}}, None, None
            return execute

        monkeypatch.setattr(fake.server.RequestHandlerClass, "_execute", statement_error("42P01", "registre absent"))
        absent = client.post(url, json=body).json()
        assert absent["certificate"]["status"] == "absent"
        monkeypatch.setattr(fake.server.RequestHandlerClass, "_execute", statement_error("42501", "privé"))
        denied = client.post(url, json=body).json()
        assert "droits" in denied["reading"]["reason"] and "totals" not in denied
        fake.state.echo_token = True
        denied = client.post(url, json=body).json()
        assert "droits" in denied["reading"]["reason"] and "totals" not in denied
    finally:
        fake.close()
