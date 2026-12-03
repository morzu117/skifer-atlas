"""Initialisation via la route et le faux GitHub, avec un vrai flux en mémoire."""

import importlib.util
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen

import pytest
from fastapi.testclient import TestClient
from workspace_helpers import atlas_env, commit_all, git

from skifer_atlas.api.app import create_app
from skifer_atlas.githost import device
from skifer_atlas.repo import sync

__all__ = ["atlas_env"]
_spec = importlib.util.spec_from_file_location(
    "fake_github_init", Path(__file__).parent.parent / "connections" / "fake_github.py")
fake = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fake)


@pytest.fixture
def github(atlas_env, tmp_path, monkeypatch):
    fake.PULLS.clear()
    server = ThreadingHTTPServer(("127.0.0.1", 0), fake.Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}"
    monkeypatch.setenv("ATLAS_GITHUB_URL", url)
    monkeypatch.setenv("ATLAS_GITHUB_API_URL", url)
    monkeypatch.setenv("ATLAS_GITHUB_CLIENT_ID", "Iv1.atlas-test")
    monkeypatch.setenv("ATLAS_TOKEN", "secret")
    monkeypatch.delenv("ATLAS_GITHUB_TOKEN", raising=False)
    monkeypatch.setenv("GIT_CONFIG_COUNT", "6")
    monkeypatch.setenv("GIT_CONFIG_KEY_5", f"url.{tmp_path}/.insteadOf")
    monkeypatch.setenv("GIT_CONFIG_VALUE_5", "https://github.com/acme/")
    client = TestClient(create_app(), headers={"Authorization": "Bearer secret"})
    start = client.post("/api/github/device", json={}).json()
    urlopen(start["verification_uri"] + "&action=connected").close()
    state = client.post(f"/api/github/device/{start['flow']}", json={}).json()
    assert state["status"] == "connected"
    yield client, start["flow"]
    device.release(start["flow"])
    server.shutdown()
    server.server_close()
    thread.join()


def make_repo(tmp_path, name):
    bare = tmp_path / f"{name}.git"
    git(tmp_path, "init", "--bare", "--quiet", "--initial-branch=main", str(bare))
    work = tmp_path / f"work-{name}"
    work.mkdir()
    git(work, "init", "--quiet", "--initial-branch=main")
    (work / "README").write_text("Bonjour\n")
    commit_all(work, "Initial")
    git(work, "push", "--quiet", str(bare), "main")
    return bare


def test_flow_pull_request_and_secret(github, tmp_path, monkeypatch, caplog):
    client, flow = github
    bare = make_repo(tmp_path, "depot")
    configs = []
    run = sync.run_git

    def inspect(args, cwd=None, **kwargs):
        output = run(args, cwd, **kwargs)
        if args[0] == "clone":
            configs.append((Path(args[-1]) / ".git/config").read_text())
        return output

    monkeypatch.setattr(sync, "run_git", inspect)
    payload = {"remote_url": "https://github.com/acme/depot.git", "id": "maison",
               "name": "Maison", "github_flow": flow}
    first = client.post("/api/workspaces/initialize", json=payload)
    assert first.status_code == 200
    assert first.json()["created"] is True
    second = client.post("/api/workspaces/initialize", json=payload)
    assert second.status_code == 200 and second.json()["created"] is False
    governance = git(bare, "show", "atlas/init:governance.yaml")
    assert "julien.h" in governance and "Julien Hubert" in governance
    assert fake.TOKEN not in str(first.json()) + str(second.json()) + str(configs) + caplog.text


def test_read_only_creates_no_branch(github, tmp_path, caplog):
    client, flow = github
    bare = make_repo(tmp_path, "lecture-depot")
    response = client.post("/api/workspaces/initialize", json={
        "remote_url": "https://github.com/acme/lecture-depot.git", "id": "maison",
        "name": "Maison", "github_flow": flow})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "remote_not_writable"
    assert "atlas/init" not in git(bare, "branch", "--list")
    assert fake.TOKEN not in response.text + caplog.text
