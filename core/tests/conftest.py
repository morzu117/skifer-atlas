"""Fixtures communes aux tests."""

import math
import os

import pytest

from skifer_atlas.tls import inject

inject()


@pytest.fixture
def perf_factor():
    """Tolérance des seuils de durée, stricte par défaut en local."""
    factor = float(os.environ.get("ATLAS_PERF_FACTOR", "1"))
    if not math.isfinite(factor) or factor < 1:
        raise ValueError("ATLAS_PERF_FACTOR doit être un nombre fini supérieur ou égal à 1")
    return factor


@pytest.fixture
def compiler_space(tmp_path, monkeypatch):
    """Espace versionné Revenu net et CSV de 0007, avec les mêmes tables sur chaque cible."""
    import shutil
    import subprocess
    from pathlib import Path

    import yaml

    from skifer_atlas.workspaces import Workspace, add_workspace, repo_dir

    tests = Path(__file__).parent
    original = tests.parents[1] / "examples/espace-nordis"
    monkeypatch.setenv("ATLAS_DATA_DIR", str(tmp_path / "atlas"))
    # Git isolé du poste, comme atlas_env : sous Windows, core.autocrlf du système
    # rendrait l'espace « non propre » pour l'export.
    config = tmp_path / "gitconfig"
    config.write_text("")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(config))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.autocrlf")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "false")
    add_workspace(Workspace(id="nordis", name="Nordis"))
    root = repo_dir("nordis")
    data = tmp_path / "sources"
    data.mkdir()

    def create(target, points=()):
        shutil.copytree(original, root)
        if points:
            (root / "access_points.yaml").write_text(yaml.safe_dump({"schema_version": 1, "access_points": list(points)}))
        path = root / "kpis/revenu-net.yaml"
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
        for node in doc["graph"]["nodes"]:
            if node["type"] == "source":
                table = node["table"]
                node.update(platform=target, table="main." + table.split(".")[-1])
                shutil.copy(tests / "fixtures/compile/revenu-net" / (table + ".csv"), data / (node["table"] + ".csv"))
        path.write_text(yaml.safe_dump(doc, allow_unicode=True), encoding="utf-8")
        subprocess.run(["git", "init", "-q", root], check=True)
        subprocess.run(["git", "add", "."], cwd=root, check=True)
        subprocess.run(["git", "-c", "user.name=Atlas", "-c", "user.email=atlas@example.org",
                        "-c", "commit.gpgsign=false", "commit", "-qm", "Recette 0054"], cwd=root, check=True)
        return root, data

    return create
