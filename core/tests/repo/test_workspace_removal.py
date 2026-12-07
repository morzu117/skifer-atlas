import json
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from workspace_helpers import atlas_env, remote

from skifer_atlas.api.app import create_app
from skifer_atlas.connectors import drafts, known_connections, logins
from skifer_atlas.connectors.logins import Login
from skifer_atlas.paths import workspace_dir
from skifer_atlas.repo.git import clone_lock
from skifer_atlas.repo.layout import WorkspaceMeta
from skifer_atlas.repo.sync import create_workspace, join_workspace
from skifer_atlas.vault import Credential, Vault
from skifer_atlas.vault.keyring_vault import GITHUB_ENTRY, SERVICE, _memory
from skifer_atlas.workspaces import get_workspace, repo_dir

__all__ = ["atlas_env", "remote"]


@pytest.fixture(autouse=True)
def memory_vault(monkeypatch):
    monkeypatch.setenv("ATLAS_VAULT", "memory")


def client():
    return TestClient(create_app(token="secret"), headers={"Authorization": "Bearer secret"})


def test_local_confirmation_and_drafts(atlas_env):
    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    folder = workspace_dir("essai") / ".atlas" / "drafts"
    folder.mkdir(parents=True)
    (folder / "brouillon.json").write_text(json.dumps({"document": {"label": "Mon brouillon"}}))
    api = client()
    info = api.get("/api/workspaces/essai/removal").json()
    assert info["losses"] and not info["attached"] and info["unpushed_commits"] > 0
    assert info["drafts"] == [{"id": "brouillon", "label": "Mon brouillon"}]
    for name in (None, "essai", "Essai "):
        response = api.request("DELETE", "/api/workspaces/essai", json={"confirm_name": name})
        assert response.status_code == 422 and response.json()["detail"]["code"] == "confirmation_required"
        assert get_workspace("essai") and folder.exists()
    assert api.request("DELETE", "/api/workspaces/essai", json={"confirm_name": "Essai"}).json()["removed"]
    assert get_workspace("essai") is None and not workspace_dir("essai").exists()
    assert api.delete("/api/workspaces/essai").status_code == 404


def test_removal_cleans_vault_indexes_and_rejoin(atlas_env, remote):
    bare, _ = remote
    ws = join_workspace(str(bare))
    vault = Vault()
    vault.put(ws.id, GITHUB_ENTRY, Credential("github", "secret" * 1000))
    vault.put(ws.id, "draft-id", Credential("pat", "secret-draft"))
    drafts.put(ws.id, "draft-id", "https://example.com")
    vault.put(ws.id, "orphan-id", Credential("pat", "secret-orphan"))
    known_connections.put("other-space", "other-id", "")
    logins.put(ws.id, "draft-id", Login("person"))
    api = client()
    info = api.get(f"/api/workspaces/{ws.id}/removal").json()
    assert not info["losses"] and set(info["credentials"]) == {GITHUB_ENTRY, "draft-id", "orphan-id"}
    assert "secret" not in str(info)
    result = api.delete(f"/api/workspaces/{ws.id}")
    assert result.status_code == 200 and result.json()["removed"]
    assert vault.get(ws.id, GITHUB_ENTRY) is None and vault.get(ws.id, "draft-id") is None
    assert not any(service == SERVICE and name.startswith(f"{ws.id}/")
                   for service, name in _memory._items)
    assert vault.get(ws.id, "orphan-id") is None
    assert not known_connections.list_for(ws.id)
    assert "other-id" in known_connections.list_for("other-space")
    assert not drafts.list_for(ws.id) and logins.get(ws.id, "draft-id") is None
    assert join_workspace(str(bare)).id == ws.id


def test_busy_and_locked_folder(atlas_env, remote, monkeypatch):
    bare, _ = remote
    ws = join_workspace(str(bare))
    api = client()
    with clone_lock(repo_dir(ws.id)):
        with ThreadPoolExecutor() as pool:
            info = pool.submit(api.get, f"/api/workspaces/{ws.id}/removal").result().json()
        assert not info["busy"]

    def locked(_path):
        raise PermissionError("locked")

    monkeypatch.setattr("skifer_atlas.removal.remove_tree", locked)
    assert api.delete(f"/api/workspaces/{ws.id}").json()["folder_left"]
    assert not workspace_dir(ws.id).exists()
    assert join_workspace(str(bare)).id == ws.id


def test_removal_waits_for_short_clone_read(atlas_env, remote):
    import threading

    bare, _ = remote
    ws = join_workspace(str(bare))
    api = client()
    started = threading.Event()

    def remove():
        started.set()
        return api.delete(f"/api/workspaces/{ws.id}")

    with ThreadPoolExecutor() as pool:
        with clone_lock(repo_dir(ws.id)):
            future = pool.submit(remove)
            assert started.wait(5)
            assert not future.done()
        assert future.result(timeout=5).json()["removed"]


def test_concurrent_previews_do_not_block_each_other_as_busy(atlas_env, remote, monkeypatch):
    import threading
    from contextlib import contextmanager

    from skifer_atlas import removal
    from skifer_atlas.repo.sync import sync_marker

    bare, _ = remote
    ws = join_workspace(str(bare))
    entered, release, second_waiting = threading.Event(), threading.Event(), threading.Event()
    original = removal.file_lock_if_free
    original_guard = removal.file_lock
    first = True

    @contextmanager
    def slow_probe(path):
        nonlocal first
        with original(path) as free:
            if path == sync_marker(ws.id) and first:
                first = False
                entered.set()
                assert release.wait(5)
            yield free

    @contextmanager
    def observe_guard(path, timeout):
        if entered.is_set():
            second_waiting.set()
        with original_guard(path, timeout):
            yield

    monkeypatch.setattr(removal, "file_lock_if_free", slow_probe)
    monkeypatch.setattr(removal, "file_lock", observe_guard)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first_preview = pool.submit(removal.preview, ws.id)
        try:
            assert entered.wait(5)
            second_preview = pool.submit(removal.preview, ws.id)
            assert second_waiting.wait(5)
        finally:
            release.set()
        assert not first_preview.result(timeout=5)["busy"]
        assert not second_preview.result(timeout=5)["busy"]


def test_removal_clone_timeout_is_busy(atlas_env, remote, monkeypatch):
    bare, _ = remote
    ws = join_workspace(str(bare))
    monkeypatch.setattr("skifer_atlas.removal.REMOVAL_CLONE_WAIT_SECONDS", 0.05)
    with clone_lock(repo_dir(ws.id)), ThreadPoolExecutor() as pool:
        response = pool.submit(client().delete, f"/api/workspaces/{ws.id}").result(timeout=5)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "workspace_busy"
    assert get_workspace(ws.id) is not None


def test_sync_started_while_waiting_for_clone_is_busy(atlas_env, remote):
    import threading

    from skifer_atlas.filelock import file_lock
    from skifer_atlas.repo.sync import sync_marker

    bare, _ = remote
    ws = join_workspace(str(bare))
    started = threading.Event()
    release = threading.Event()

    def hold_marker():
        with file_lock(sync_marker(ws.id), 5):
            started.set()
            assert release.wait(5)

    with ThreadPoolExecutor(max_workers=2) as pool, clone_lock(repo_dir(ws.id)):
        response = pool.submit(client().delete, f"/api/workspaces/{ws.id}")
        marker = pool.submit(hold_marker)
        try:
            assert started.wait(5)
            assert response.result(timeout=5).status_code == 409
        finally:
            release.set()
        marker.result(timeout=5)
    assert get_workspace(ws.id) is not None


def test_manual_and_automatic_sync_are_busy(atlas_env, remote, monkeypatch):
    import threading

    from skifer_atlas.repo import sync

    bare, _ = remote
    ws = join_workspace(str(bare))
    api = client()
    for automatic in (False, True):
        started, release = threading.Event(), threading.Event()

        def blocked(_ws, *, automatic=False, started=started, release=release):
            started.set()
            assert release.wait(5)
            return {"status": "up_to_date"}

        with monkeypatch.context() as patch:
            patch.setattr(sync, "_sync", blocked)
            with ThreadPoolExecutor() as pool:
                future = pool.submit(sync.sync_workspace, ws.id, automatic=automatic)
                try:
                    assert started.wait(5)
                    assert api.get(f"/api/workspaces/{ws.id}/removal").json()["busy"]
                    response = api.delete(f"/api/workspaces/{ws.id}")
                    assert response.status_code == 409
                    assert response.json()["detail"]["code"] == "workspace_busy"
                finally:
                    release.set()
                assert future.result(timeout=5)["status"] == "up_to_date"
    assert not api.get(f"/api/workspaces/{ws.id}/removal").json()["busy"]


def test_attached_commits_and_revision_drafts(atlas_env, remote):
    from workspace_helpers import commit_all

    bare, _ = remote
    ws = join_workspace(str(bare))
    repo = repo_dir(ws.id)
    (repo / "local.txt").write_text("local", encoding="utf-8")
    commit_all(repo, "local")
    folder = workspace_dir(ws.id) / ".atlas" / "proposal-drafts" / "42" / ".atlas" / "drafts"
    folder.mkdir(parents=True)
    (folder / "revision.json").write_text(json.dumps({"document": {"label": "Révision"}}))
    info = client().get(f"/api/workspaces/{ws.id}/removal").json()
    assert info["unpushed_commits"] == 1 and info["losses"]
    assert {draft["label"] for draft in info["drafts"]} == {"Révision"}


def test_comparison_marker_prevents_removal(atlas_env, remote):
    from skifer_atlas.filelock import file_lock

    bare, _ = remote
    ws = join_workspace(str(bare))
    marker = workspace_dir(ws.id).parent / ".locks" / f"{ws.id}.comparison-5.lock"
    api = client()
    with file_lock(marker, 1):
        with ThreadPoolExecutor() as pool:
            info = pool.submit(api.get, f"/api/workspaces/{ws.id}/removal").result().json()
            response = pool.submit(api.delete, f"/api/workspaces/{ws.id}").result()
        assert info["busy"] and response.status_code == 409
    assert get_workspace(ws.id) is not None


def test_revoke_failure_does_not_expose_secret_or_prevent_removal(atlas_env, monkeypatch, caplog):
    import yaml

    from skifer_atlas import connections

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    point = {"id": "dbx-fr", "platform": "databricks", "host": "https://example.test",
             "warehouse_id": "abc123", "schema": "gold.finance", "entity": "fr",
             "owner": "test", "freshness": "quotidienne", "oauth_redirect_port": 8888}
    (repo_dir("essai") / "access_points.yaml").write_text(
        yaml.safe_dump({"schema_version": 1, "access_points": [point]}), encoding="utf-8")
    vault = Vault()
    vault.put("essai", "dbx-fr", Credential("oauth", "token-secret", "refresh-secret",
                                             host="https://example.test"))

    def fail(*_args):
        raise RuntimeError("token-secret")

    monkeypatch.setattr(connections, "revoke", fail)
    api = client()
    preview = api.get("/api/workspaces/essai/removal")
    result = api.request("DELETE", "/api/workspaces/essai", json={"confirm_name": "Essai"})
    assert result.status_code == 200 and result.json()["revocation_failed"] == ["dbx-fr"]
    assert vault.get("essai", "dbx-fr") is None
    assert "secret" not in preview.text + result.text + caplog.text


def test_active_comparison_marker_is_held_until_worker_finishes(atlas_env, monkeypatch):
    import threading
    from types import SimpleNamespace

    from skifer_atlas import removal
    from skifer_atlas.compare import orchestrate
    from skifer_atlas.workspaces import index_path

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    started, release, ready = threading.Event(), threading.Event(), threading.Event()
    job = SimpleNamespace(db=index_path("essai"), number=19)

    def run(_job, _runner):
        started.set()
        assert release.wait(5)

    monkeypatch.setattr(orchestrate, "_guarded", run)
    thread = threading.Thread(target=orchestrate._guarded_with_marker, args=(job, None, ready))
    thread.start()
    try:
        assert started.wait(5) and ready.is_set()
        assert removal.preview("essai")["busy"]
        assert client().request("DELETE", "/api/workspaces/essai",
                                json={"confirm_name": "Essai"}).status_code == 409
    finally:
        release.set()
        thread.join(5)
    assert not removal.preview("essai")["busy"]


def test_late_authorization_cannot_restore_a_credential(atlas_env):
    import pytest

    from skifer_atlas import connections
    from skifer_atlas.repo.git import RepoError

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    key = ("essai", "dbx-fr")
    generation = connections._flow_generation("essai")
    marker = connections._new_draft_attempt(key)
    api = client()
    assert api.request("DELETE", "/api/workspaces/essai", json={"confirm_name": "Essai"}).status_code == 200
    vault = Vault()

    def store():
        vault.put(*key, Credential("oauth", "ancien-secret"))

    with pytest.raises(RepoError):
        connections._store_draft(key, marker, store, generation)
    with pytest.raises(RepoError):
        connections._store_declared(key, store, generation)
    assert vault.get(*key) is None
    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    with pytest.raises(RepoError):
        connections._store_declared(key, store, generation)
    assert vault.get(*key) is None


def test_failed_rename_marker_allows_join_and_reports_if_still_locked(atlas_env, remote, monkeypatch):
    from pathlib import Path

    from skifer_atlas.repo.sync import retirement_marker

    bare, _ = remote
    ws = join_workspace(str(bare))
    folder = workspace_dir(ws.id)
    marker = retirement_marker(ws.id)
    original_rename = Path.rename

    def locked_rename(path, target):
        if path == folder:
            raise PermissionError("locked")
        return original_rename(path, target)

    def locked_delete(_path):
        raise PermissionError("locked")

    api = client()
    with monkeypatch.context() as patch:
        patch.setattr(Path, "rename", locked_rename)
        patch.setattr("skifer_atlas.removal.remove_tree", locked_delete)
        assert api.delete(f"/api/workspaces/{ws.id}").json()["folder_left"]
    assert marker.is_file() and folder.exists() and get_workspace(ws.id) is None
    with monkeypatch.context() as patch:
        patch.setattr(Path, "rename", locked_rename)
        response = api.post("/api/workspaces/join", json={"remote_url": str(bare)})
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "workspace_folder_locked"
    assert response.json()["detail"]["message"] == (
        f"Le dossier local d'un ancien espace « {ws.id} » est encore utilisé par un autre "
        "programme : fermez-le, puis réessayez.")
    assert marker.is_file() and folder.exists()
    assert join_workspace(str(bare)).id == ws.id
    assert not marker.exists() and folder.exists()
    assert not list(folder.parent.glob(f".retire-{ws.id}-*"))


def test_unmarked_orphan_is_not_moved(atlas_env, remote):
    import pytest

    from skifer_atlas.repo.git import RepoError
    from skifer_atlas.repo.sync import retirement_marker

    bare, _ = remote
    repo_dir("groupe-nordis").mkdir(parents=True)
    with pytest.raises(RepoError) as error:
        join_workspace(str(bare))
    assert error.value.code == "workspace_exists"
    assert repo_dir("groupe-nordis").exists()
    assert not retirement_marker("groupe-nordis").exists()


def test_missing_local_folder_comparison_and_removal(atlas_env, remote):
    from skifer_atlas.files import remove_tree

    bare, _ = remote
    ws = join_workspace(str(bare))
    vault = Vault()
    vault.put(ws.id, GITHUB_ENTRY, Credential("github", "secret"))
    vault.put(ws.id, "draft-id", Credential("pat", "secret-draft"))
    drafts.put(ws.id, "draft-id", "https://example.test")
    remove_tree(workspace_dir(ws.id))
    api = client()
    comparison = api.post(f"/api/workspaces/{ws.id}/comparisons",
                          json={"kpi_id": "revenu-net", "variants": ["nordis-fr"]})
    assert comparison.status_code == 409
    assert comparison.json()["detail"]["code"] == "local_repo_missing"
    preview = api.get(f"/api/workspaces/{ws.id}/removal")
    assert preview.status_code == 200 and preview.json()["unpushed_commits"] == 0
    assert set(preview.json()["credentials"]) == {GITHUB_ENTRY, "draft-id"}
    response = api.delete(f"/api/workspaces/{ws.id}")
    assert response.status_code == 200 and not response.json()["folder_left"]
    assert get_workspace(ws.id) is None and vault.get(ws.id, GITHUB_ENTRY) is None
    assert vault.get(ws.id, "draft-id") is None and not drafts.list_for(ws.id)


def test_missing_local_unattached_space_requires_confirmation(atlas_env):
    from skifer_atlas.files import remove_tree

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    remove_tree(workspace_dir("essai"))
    api = client()
    info = api.get("/api/workspaces/essai/removal").json()
    assert info["unpushed_commits"] == 0 and not info["attached"] and info["losses"]
    assert api.delete("/api/workspaces/essai").status_code == 422
    response = api.request("DELETE", "/api/workspaces/essai", json={"confirm_name": "Essai"})
    assert response.status_code == 200 and not response.json()["folder_left"]


@pytest.mark.parametrize("error_type", [FileNotFoundError, PermissionError, NotADirectoryError])
def test_comparison_folder_disappears_before_lock(atlas_env, monkeypatch, error_type):
    from contextlib import contextmanager

    from skifer_atlas.compare import service
    from skifer_atlas.files import remove_tree

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))

    @contextmanager
    def disappear(_repo, **_kwargs):
        remove_tree(workspace_dir("essai"))
        raise error_type("folder disappeared")
        yield  # pragma: no cover

    monkeypatch.setattr(service, "clone_lock", disappear)
    response = client().post("/api/workspaces/essai/comparisons",
                             json={"kpi_id": "revenu-net", "variants": ["fr"]})
    assert response.status_code == 409 and response.json()["detail"]["code"] == "local_repo_missing"


def test_sync_marker_is_seen_across_processes(atlas_env, remote):
    import os
    import subprocess
    import sys

    from skifer_atlas.repo.sync import sync_marker

    bare, _ = remote
    ws = join_workspace(str(bare))
    script = ("import sys,time\nfrom pathlib import Path\n"
              "from skifer_atlas.filelock import file_lock\n"
              "with file_lock(Path(sys.argv[1]), 5):\n print('held', flush=True)\n time.sleep(30)\n")
    process = subprocess.Popen([sys.executable, "-c", script, str(sync_marker(ws.id))],
                               stdout=subprocess.PIPE, text=True, env=os.environ)
    try:
        assert process.stdout.readline().strip() == "held"
        api = client()
        assert api.get(f"/api/workspaces/{ws.id}/removal").json()["busy"]
        assert api.delete(f"/api/workspaces/{ws.id}").status_code == 409
    finally:
        process.kill()
        process.wait()
        process.stdout.close()
    assert get_workspace(ws.id) is not None


def test_removal_deletes_readonly_file(atlas_env):
    import os
    import stat

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))
    folder = workspace_dir("essai")
    readonly = folder / "repo" / ".git" / "readonly-test"
    readonly.write_text("objet", encoding="utf-8")
    os.chmod(readonly, stat.S_IREAD)
    response = client().request("DELETE", "/api/workspaces/essai", json={"confirm_name": "Essai"})
    assert response.status_code == 200 and not response.json()["folder_left"]
    assert not folder.exists()
    assert not list(folder.parent.glob(".retire-essai-*"))


def test_comparison_preserves_lock_error_if_repo_exists(atlas_env, monkeypatch):
    from contextlib import contextmanager

    from skifer_atlas.compare import service
    from skifer_atlas.compare.orchestrate import CompareRequest

    create_workspace(WorkspaceMeta(id="essai", name="Essai"))

    @contextmanager
    def denied(_repo, **_kwargs):
        raise PermissionError("lock denied")
        yield  # pragma: no cover

    monkeypatch.setattr(service, "clone_lock", denied)
    with pytest.raises(PermissionError, match="lock denied"):
        service.start_comparison("essai", CompareRequest(kpi_id="revenu-net", variants=["fr"]))


def test_rejoin_preserves_retired_folder_if_cleanup_stays_locked(atlas_env, remote, monkeypatch):
    from skifer_atlas.repo import sync

    bare, _ = remote
    ws = join_workspace(str(bare))
    marker = sync.retirement_marker(ws.id)
    api = client()
    # Simule un retrait déjà enregistré dont le dossier n'a pu être déplacé.
    from skifer_atlas.workspaces import load_registry, save_registry

    registry = load_registry()
    registry.workspaces = []
    save_registry(registry)
    marker.touch()
    remove_tree = sync.remove_tree

    def locked_retired(path, **kwargs):
        if path.name.startswith(f".retire-{ws.id}-"):
            raise PermissionError("locked")
        return remove_tree(path, **kwargs)

    monkeypatch.setattr(sync, "remove_tree", locked_retired)
    response = api.post("/api/workspaces/join", json={"remote_url": str(bare)})
    assert response.status_code == 201
    assert not marker.exists() and repo_dir(ws.id).exists()
    assert len(list(workspace_dir(ws.id).parent.glob(f".retire-{ws.id}-*"))) == 1
