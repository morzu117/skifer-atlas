"""Initialisation d'un dépôt existant par proposition, sans adhésion implicite."""

import pytest
from workspace_helpers import atlas_env, commit_all, git

from skifer_atlas.githost.local import LocalHost
from skifer_atlas.repo.git import RepoError
from skifer_atlas.repo.initialise import workspace_contents
from skifer_atlas.repo.layout import WorkspaceMeta
from skifer_atlas.repo.sync import initialize_workspace, join_workspace
from skifer_atlas.workspaces import get_workspace

__all__ = ["atlas_env"]
META = WorkspaceMeta(id="maison", name="Maison")


@pytest.fixture
def repository(atlas_env, tmp_path):
    bare = tmp_path / "remote.git"
    git(tmp_path, "init", "--bare", "--quiet", "--initial-branch=main", str(bare))
    work = tmp_path / "work"
    work.mkdir()
    git(work, "init", "--quiet", "--initial-branch=main")
    (work / "README").write_text("Bonjour\n")
    commit_all(work, "Initial")
    git(work, "push", "--quiet", str(bare), "main")
    return bare, work


def test_proposition_and_join(repository, monkeypatch):
    bare, _ = repository
    monkeypatch.setenv("ATLAS_ACCOUNT", "alice")
    before = git(bare, "rev-parse", "main")
    result = initialize_workspace(str(bare), META)
    assert result["created"] is True
    assert result["branch"] == "atlas/init"
    assert git(bare, "rev-parse", "main") == before
    for name, content in zip(("atlas.yaml", "governance.yaml"),
                             workspace_contents(META, "alice", "alice"), strict=True):
        assert git(bare, "show", f"atlas/init:{name}") == content
    assert get_workspace(META.id) is None
    assert initialize_workspace(str(bare), META) == {**result, "created": False}
    host = LocalHost(bare)
    pull = host.get_pull_request(result["pull_request"]["number"])
    host.merge(pull.number, pull.head, "Fusion", "Initialisation")
    joined = join_workspace(str(bare))
    assert joined.role == "referent"
    assert joined.account == "alice"


@pytest.mark.parametrize("name", ["atlas.yaml", "governance.yaml"])
def test_existing_file_refused(repository, name):
    bare, work = repository
    (work / name).write_text("invalide")
    commit_all(work, "Fichier existant")
    git(work, "push", "--quiet", str(bare), "main")
    with pytest.raises(RepoError, match="existe déjà") as error:
        initialize_workspace(str(bare), META)
    assert error.value.code == "workspace_already_initialized"
    assert "atlas/init" not in git(bare, "branch", "--list")


def test_empty_remote(atlas_env, tmp_path):
    bare = tmp_path / "empty.git"
    git(tmp_path, "init", "--bare", "--quiet", "--initial-branch=main", str(bare))
    with pytest.raises(RepoError) as error:
        initialize_workspace(str(bare), META)
    assert error.value.code == "remote_empty"
    assert "créez un espace" in str(error.value)
    assert "Administration" in str(error.value)
    assert "0033" not in str(error.value)


def test_refuses_without_write_access(repository, monkeypatch):
    bare, _ = repository

    def deny(self):
        raise RepoError("remote_not_writable", "Lecture seule")
    monkeypatch.setattr(LocalHost, "check_writable", deny)
    with pytest.raises(RepoError) as error:
        initialize_workspace(str(bare), META)
    assert error.value.code == "remote_not_writable"
    assert "atlas/init" not in git(bare, "branch", "--list")


def test_temporary_clone_removed_on_success_and_error(repository, tmp_path, monkeypatch):
    import tempfile

    bare, _ = repository
    real = tempfile.TemporaryDirectory
    paths = []

    def temporary(*args, **kwargs):
        folder = real(*args, dir=tmp_path, **kwargs)
        paths.append(folder.name)
        return folder
    monkeypatch.setattr("skifer_atlas.repo.sync.tempfile.TemporaryDirectory", temporary)
    initialize_workspace(str(bare), META)
    assert paths and all(not __import__("pathlib").Path(p).exists() for p in paths)
    monkeypatch.setattr(LocalHost, "check_writable", lambda self: (_ for _ in ()).throw(
        RepoError("remote_not_writable", "Lecture seule")))
    with pytest.raises(RepoError):
        initialize_workspace(str(bare), META)
    assert all(not __import__("pathlib").Path(p).exists() for p in paths)


def test_missing_meta_diagnostic(repository):
    bare, _ = repository
    with pytest.raises(RepoError) as error:
        join_workspace(str(bare))
    assert error.value.code == "invalid_workspace"
    assert error.value.details == [{"reason": "missing_atlas_yaml"}]


def test_route(repository, monkeypatch):
    from fastapi.testclient import TestClient

    from skifer_atlas.api.app import create_app

    bare, _ = repository
    monkeypatch.setenv("ATLAS_TOKEN", "secret")
    client = TestClient(create_app())
    headers = {"Authorization": "Bearer secret"}
    response = client.post("/api/workspaces/initialize", headers=headers,
                           json={"remote_url": str(bare), "id": "maison", "name": "Maison"})
    assert response.status_code == 200
    assert response.json()["created"] is True
    response = client.post("/api/workspaces/initialize", headers=headers,
                           json={"remote_url": str(bare), "id": "!", "name": "Maison"})
    assert response.status_code == 422


def test_unsupported_host_refused_before_clone(atlas_env):
    with pytest.raises(RepoError) as error:
        initialize_workspace("https://example.com/team/repository.git", META)
    assert error.value.code == "unsupported_host"


def test_branch_without_open_pull_request_is_preserved(repository):
    bare, work = repository
    git(work, "push", "--quiet", str(bare), "main:refs/heads/atlas/init")
    before = git(bare, "rev-parse", "refs/heads/atlas/init")
    with pytest.raises(RepoError) as error:
        initialize_workspace(str(bare), META)
    assert error.value.code == "initialization_branch_exists"
    assert git(bare, "rev-parse", "refs/heads/atlas/init") == before


def test_github_token_and_identity(repository, tmp_path, monkeypatch):
    import os

    from skifer_atlas.githost.github import GitHubHost

    bare, _ = repository
    url = "https://github.com/acme/remote.git"
    token = "secret-test-token-123"
    monkeypatch.setenv("ATLAS_GITHUB_TOKEN", token)
    count = int(os.environ.get("GIT_CONFIG_COUNT", "0"))
    monkeypatch.setenv(f"GIT_CONFIG_KEY_{count}", f"url.{tmp_path}/.insteadOf")
    monkeypatch.setenv(f"GIT_CONFIG_VALUE_{count}", "https://github.com/acme/")
    monkeypatch.setenv("GIT_CONFIG_COUNT", str(count + 1))
    configs = []
    pulls = []

    def request(self, method, path, payload=None):
        assert self._token == token
        if path == "/user":
            return {"login": "alice", "name": "Alice Martin"}
        if path == "/repos/acme/remote":
            return {"permissions": {"push": True}}
        if method == "GET" and "/pulls?" in path:
            return pulls
        if method == "POST" and path.endswith("/pulls"):
            pull = {"number": 1, "head": {"ref": "atlas/init", "sha": "abc"},
                    "title": payload["title"], "body": payload["body"],
                    "user": {"login": "alice"}, "state": "open", "created_at": ""}
            pulls.append(pull)
            return pull
        raise AssertionError(path)

    from skifer_atlas.repo import sync

    real_run = sync.run_git

    def run(args, cwd=None, **kwargs):
        result = real_run(args, cwd, **kwargs)
        if args[0] == "clone":
            configs.append((__import__("pathlib").Path(args[-1]) / ".git/config").read_text())
        return result

    monkeypatch.setattr(GitHubHost, "_request", request)
    monkeypatch.setattr(sync, "run_git", run)
    result = initialize_workspace(url, META)
    assert result["pull_request"]["url"] == "https://github.com/acme/remote/pull/1"
    assert token not in str(result) and token not in configs[0]
    assert git(bare, "show", "atlas/init:governance.yaml") == workspace_contents(
        META, "alice", "Alice Martin")[1]
    assert initialize_workspace(url, META)["created"] is False


def test_initialization_without_git_identity(repository, monkeypatch, tmp_path):
    bare, _ = repository
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(tmp_path / "absent"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_CONFIG_COUNT", "0")
    monkeypatch.setenv("ATLAS_ACCOUNT", "alice")
    for key in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
        monkeypatch.delenv(key, raising=False)
    assert initialize_workspace(str(bare), META)["created"] is True
    assert git(bare, "show", "-s", "--format=%an <%ae>", "atlas/init").strip() == (
        "alice <alice@users.noreply.github.com>")
