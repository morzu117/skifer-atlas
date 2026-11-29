"""Comparaison interplateforme : SQL BigQuery exécuté par le faux service."""

import sys
from pathlib import Path

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).parents[1] / "connections"))
sys.path.insert(0, str(Path(__file__).parents[1] / "repo"))

from fake_bigquery import FakeBigQuery
from test_comparisons_api import AUTH, BODY, COMPARISONS, DATA, finished
from test_snowflake_compare import de_on_snowflake
from workspace_helpers import atlas_env, commit_all, remote

from skifer_atlas import connections
from skifer_atlas.compare import service
from skifer_atlas.compare.orchestrate import LocalRunner
from skifer_atlas.run.duckdb_local import open_database
from skifer_atlas.vault import Credential, Vault, keyring_vault
from skifer_atlas.workspaces import repo_dir

__all__ = ["atlas_env", "remote"]


@pytest.fixture
def client(atlas_env, monkeypatch):
    from fastapi.testclient import TestClient

    from skifer_atlas.api.app import create_app

    monkeypatch.setenv("ATLAS_VAULT", "memory")
    keyring_vault._memory._items.clear()
    yield TestClient(create_app(token="secret"), headers=AUTH)
    keyring_vault._memory._items.clear()


def test_comparaison_bigquery(client, remote, monkeypatch):
    fake = FakeBigQuery()
    try:
        monkeypatch.setenv("ATLAS_ACCOUNT", "julien.h")
        assert client.post("/api/workspaces/join", json={"remote_url": str(remote[0])}).status_code == 201
        repo = repo_dir("groupe-nordis")
        tables = de_on_snowflake(repo)
        path = repo / "variants" / "revenu-net" / "nordis-de.yaml"
        variant = yaml.safe_load(path.read_text())
        for override in variant["overrides"]:
            if override.get("replace", {}).get("platform") == "snowflake":
                override["replace"]["platform"] = "bigquery"
        path.write_text(yaml.safe_dump(variant, allow_unicode=True, sort_keys=False))
        governance_path = repo / "governance.yaml"
        governance = yaml.safe_load(governance_path.read_text())
        governance["allowed_platforms"].append("bigquery")
        governance_path.write_text(yaml.safe_dump(governance, allow_unicode=True, sort_keys=False))
        points = [{"id": "dbx-fr", "platform": "databricks", "host": "https://adb-1.2.azuredatabricks.net",
                   "warehouse_id": "abc", "entity": "nordis-fr", "owner": "claire.m"},
                  {"id": "bq-de", "platform": "bigquery", "host": fake.url, "project": "projet-test",
                   "entity": "nordis-de", "owner": "anna.k", "oauth_client_id": "client"}]
        (repo / "access_points.yaml").write_text(yaml.safe_dump({"schema_version": 1, "access_points": points}))
        commit_all(repo, "DE sur BigQuery")
        Vault().put("groupe-nordis", "dbx-fr", Credential("pat", "dapi-fr", host=points[0]["host"]))
        Vault().put("groupe-nordis", "bq-de", Credential("oauth", fake.state.token, host=fake.url,
                                                            client_id="client", client_secret="secret"))
        fake.state.database = open_database(tables, DATA / "nordis-de")
        runner, local_for, original = LocalRunner(DATA), {}, service.prepare_in

        def spy(root, request, workspace_id, local):
            found = original(root, request, workspace_id, local)
            for remote_plan, local_plan in zip(found.plans, original(root, request, None, True).plans, strict=True):
                for side in ("canonical", "variant"):
                    local_for[getattr(remote_plan, side).compiled.sql] = (local_plan, getattr(local_plan, side).compiled)
            return found

        on_platform = connections.run_aggregate

        def routed(ws, ap, sql, cancel=None, **kwargs):
            if ap == "dbx-fr":
                return runner(*local_for[sql], cancel)
            return on_platform(ws, ap, sql, cancel=cancel, **kwargs)

        monkeypatch.setattr(service, "prepare_in", spy)
        monkeypatch.setattr(connections, "run_aggregate", routed)
        created = client.post(COMPARISONS, json=BODY)
        assert created.status_code == 202, created.text
        found = finished(client, created.json()["id"])
        assert found["status"] == "done", found
        assert [(r["entity"], r["platform"], round(r["validation_pct"])) for r in found["results"]] == [
            ("nordis-de", "bigquery", 94), ("nordis-fr", "databricks", 100)]
        assert len(fake.state.seen_sql) == 2
        assert all(r["platform"] == "bigquery" for r in found["runs"] if r["variant_id"].endswith("nordis-de"))
    finally:
        fake.close()
