import json
import os
import subprocess
import sys
from pathlib import Path

import jsonschema
import pytest
from conftest import DOCUMENTS, FIXTURES

ATLAS = Path(sys.executable).with_name("atlas")
INVALID = sorted((FIXTURES / "documents-invalid").glob("*.yaml"))


def run(*args):
    return subprocess.run([str(ATLAS), *map(str, args)], capture_output=True, text=True, encoding="utf-8", check=False)


def test_valid_documents_exit_zero():
    result = run("validate", *DOCUMENTS)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.count(": valide") == len(DOCUMENTS)


def test_each_invalid_document_exits_one():
    assert len(INVALID) >= 3
    for path in INVALID:
        assert run("validate", path).returncode == 1, path.name


def test_json_output_lists_errors_in_the_documented_format():
    result = run("validate", "--format", "json", DOCUMENTS[0], *INVALID)
    assert result.returncode == 1
    reports = json.loads(result.stdout)
    assert [report["valid"] for report in reports] == [True] + [False] * len(INVALID)
    for report in reports[1:]:
        assert report["errors"]
        for error in report["errors"]:
            assert set(error) == {"path", "node_id", "code", "message", "severity"}


def test_missing_file_is_reported():
    result = run("validate", "--format", "json", "absent.yaml")
    assert result.returncode == 1
    assert json.loads(result.stdout)[0]["errors"][0]["code"] == "unreadable_file"


def test_schema_command_prints_the_schema():
    result = run("schema")
    assert result.returncode == 0
    assert json.loads(result.stdout)["title"].startswith("Document Skifer Atlas")


DOCS = FIXTURES / "documents"
CANONICAL = DOCS / "revenu-net.yaml"
DE = DOCS / "revenu-net--nordis-de.yaml"
ES = DOCS / "revenu-net--nordis-es.yaml"


def test_check_corpus_with_the_canonical():
    result = run("check", "--with", CANONICAL, *DOCUMENTS)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "nordis-de.yaml : 0 erreur(s), 1 avertissement(s), 1 info(s)" in result.stdout
    assert "surcharge     n02 (hors points)" in result.stdout
    assert "surcharge     n03 (point déclaré)" in result.stdout
    assert "[undeclared_override]" in result.stdout
    assert "[missing_metric]" in result.stdout


def test_check_variant_without_its_canonical():
    result = run("check", "--format", "json", DE)
    assert result.returncode == 1
    [report] = json.loads(result.stdout)
    assert [issue["code"] for issue in report["issues"]] == ["missing_canonical"]


def test_check_json_lists_overrides():
    [report] = json.loads(run("check", "--format", "json", "--with", CANONICAL, DE).stdout)
    assert report["valid"] is True
    assert [(o["node"], o["classification"]) for o in report["overrides"]] == [
        ("n02", "undeclared"), ("n03", "declared"),
    ]


def test_check_reports_graph_errors(tmp_path):
    broken = tmp_path / "revenu-net.yaml"
    broken.write_text(CANONICAL.read_text(encoding="utf-8").replace(
        "montant_ttc - montant_taxes - avoirs", "montant_ttc - montant_taxe - avoirs"
    ), encoding="utf-8")
    result = run("check", broken)
    assert result.returncode == 1
    assert "(n03) [unknown_column]" in result.stdout
    assert "Voulez-vous dire : montant_taxes, montant_ttc ?" in result.stdout


def test_resolve_writes_the_resolved_kpi(tmp_path):
    out = tmp_path / "de.yaml"
    result = run("resolve", DE, CANONICAL, "--out", out)
    assert result.returncode == 0, result.stderr
    assert "n02 : undeclared" in result.stderr and "n03 : declared" in result.stderr
    text = out.read_text(encoding="utf-8")
    assert "expr: montant_ttc / 1.19 - avoirs" in text
    assert run("check", out).returncode == 0


def test_resolve_reports_an_invalid_variant(tmp_path):
    broken = tmp_path / "variant.yaml"
    broken.write_text("kind: variant\ninvalid: [\n", encoding="utf-8")
    result = run("resolve", broken, CANONICAL)
    assert result.returncode == 1
    assert "[invalid_yaml]" in result.stderr
    assert "Traceback" not in result.stderr


def test_resolve_reports_a_non_variant():
    result = run("resolve", CANONICAL, CANONICAL)
    assert result.returncode == 1
    assert "doit être une variante" in result.stderr
    assert "Traceback" not in result.stderr


def test_resolve_reports_an_invalid_canonical(tmp_path):
    broken = tmp_path / "canonical.yaml"
    broken.write_text("kind: kpi\ninvalid: [\n", encoding="utf-8")
    result = run("resolve", DE, broken)
    assert result.returncode == 1
    assert "[invalid_yaml]" in result.stderr
    assert "Traceback" not in result.stderr


def test_normalize_prints_the_normalized_form():
    result = run("normalize", CANONICAL)
    assert result.returncode == 0
    assert result.stdout.startswith("normalization: atlas1\n")
    assert "type: filter_set" in result.stdout
    assert "label:" not in result.stdout and "owner:" not in result.stdout


def test_fingerprint_refuses_a_document_without_graph():
    result = run("fingerprint", DOCS / "commande.yaml")
    assert result.returncode == 1
    assert "[missing_field]" in result.stderr


def test_fingerprint_is_stable_under_different_hash_seeds():
    outputs = set()
    for seed in ("0", "7", "123456"):
        env = {**os.environ, "PYTHONHASHSEED": seed}
        result = subprocess.run(
            [str(ATLAS), "fingerprint", "--with", str(CANONICAL), str(CANONICAL), str(DE),
             str(ES)],
            capture_output=True, text=True, encoding="utf-8", check=False, env=env,
        )
        assert result.returncode == 0, result.stderr
        outputs.add(result.stdout)
    [output] = outputs
    prints = [line.split()[0] for line in output.splitlines()]
    assert len(set(prints)) == 3
    assert all(p.startswith("sha256:atlas1:") for p in prints)


# --- diff (plan 0003) ---

GOLDEN = FIXTURES / "diff"


@pytest.mark.parametrize("variant", ["revenu-net--nordis-de", "revenu-net--nordis-es"])
def test_diff_golden_reports(variant):
    result = run("diff", CANONICAL, DOCS / f"{variant}.yaml", "--format", "json")
    assert result.returncode == 3, result.stderr
    golden = GOLDEN / f"{variant}.json"
    if os.environ.get("ATLAS_UPDATE_GOLDEN"):
        golden.write_text(result.stdout, encoding="utf-8")
    assert result.stdout == golden.read_text(encoding="utf-8")
    second = run("diff", CANONICAL, DOCS / f"{variant}.yaml", "--format", "json")
    assert second.stdout == result.stdout


def test_diff_reports_match_the_published_schema():
    schema = json.loads((Path(__file__).parents[2] / "schemas" / "diff-report.v1.schema.json")
                        .read_text(encoding="utf-8"))
    assert run("schema", "--kind", "diff").stdout == json.dumps(
        schema, indent=2, ensure_ascii=False) + "\n"
    for golden in sorted(GOLDEN.glob("*.json")):
        jsonschema.validate(json.loads(golden.read_text(encoding="utf-8")), schema)


def test_diff_relation_is_deduced():
    de = json.loads(run("diff", CANONICAL, DE, "--format", "json").stdout)
    es = json.loads(run("diff", CANONICAL, ES, "--format", "json").stdout)
    free = json.loads(run("diff", DE, ES, "--canonical", CANONICAL, "--format", "json").stdout)
    assert (de["relation"], es["relation"], free["relation"]) == (
        "override", "from_scratch", "free",
    )


def test_diff_exit_codes(tmp_path):
    assert run("diff", CANONICAL, CANONICAL).returncode == 0
    relabelled = tmp_path / "revenu-net.yaml"
    relabelled.write_text(CANONICAL.read_text(encoding="utf-8").replace(
        "label: Mois fiscal", "label: Mois de l'exercice"), encoding="utf-8")
    result = run("diff", CANONICAL, relabelled)
    assert result.returncode == 2, result.stdout
    assert "cosmétique · info" in result.stdout
    assert run("diff", CANONICAL, DE).returncode == 3
    assert run("diff", CANONICAL, "absent.yaml").returncode == 1
    missing = run("diff", DE, ES)
    assert missing.returncode == 1 and "[missing_canonical]" in missing.stderr


def test_cli_emits_utf8_when_environment_requests_ascii(tmp_path):
    import os

    result = subprocess.run([str(ATLAS), "diff", str(CANONICAL), str(CANONICAL)],
                            capture_output=True, check=False,
                            env=os.environ | {"PYTHONIOENCODING": "ascii"})
    assert result.returncode == 0, result.stderr.decode("utf-8")
    assert "→" in result.stdout.decode("utf-8")


@pytest.mark.parametrize(("expr", "validate_code", "check_code", "issue"), [
    ("if total > 100:\n    palier = 1\nelse:\n    palier = 0", 1, 1, "invalid_value"),
    ("DROP TABLE ventes", 1, 1, "invalid_value"),
    ("CASE WHEN total > 100 THEN 1 ELSE 0 END", 0, 0, None),
    ("palier_inconnu", 0, 1, "unknown_column"),
])
def test_expression_validation_and_check(tmp_path, expr, validate_code, check_code, issue):
    import yaml

    document = yaml.safe_load(CANONICAL.read_text(encoding="utf-8"))
    document["variation_points"] = []
    document["graph"] = {"nodes": [
        {"id": "n01", "type": "source", "platform": "databricks", "table": "demo.ventes",
         "owner": "claire.m", "columns": [{"name": "client", "type": "string"},
                                          {"name": "montant", "type": "decimal"}]},
        {"id": "n02", "type": "aggregate", "inputs": ["n01"], "group_by": ["client"],
         "measures": [["montant", "total", "sum"]]},
        {"id": "n03", "type": "compute", "inputs": ["n02"], "column": "palier",
         "column_type": "decimal", "expr": expr},
    ], "output": "n03"}
    path = tmp_path / "kpi.yaml"
    path.write_text(yaml.safe_dump(document, allow_unicode=True), encoding="utf-8")
    for command, expected in [("validate", validate_code), ("check", check_code)]:
        result = run(command, path)
        assert result.returncode == expected, result.stdout + result.stderr
        if expected:
            assert f"[{issue}]" in result.stdout + result.stderr
