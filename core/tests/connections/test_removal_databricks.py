"""Révocation du retrait contre le faux Databricks (écoute locale nécessaire)."""

import pytest
import yaml
from test_connections import env, fake, point

from skifer_atlas.api.app import create_app
from skifer_atlas.repo.layout import WorkspaceMeta
from skifer_atlas.repo.sync import create_workspace
from skifer_atlas.vault import Credential, Vault
from skifer_atlas.workspaces import repo_dir

__all__ = ["env", "fake"]


@pytest.fixture(autouse=True)
def memory_vault(monkeypatch):
    monkeypatch.setenv("ATLAS_VAULT", "memory")


@pytest.mark.parametrize("fail", [False, True])
def test_removal_revokes_or_reports_failure(env, fake, monkeypatch, fail):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("GIT_CONFIG_COUNT", "3")
    for i, (key, value) in enumerate((("user.name", "Test"), ("user.email", "test@example.test"),
                                      ("init.defaultBranch", "main"))):
        monkeypatch.setenv(f"GIT_CONFIG_KEY_{i}", key)
        monkeypatch.setenv(f"GIT_CONFIG_VALUE_{i}", value)
    create_workspace(WorkspaceMeta(id="nordis", name="Nordis"))
    access = point(fake)
    (repo_dir("nordis") / "access_points.yaml").write_text(
        yaml.safe_dump({"schema_version": 1, "access_points": [access]}), encoding="utf-8")
    issued = fake.state.issue()
    Vault().put("nordis", "dbx-fr", Credential("oauth", issued["access_token"],
                                                 issued["refresh_token"], host=fake.url))
    if fail:
        fake.close()
    client = TestClient(create_app(token="session"), headers={"Authorization": "Bearer session"})
    try:
        preview = client.get("/api/workspaces/nordis/removal")
        response = client.request("DELETE", "/api/workspaces/nordis", json={"confirm_name": "Nordis"})
        assert response.status_code == 200
        result = response.json()
        assert result["revocation_failed"] == (["dbx-fr"] if fail else [])
        assert result["revoked"] == ([] if fail else ["dbx-fr"])
        assert Vault().get("nordis", "dbx-fr") is None
        assert issued["access_token"] not in preview.text + response.text
        assert issued["refresh_token"] not in preview.text + response.text
        if not fail:
            assert issued["refresh_token"] in fake.state.revoked
    finally:
        if fail:
            fake.close = lambda: None
