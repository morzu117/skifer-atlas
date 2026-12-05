import pytest

from skifer_atlas.server import cleanup_retired


@pytest.fixture(autouse=True)
def memory_vault(monkeypatch):
    monkeypatch.setenv("ATLAS_VAULT", "memory")


def test_cleanup_retired_only_removes_retired_directories(tmp_path, monkeypatch):
    monkeypatch.setenv("ATLAS_DATA_DIR", str(tmp_path))
    root = tmp_path / "workspaces"
    retired = root / ".retire-example-123"
    retired.mkdir(parents=True)
    (retired / "file").write_text("old", encoding="utf-8")
    active = root / "example"
    active.mkdir()
    (active / "file").write_text("keep", encoding="utf-8")
    cleanup_retired()
    assert not retired.exists()
    assert (active / "file").read_text(encoding="utf-8") == "keep"


def test_cleanup_retries_on_next_start(tmp_path, monkeypatch):
    monkeypatch.setenv("ATLAS_DATA_DIR", str(tmp_path))
    retired = tmp_path / "workspaces" / ".retire-example-123"
    retired.mkdir(parents=True)
    with monkeypatch.context() as patch:
        def locked(_path):
            raise PermissionError("locked")

        patch.setattr("skifer_atlas.server.remove_tree", locked)
        cleanup_retired()
    assert retired.exists()
    cleanup_retired()
    assert not retired.exists()


def test_cleanup_recovers_marked_folder_but_preserves_registered_workspace(tmp_path, monkeypatch):
    from skifer_atlas.repo.sync import retirement_marker
    from skifer_atlas.workspaces import Workspace, add_workspace

    monkeypatch.setenv("ATLAS_DATA_DIR", str(tmp_path))
    root = tmp_path / "workspaces"
    old = root / "ancien"
    active = root / "actif"
    old.mkdir(parents=True)
    active.mkdir()
    add_workspace(Workspace(id="actif", name="Actif"))
    old_marker = retirement_marker("ancien")
    old_marker.parent.mkdir(parents=True)
    old_marker.touch()
    active_marker = retirement_marker("actif")
    active_marker.touch()
    cleanup_retired()
    assert not old.exists() and not old_marker.exists()
    assert not list(root.glob(".retire-ancien-*"))
    assert active.exists() and active_marker.exists()


def test_cleanup_keeps_marker_if_original_folder_stays_locked(tmp_path, monkeypatch):
    from pathlib import Path

    from skifer_atlas.repo.sync import retirement_marker

    monkeypatch.setenv("ATLAS_DATA_DIR", str(tmp_path))
    folder = tmp_path / "workspaces" / "ancien"
    folder.mkdir(parents=True)
    marker = retirement_marker("ancien")
    marker.parent.mkdir(parents=True)
    marker.touch()
    original = Path.rename

    def locked(path, target):
        if path == folder:
            raise PermissionError("locked")
        return original(path, target)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "rename", locked)
        cleanup_retired()
    assert marker.exists() and folder.exists()
    cleanup_retired()
    assert not marker.exists() and not folder.exists()
