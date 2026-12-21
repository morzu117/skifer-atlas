"""Contrat public de la mesure. Toutes les pages sont synthétiques."""

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "mesure_gabarit.py"
spec = importlib.util.spec_from_file_location("measure", SCRIPT)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

SOURCE = {
    "id": "n01",
    "type": "source",
    "platform": "duckdb",
    "table": "secret_schema.secret_table",
}
AGG = {"type": "aggregate", "measures": [["secret_col", "secret_sum", "sum"]]}
ORDER = [["stamp", "desc"], ["serial", "asc"]]
RANK = "ROW_NUMBER() OVER (PARTITION BY entity ORDER BY stamp DESC, serial ASC)"


def page(*steps):
    nodes = [SOURCE]
    for i, step in enumerate(steps, 2):
        nodes.append({"id": f"n{i:02}", "inputs": [nodes[-1]["id"]], **step})
    return {
        "kind": "kpi",
        "data_product": {"id": "secret-product", "version": 1},
        "graph": {"nodes": nodes, "output": nodes[-1]["id"]},
    }


def save(folder, doc, name="secret-file"):
    (folder / f"{name}.yaml").write_text(yaml.safe_dump(doc))


def metric(expr, order="aggregate_first"):
    return {"type": "metric_op", "order": order, "metrics": [{"name": "z", "expr": expr}]}


@pytest.mark.parametrize(
    ("steps", "expected"),
    [
        ([{"type": "secret_unknown"}], m.UNKNOWN),
        ([{"type": "compute", "column": "z", "expr": "absent_func(secret_col)"}], m.EXPR),
        ([metric("secret_col + 1", "rows_first")], m.ROWS),
        ([metric("secret_col + 1", "row_first")], m.ROWS),
        ([{"type": "temporal", "operation": "window", "target": "z"}], m.WINDOW),
        ([{"type": "deduplicate", "keys": ["entity"], "keep": {"order_by": ORDER[:1]}}], m.TIE),
        ([{"type": "join", "how": "cross", "keys": []}], m.JOIN),
        ([{"type": "filter", "condition": "secret_col:matches:secret_value"}], m.FILTER),
        ([{**SOURCE, "id": "n02", "platform": "snowflake"}], m.PLATFORM),
        ([{"type": "filter", "condition": {"expr": "secret_col IS NULL"}}], m.SQL),
        ([{**AGG, "having": ["secret_col:typo:1"]}], m.FILTER),
        ([{**AGG, "measures": [["x", "y", "bogus"]]}], m.EXPR),
        ([AGG, metric("secret_col + 1")], m.EXPR),
        ([AGG, metric("NULLIF(secret_sum, 1)")], m.EXPR),
        ([AGG, metric("COALESCE(secret_sum, secret_sum)")], m.EXPR),
        ([{"type": "compute", "expr": RANK, "column": "pos"}], m.WINDOW),
        (
            [
                {"type": "compute", "expr": RANK, "column": "pos"},
                {"type": "filter", "condition": "pos:eq:0"},
            ],
            m.WINDOW,
        ),
        ([{"type": "compute", "column": "z", "expr": "(SELECT x FROM t)"}], m.SQL),
        ([{"type": "compute", "column": "z", "expr": "abs(secret_col)"}], None),
        (
            [
                {
                    "type": "join",
                    "keys": [["a", "b"], ["c", "d"]],
                    "cardinality": "N:1",
                    "inputs": {"left": "n01", "right": "n01"},
                    "check": "required",
                }
            ],
            None,
        ),
        ([{"type": "kpi_ref", "kpi": "secret_ref", "version": 2, "inputs": []}], None),
        ([AGG, metric("COALESCE(-secret_sum, 0) / NULLIF((secret_sum + 3), 0)")], None),
        ([{"type": "deduplicate", "keys": ["entity"], "keep": {"order_by": ORDER}}], None),
        (
            [
                {"type": "compute", "expr": RANK, "column": "pos"},
                {"type": "filter", "condition": "pos:equals:2"},
            ],
            None,
        ),
    ],
)
def test_construct(tmp_path, steps, expected):
    save(tmp_path, page(*steps))
    group = m.report([tmp_path], None, False)["Mesure"]["Graphe résolu"]
    assert group["Dans le gabarit"] == int(expected is None)
    assert group["Combinaisons"] == ({expected: 1} if expected else {})
    assert {k for k, v in group["Causes"].items() if v} == ({expected} if expected else set())


def test_overrides_and_counting(tmp_path):
    doc = page({"type": "unknown"}, {"type": "filter", "condition": "x:oops:3"})
    doc["graph"]["nodes"].append({"id": "off", "type": "sql"})
    save(tmp_path, doc)
    replacement = {"id": "n02", "type": "filter", "inputs": ["n01"], "condition": "x:oops:3"}
    override = {
        "kind": "variant",
        "mode": "override",
        "variant_of": {"id": "secret-product"},
        "overrides": [{"node": "n02", "replace": replacement}],
    }
    save(tmp_path, override, "override")
    override["variant_of"]["id"] = "missing"
    save(tmp_path, override, "orphan")
    save(tmp_path, {**page(), "kind": "variant", "mode": "from_scratch"}, "scratch")
    save(tmp_path, {**page(), "kind": "concept"}, "concept")
    save(tmp_path, {}, "ignored")
    (tmp_path / "secret-invalid.yml").write_text("[,")
    (tmp_path / "link.yaml").symlink_to(tmp_path / "override.yaml")
    result = m.report([tmp_path, tmp_path], None, False)
    assert result["Fichiers"] == {"Lus": 5, "Ignorés": 1, "Illisibles": 1}
    full, orphan = result["Mesure"].values()
    assert full["Nœuds hors sortie"] == 2
    assert full["Dans le gabarit"] == 2
    assert full["Combinaisons"] == {m.FILTER: 1, f"{m.UNKNOWN} + {m.FILTER}": 1}
    assert orphan["Combinaisons"] == {m.FILTER: 1}


def test_cli_standalone_privacy(tmp_path):
    save(tmp_path, page(AGG, metric("secret_sum + secret_col")))
    # Start with only stdlib and PyYAML importable, as on a private checkout.
    (tmp_path / "yaml").symlink_to(Path(yaml.__file__).parent, target_is_directory=True)
    env = {**os.environ, "PYTHONPATH": str(tmp_path)}
    for fmt in ("markdown", "json"):
        cmd = [
            sys.executable,
            "-S",
            str(SCRIPT),
            str(tmp_path),
            "--format",
            fmt,
            "--target",
            "fabric",
        ]
        run = subprocess.run(cmd, check=True, env=env, capture_output=True, text=True)
        assert not run.stderr
        assert "secret" not in run.stdout
        # Un chemin Windows est échappé en JSON : chercher aussi cette forme.
        assert not any(form in run.stdout for form in (str(tmp_path), json.dumps(str(tmp_path))[1:-1]))
        if fmt == "json":
            result = json.loads(run.stdout)
            assert result["SQLGlot"] == "absent"
            assert result["Mesure"]["Graphe résolu"]["Causes"][m.PLATFORM] == 1
        local = subprocess.check_output([*cmd, "--details"], env=env, text=True)
        secret = str(tmp_path / "secret-file.yaml")
        assert (json.dumps(secret)[1:-1] if fmt == "json" else secret) in local


def test_reference_exposes_only_projected_measures(tmp_path):
    save(tmp_path, page(AGG), "canonical")
    ref = {"type": "kpi_ref", "kpi": "secret-product", "version": 1, "inputs": []}
    for key, columns in [("included", ["secret_sum"]), ("excluded", ["secret_dimension"])]:
        doc = page({**ref, "columns": columns}, metric("secret_sum + 1"))
        doc["data_product"]["id"] = key
        save(tmp_path, doc, key)
    group = m.report([tmp_path], None, False)["Mesure"]["Graphe résolu"]
    assert group["Dans le gabarit"] == 2
    assert group["Combinaisons"] == {m.EXPR: 1}


def test_mixed_platform_join(tmp_path):
    right = {**SOURCE, "id": "n02", "platform": "fabric", "inputs": []}
    join = {
        "type": "join",
        "how": "inner",
        "keys": [["k", "k"]],
        "inputs": {"left": "n01", "right": "n02"},
    }
    save(tmp_path, page(right, join))
    group = m.report([tmp_path], None, False)["Mesure"]["Graphe résolu"]
    assert group["Combinaisons"] == {m.PLATFORM: 1}


@pytest.mark.parametrize(
    "window",
    [
        {"type": "compute", "expr": RANK, "column": "pos"},
        {
            "type": "temporal",
            "operation": "window",
            "target": "pos",
            "function": "row_number",
            "partition_by": ["entity"],
            "order_by": ORDER,
        },
    ],
)
def test_exact_rank_expression(tmp_path, window):
    save(tmp_path, page(window, {"type": "filter", "condition": {"expr": "pos = 3"}}))
    group = m.report([tmp_path], None, False)["Mesure"]["Graphe résolu"]
    assert group["Dans le gabarit"] == 1
