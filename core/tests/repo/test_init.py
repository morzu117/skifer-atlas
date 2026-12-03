"""Initialisation d'un dépôt existant sans modification Git."""

import subprocess
from pathlib import Path

import pytest
import yaml
from workspace_helpers import atlas_env, git

from skifer_atlas.cli import main
from skifer_atlas.repo import git as repo_git
from skifer_atlas.repo.initialise import write_workspace
from skifer_atlas.repo.layout import WorkspaceMeta
from skifer_atlas.repo.sync import create_workspace, join_workspace
from skifer_atlas.workspaces import repo_dir

__all__ = ["atlas_env"]
ARGS = ["--id", "exemple", "--name", "Exemple", "--sector", "Énergie",
        "--entity", "fr", "--main-branch", "main"]


def test_init_et_creation_meme_contenu(atlas_env, tmp_path, capsys):
    root = tmp_path / "existant"
    root.mkdir()
    (root / "autre.yaml").write_bytes(b"non: [atlas]\n")
    (root / "notes").write_bytes(b"notes")
    create_workspace(WorkspaceMeta(id="exemple", name="Exemple", sector="Énergie", entities=["fr"]),
                     creator="alice")

    assert main(["init", str(root), *ARGS, "--account", "alice"]) == 0
    for name in ("atlas.yaml", "governance.yaml"):
        assert (root / name).read_bytes() == (repo_dir("exemple") / name).read_bytes()
    assert (root / "autre.yaml").read_bytes() == b"non: [atlas]\n"
    assert (root / "notes").read_bytes() == b"notes"
    assert "poussez" in capsys.readouterr().out


@pytest.mark.parametrize("name", ["atlas.yaml", "governance.yaml"])
@pytest.mark.parametrize("content", [b"invalide: [", b"schema_version: 1\n"])
def test_refus_fichier_existant(tmp_path, capsys, name, content):
    path = tmp_path / name
    path.write_bytes(content)
    before = path.stat().st_mtime_ns
    assert main(["init", str(tmp_path), *ARGS, "--account", "alice"]) == 1
    assert name in capsys.readouterr().err
    assert path.read_bytes() == content and path.stat().st_mtime_ns == before
    assert sorted(p.name for p in tmp_path.iterdir()) == [name]


def test_echec_seconde_ecriture(tmp_path, monkeypatch):
    original = Path.open

    def ouvrir(path, *args, **kwargs):
        if path.name == "governance.yaml":
            raise OSError("disque plein")
        return original(path, *args, **kwargs)
    monkeypatch.setattr(Path, "open", ouvrir)
    with pytest.raises(OSError, match="disque plein"):
        write_workspace(tmp_path, WorkspaceMeta(id="exemple", name="Exemple"), "alice", "Alice")
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("extra", [["--id", "!"], ["--main-branch", "a..b"],
                                   ["--main-branch", "a b"]])
def test_invalide(tmp_path, extra):
    assert main(["init", str(tmp_path), *ARGS, *extra, "--account", "alice"]) == 1
    assert list(tmp_path.iterdir()) == []


def test_dossier_absent(tmp_path):
    assert main(["init", str(tmp_path / "absent"), *ARGS, "--account", "alice"]) == 1
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(("env_account", "expected"), [("compte", "compte"), (None, "julien.h")])
def test_compte_local(atlas_env, tmp_path, monkeypatch, env_account, expected):
    if env_account:
        monkeypatch.setenv("ATLAS_ACCOUNT", env_account)
    else:
        monkeypatch.delenv("ATLAS_ACCOUNT", raising=False)
    assert main(["init", str(tmp_path), *ARGS]) == 0
    member = yaml.safe_load((tmp_path / "governance.yaml").read_text())["members"][0]
    assert (member["account"], member["name"]) == (expected, "julien.h")


def test_adhesion_apres_commit(atlas_env, tmp_path, monkeypatch):
    root = tmp_path / "projet"
    root.mkdir()
    assert main(["init", str(root), *ARGS, "--account", "alice", "--member-name", "Alice"]) == 0
    git(root, "init", "--quiet", "--initial-branch=main")
    git(root, "add", ".")
    git(root, "commit", "--quiet", "-m", "Initialisation")
    bare = tmp_path / "distant.git"
    git(tmp_path, "clone", "--quiet", "--bare", str(root), str(bare))
    monkeypatch.setenv("ATLAS_ACCOUNT", "alice")
    joined = join_workspace(str(bare))
    assert (joined.id, joined.account, joined.role) == ("exemple", "alice", "referent")


def test_git_limite_a_la_lecture_de_configuration(atlas_env, tmp_path, monkeypatch):
    monkeypatch.delenv("ATLAS_ACCOUNT", raising=False)
    repo_git.git_version()  # La vérification de version est mise en cache avant le contrôle.
    original = subprocess.Popen
    commandes = []

    def verifier(command, *args, **kwargs):
        commandes.append(command)
        assert command[0] == "git"
        assert command[-2:] == ["config", "user.name"]
        assert all(command[i] == "-c" for i in range(1, len(command) - 2, 2))
        return original(command, *args, **kwargs)

    monkeypatch.setattr(subprocess, "Popen", verifier)
    assert main(["init", str(tmp_path), *ARGS]) == 0
    assert commandes
    assert not (tmp_path / ".git").exists()
    member = yaml.safe_load((tmp_path / "governance.yaml").read_text())["members"][0]
    assert (member["account"], member["name"]) == ("julien.h", "julien.h")


def test_usage_manquant(capsys):
    with pytest.raises(SystemExit) as error:
        main(["init"])
    assert error.value.code == 2
    assert "usage: atlas init" in capsys.readouterr().err


def test_nom_git_dans_configuration_globale(tmp_path, monkeypatch):
    config = tmp_path / "gitconfig"
    included = tmp_path / "included.gitconfig"
    included.write_text("[user]\n    name = Marie Durand\n", encoding="utf-8")
    # Barres obliques : dans un fichier de configuration Git, « \\ » ouvre un échappement,
    # et un chemin Windows y serait illisible.
    config.write_text(f"[include]\n    path = {included.as_posix()}\n", encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(config))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.delenv("GIT_CONFIG_COUNT", raising=False)
    monkeypatch.delenv("ATLAS_ACCOUNT", raising=False)
    folder = tmp_path / "projet"
    folder.mkdir()
    monkeypatch.chdir(folder)
    assert main(["init", str(folder), *ARGS]) == 0
    member = yaml.safe_load((folder / "governance.yaml").read_text())["members"][0]
    assert (member["account"], member["name"]) == ("marie-durand", "Marie Durand")
