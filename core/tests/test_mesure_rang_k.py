"""Recette en boîte noire du script autonome de mesure."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import sqlglot
import yaml

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "mesure_rang_k.py"
DEDUP = "Dédoublonnage explicite"
WINDOW = "Rang fenêtré par entité"
SEQUENCE = "Séquence de source (heuristique)"
UNKNOWN = "indéterminé"


@pytest.fixture(params=[False, True], ids=["lexical", "sqlglot"])
def run(tmp_path, request):
    # -S retire les site-packages et les .pth du checkout. Seules les dépendances
    # de la recette sont visibles depuis le répertoire temporaire.
    shutil.copy(SCRIPT, tmp_path)
    for package in [yaml, sqlglot] if request.param else [yaml]:
        (tmp_path / package.__name__).symlink_to(
            Path(package.__file__).parent, target_is_directory=True
        )
    (tmp_path / "pages").mkdir()
    bootstrap = (
        "import importlib.util, runpy;"
        "assert all(importlib.util.find_spec(p) is None for p in ('skifer', 'skifer_atlas'));"
        f"assert (importlib.util.find_spec('sqlglot') is not None) == {request.param};"
        "runpy.run_path('mesure_rang_k.py', run_name='__main__')"
    )

    def invoke(*args, json_output=True, status=0):
        result = subprocess.run(
            [
                sys.executable,
                "-S",
                "-c",
                bootstrap,
                *(["--format", "json"] if json_output else []),
                *args,
            ],
            check=False,
            cwd=tmp_path,
            env={**os.environ, "PYTHONPATH": ""},
            capture_output=True,
            text=True,
        )
        assert result.returncode == status, result.stderr
        if status == 0:
            assert not result.stderr
        if json_output and status == 0:
            data = json.loads(result.stdout)
            assert data["Lecture SQL"] == (
                "SQLGlot" if request.param else "lexicale (sans SQLGlot)"
            )
            return data
        return result.stdout

    return invoke


def source(*columns):
    return {
        "id": "n01",
        "type": "source",
        "platform": "duckdb",
        "table": "zone.jeu_prive",
        "label": "libelle_prive",
        "owner": "auteur_prive",
        "columns": [
            {"name": name, "type": "integer"} for name in ("entite_privee", "ordre_prive", *columns)
        ],
    }


def dedup(sort="desc"):
    return {
        "id": "n02",
        "type": "deduplicate",
        "inputs": ["n01"],
        "keys": ["entite_privee"],
        "keep": {"order_by": [["ordre_prive", sort]]},
    }


def compute(sql):
    return {"id": "n02", "type": "compute", "inputs": ["n01"], "column": "rang_prive", "expr": sql}


def filtered(condition, parent="n02"):
    return {
        "id": "n03",
        "type": "filter",
        "inputs": [parent],
        "condition": condition,
        "nulls": "drop",
    }


def page(*nodes, output=None, kind="kpi"):
    return {
        "schema_version": 1,
        "kind": kind,
        "data_product": {"id": "page-privee", "version": 1},
        "graph": {"nodes": list(nodes), "output": output or nodes[-1]["id"]},
    }


def write(tmp_path, doc, name="fichier-prive.yaml"):
    path = tmp_path / "pages" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    return path


def test_deduplicate_and_confidentiality(tmp_path, run):
    path = write(tmp_path, page(source(), dedup()))
    result = run("pages")
    group = result["Mesure"]["Graphe résolu"]
    assert (
        group["Dépendants"]
        == group["Mécanismes"][DEDUP]
        == group["k"]["1"]
        == group["Sens"]["dernier"]
        == 1
    )
    assert group["Combinaisons"] == {DEDUP: 1}
    for output in (json.dumps(result), run("pages", json_output=False)):
        for private in (
            path.name,
            str(tmp_path),
            "page-privee",
            "n01",
            "n02",
            "zone",
            "jeu_prive",
            "libelle_prive",
            "auteur_prive",
            "entite_privee",
            "ordre_prive",
        ):
            assert private not in output
    assert run("--details", "pages")["Chemins concernés"] == [str(path)]


def test_disconnected_deduplicate(tmp_path, run):
    write(tmp_path, page(source(), dedup(), output="n01"))
    group = run("pages")["Mesure"]["Graphe résolu"]
    assert group["Dépendants"] == group["Mécanismes"][DEDUP] == 0
    assert group["Nœuds hors sortie"] == 1


@pytest.mark.parametrize(
    ("function", "condition", "k", "sense"),
    [
        ("ROW_NUMBER()", {"expr": "rang_prive <= 2"}, "2", "dernier"),
        ("DENSE_RANK()", "rang_prive:equals:5", "3+", "dernier"),
        ("RANK()", None, UNKNOWN, "dernier"),
        ("NTILE(4)", None, UNKNOWN, "dernier"),
        ("NTH_VALUE(ordre_prive, 3)", None, "3+", "dernier"),
        ("FIRST_VALUE(ordre_prive)", None, "1", "dernier"),
        ("LAST_VALUE(ordre_prive)", None, "1", "premier"),
        ("LAG(ordre_prive)", None, UNKNOWN, UNKNOWN),
        ("LEAD(ordre_prive, 2)", None, UNKNOWN, UNKNOWN),
    ],
)
def test_window(tmp_path, run, function, condition, k, sense):
    window = compute(function + " OVER (PARTITION BY entite_privee ORDER BY ordre_prive DESC)")
    nodes = [source(), window]
    if condition:
        nodes.append(filtered(condition))
    write(tmp_path, page(*nodes))
    group = run("pages")["Mesure"]["Graphe résolu"]
    assert group["Combinaisons"] == {WINDOW: 1}
    assert group["k"][k] == group["Sens"][sense] == 1
    assert sum(group["k"].values()) == 1


def test_unpartitioned_and_quoted_windows(tmp_path, run):
    sql = (
        "RANK() OVER (ORDER BY ordre_prive) + SUM(ordre_prive) OVER (PARTITION BY entite_privee)"
        " /* RANK() OVER (PARTITION BY x) */"
    )
    write(tmp_path, page(source(), compute(sql), filtered({"expr": "rang_prive = 1"})))
    write(tmp_path, page(source(), compute("'RANK() OVER (PARTITION BY x)'")), "citation.yml")
    group = run("pages")["Mesure"]["Graphe résolu"]
    assert group["Documents"] == 2
    assert group["Dépendants"] == group["Mécanismes"][WINDOW] == 0


@pytest.mark.parametrize("role", ["name", "type", "description", "option"])
def test_source_sequence(tmp_path, run, role):
    name = "seq" if role == "name" else "indice_prive"
    origin = source(name)
    args = []
    if role == "description":
        origin["columns"][-1]["description"] = "Numéro de séquence par entité"
    if role == "type":
        origin["columns"][-1]["type"] = "sequence"
    if role == "option":
        args = ["--sequence-columns", "autre,indice_prive"]
    write(tmp_path, page(origin, filtered({"expr": f"{name} = 2"}, "n01")))
    group = run(*args, "pages")["Mesure"]["Graphe résolu"]
    assert group["Combinaisons"] == {SEQUENCE: 1}
    assert group["k"]["2"] == group["Sens"][UNKNOWN] == 1


def test_undeclared_or_overwritten_sequence(tmp_path, run):
    write(tmp_path, page(source("indice_prive"), filtered("indice_prive:equals:2", "n01")))
    overwritten = compute("42") | {"column": "seq"}
    write(tmp_path, page(source("seq"), overwritten, filtered("seq:eq:1")), "autre.yml")
    write(
        tmp_path,
        page(source("seq"), filtered({"expr": "ordre_prive = 'seq'"}, "n01")),
        "chaine.yml",
    )
    group = run("pages")["Mesure"]["Graphe résolu"]
    assert group["Documents"] == 3
    assert group["Dépendants"] == group["Mécanismes"][SEQUENCE] == 0


def test_join_and_exact_combination(tmp_path, run):
    left, right = source("seq"), source() | {"id": "n04"}
    join = {
        "id": "n05",
        "type": "join",
        "inputs": {"left": "n02", "right": "n04"},
        "keys": [["seq", "ordre_prive"]],
        "how": "inner",
    }
    write(tmp_path, page(right, dedup(), left, join))
    group = run("pages")["Mesure"]["Graphe résolu"]
    assert group["Combinaisons"] == {f"{DEDUP} + {SEQUENCE}": 1}
    assert group["Mécanismes"] == {DEDUP: 1, SEQUENCE: 1, WINDOW: 0}
    assert group["Dépendants"] == 1
    join["keys"] = [["ordre_prive", "seq"]]
    right["columns"].append({"name": "seq", "type": "integer"})
    left["columns"][-1]["name"] = "indice_prive"
    write(tmp_path, page(left, right, dedup(), join))
    assert (
        run("pages", "--sequence-columns", "indice_prive")["Mesure"]["Graphe résolu"]["Mécanismes"][
            SEQUENCE
        ]
        == 0
    )


def test_metric_and_temporal_windows(tmp_path, run):
    metric = {
        "id": "n02",
        "inputs": ["n01"],
        "type": "metric_op",
        "order": "aggregate_first",
        "metrics": [
            {
                "name": "rang_prive",
                "expr": "RANK() OVER (PARTITION BY entite_privee ORDER BY ordre_prive)",
            }
        ],
    }
    temporal = {
        "id": "n02",
        "inputs": ["n01"],
        "type": "temporal",
        "operation": "window",
        "column": "ordre_prive",
        "target": "rang_prive",
        "function": "row_number",
        "partition_by": ["entite_privee"],
        "order_by": [["ordre_prive", "asc"]],
    }
    for i, node in enumerate((temporal, metric)):
        write(tmp_path, page(source(), node, filtered("rang_prive:lte:2")), f"page{i}.yaml")
    group = run("pages")["Mesure"]["Graphe résolu"]
    assert group["Combinaisons"] == {WINDOW: 2}
    assert group["k"]["2"] == group["Sens"]["premier"] == 2


def test_override_with_and_without_canonical(tmp_path, run):
    variant = {
        "kind": "variant",
        "mode": "override",
        "data_product": {"id": "variante-privee"},
        "variant_of": {"id": "page-privee", "version": 1},
        "overrides": [{"node": "n02", "replace": dedup("asc")}],
    }
    write(tmp_path, variant, "local/variante.yml")
    detached = run("pages")["Mesure"]["Variante sans canonique"]
    assert (
        detached["Documents"] == detached["Combinaisons"][DEDUP] == detached["Sens"]["premier"] == 1
    )
    assert detached["Nœuds hors sortie"] == 0
    write(tmp_path, page(source("seq"), dedup(), filtered("seq:eq:2")), "base/base.yaml")
    data = run("pages/local", "pages/base", "pages")["Mesure"]
    assert data["Variante sans canonique"]["Documents"] == 0
    group = data["Graphe résolu"]
    assert group["Documents"] == 2
    assert group["Combinaisons"] == {f"{DEDUP} + {SEQUENCE}": 2}
    assert group["Sens"]["dernier"] == group["Sens"]["premier"] == 1


def test_inputs_and_usage(tmp_path, run):
    path = write(tmp_path, page(source(), kind="concept"), "sous/concept.yml")
    write(tmp_path, page(source(), kind="variant") | {"mode": "from_scratch"}, "variante.yml")
    write(tmp_path, {"kind": "concept"}, "sans-graphe.yaml")
    write(tmp_path, {"graph": {}}, "sans-kind.yaml")
    (path.parent / "illisible.yaml").write_text("[", encoding="utf-8")
    (path.parent / "lien.yaml").symlink_to(path)
    (path.parent / "boucle").symlink_to(path.parent, target_is_directory=True)
    (path.parent / "autre.txt").write_text("[", encoding="utf-8")
    assert run("pages")["Fichiers"] == {"Lus": 2, "Ignorés": 2, "Illisibles": 1}
    run("absent", status=2)
    run(status=2)


def test_unexpected_error_prints_no_path_or_content(tmp_path, monkeypatch, capsys):
    import importlib.util

    spec = importlib.util.spec_from_file_location("mesure_rang_k", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)  # dataclasses lit le module
    spec.loader.exec_module(module)
    secret = str(tmp_path / "pages-privees" / "kpi-secret.yaml")

    def boom(*_):
        raise OSError(13, "Permission denied", secret)

    monkeypatch.setattr(module, "report", boom)
    monkeypatch.setattr(sys, "argv", ["mesure_rang_k.py", str(tmp_path)])
    with pytest.raises(SystemExit) as stop:
        module.main()
    assert stop.value.code == 1
    captured = capsys.readouterr()
    assert "kpi-secret" not in captured.err + captured.out
    assert "pages-privees" not in captured.err + captured.out


def test_unreadable_entry_during_walk_is_counted_without_path(tmp_path, monkeypatch):
    import importlib.util

    spec = importlib.util.spec_from_file_location("mesure_rang_k", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)  # dataclasses lit le module
    spec.loader.exec_module(module)
    (tmp_path / "page.yaml").write_text("kind: kpi\n", encoding="utf-8")
    real = Path.is_file

    def is_file(self):
        if self.name == "page.yaml":
            raise OSError(40, "Too many levels of symbolic links", str(self))
        return real(self)

    monkeypatch.setattr(Path, "is_file", is_file)
    counts = dict.fromkeys(("Lus", "Ignorés", "Illisibles"), 0)
    module.read_pages([tmp_path], counts)
    assert counts["Illisibles"] == 1
