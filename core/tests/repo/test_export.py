"""Contrat de la commande atlas export, dans un espace Git synthétique."""

import csv
import hashlib
import io
import json
import shutil
import subprocess
from datetime import date
from decimal import Decimal
from pathlib import Path

import duckdb
import pytest
import sqlglot
import yaml
from skifer.core.ir import parse_to_ir
from skifer.core.schema_loader import load_schema
from skifer.observability.certification import canonicalize_contract
from workspace_helpers import atlas_env, commit_all, git  # noqa: F401

from skifer_atlas import __version__
from skifer_atlas.cli import main

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "export"
KPI = Path("kpis/revenu-net.yaml")


def read(path):
    return yaml.safe_load(path.read_bytes())


@pytest.fixture
def workspace(tmp_path, monkeypatch, atlas_env):  # noqa: F811
    folder = tmp_path / "espace"
    shutil.copytree(FIXTURE, folder, ignore=shutil.ignore_patterns("contrat-moteur", "contrat-moteur.expected"))
    git(folder, "init", "-q")
    commit_all(folder, "Définition initiale")
    monkeypatch.chdir(folder)
    return folder


def export(out, *args, target="duckdb"):
    return main(["export", "revenu-net", "--construction", "view", "--target", target, "--out", str(out), *args])


def verify(out):
    assert all(b"row_policy" not in content.lower() for content in files(out).values())
    manifest = read(out / "export.yaml")
    model = manifest["models"][0]
    for args in (["atlas", "check-export", str(out)],
                 ["semantic", "validate", "--schema", str(out / model["model"])]):
        result = subprocess.run(["skifer", *args], check=False, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr + result.stdout
    return manifest


def files(out):
    return {f.relative_to(out): f.read_bytes() for f in out.rglob("*") if f.is_file()}


def write_kpi(identifier, *references, version=1):
    doc = read(FIXTURE / KPI)
    doc["data_product"].update(id=identifier, version=version)
    source, _, output = doc["graph"]["nodes"]
    output.update(group_by=["entite", "jour"], inputs=["n01"])
    nodes = [source]
    if references:
        nodes = [{"id": f"n{i:02}", "type": "kpi_ref", "kpi": kpi, "version": v}
                 for i, (kpi, v) in enumerate(references, 1)]
        output["measures"] = [["revenu_net", "revenu_net", "sum"]]
        if len(nodes) > 1:
            inputs = [node["id"] for node in nodes]
            columns = [{"name": col, "from": dict.fromkeys(inputs, col)} for col in ("entite", "jour", "revenu_net")]
            nodes.append({"id": "n10", "type": "union", "mode": "all", "inputs": inputs, "columns": columns})
            output["inputs"] = ["n10"]
    doc["graph"]["nodes"] = [*nodes, output]
    data = ("# Définition de " + identifier + "\n" + yaml.safe_dump(doc)).replace("\n", "\r\n").encode()
    Path(f"kpis/{identifier}.yaml").write_bytes(data)
    return data


@pytest.mark.parametrize("historical", [False, True], ids=["head", "tag"])
def test_referenced_definition_bytes_and_distinct_paths(workspace, tmp_path, historical):
    Path(".gitattributes").write_text("kpis/*.yaml -text\n", encoding="utf-8")
    ventes = write_kpi("ventes")
    if historical:
        commit_all(workspace, "Première version de ventes")
        git(workspace, "tag", "doc/ventes/v1")
        write_kpi("ventes", version=2)
    root = write_kpi("ventes-v1", ("ventes", 1))
    commit_all(workspace, "ventes-v1 référence ventes v1")
    out = tmp_path / "export"
    args = ["export", "ventes-v1", "--construction", "view", "--target", "duckdb", "--out"]
    assert main([*args, str(out)]) == 0
    manifest = verify(out)
    expected = []
    for kpi, path, data in [("ventes", "kpi/ventes/v1.yaml", ventes), ("ventes-v1", "kpi/ventes-v1.yaml", root)]:
        assert (out / path).read_bytes() == data
        expected.append({"kpi": kpi, "version": 1, "path": path, "sha256": hashlib.sha256(data).hexdigest()})
    assert manifest["provenance"]["definitions"] == expected
    assert [a for a in manifest["artifacts"] if a["role"] == "definition"] == sorted(
        ({"path": d["path"], "role": "definition", "sha256": d["sha256"]} for d in expected),
        key=lambda a: a["path"])
    second = tmp_path / "second"
    assert main([*args, str(second)]) == 0
    assert files(second) == files(out)


def test_transitive_and_shared_definitions(workspace, tmp_path):
    write_kpi("ventes")
    write_kpi("base", ("ventes", 1))
    write_kpi("total", ("base", 1))
    write_kpi("revenu-net", ("total", 1), ("ventes", 1))
    commit_all(workspace, "Référence directe et transitive à ventes")
    out = tmp_path / "export"
    assert export(out) == 0
    definitions = verify(out)["provenance"]["definitions"]
    assert [d["kpi"] for d in definitions] == ["base", "revenu-net", "total", "ventes"]
    for entry in definitions:
        assert (out / entry["path"]).read_bytes() == Path(f"kpis/{entry['kpi']}.yaml").read_bytes()


@pytest.mark.parametrize("conflict", ["revenu-net", "ventes"])
def test_two_versions_refused_before_writing(workspace, tmp_path, capsys, conflict):
    write_kpi(conflict)
    commit_all(workspace, "Première version")
    git(workspace, "tag", f"doc/{conflict}/v1")
    if conflict == "revenu-net":
        write_kpi("revenu-net", ("revenu-net", 1), version=2)
    else:
        write_kpi("ventes", version=2)
        write_kpi("base", ("ventes", 1))
        write_kpi("revenu-net", ("base", 1), ("ventes", 2))
    commit_all(workspace, "Deux versions dans le même graphe")
    out = tmp_path / "nouveau" / "export"
    assert export(out) == 1
    message = capsys.readouterr().err
    assert all(value in message for value in (conflict, "v1", "v2"))
    assert not out.parent.exists()


def test_complete_export_and_duckdb_values(workspace, tmp_path, capsys):
    out = tmp_path / "export"
    out.mkdir()
    assert export(out) == 0
    manifest = verify(out)
    assert manifest["format"] == "atlas-export/v1"
    assert manifest["build"] == {"path": "view", "input_dialect": "duckdb"}
    provenance = manifest["provenance"]
    assert provenance["atlas_commit"] == git(workspace, "rev-parse", "HEAD").strip()
    assert provenance["exporter"] == {"name": "skifer-atlas", "version": __version__}
    assert provenance["components"] == {"sql_engine": {"name": "duckdb", "version": "unpinned"},
                                        "sql_parser": {"name": "sqlglot", "version": sqlglot.__version__}}
    assert (out / "kpi/revenu-net.yaml").read_bytes() == KPI.read_bytes()
    assert read(out / "calendars/mensuel.yaml") == read(Path("calendars/mensuel.yaml"))
    for entry in manifest["artifacts"]:
        data = (out / entry["path"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == entry["sha256"]
    assert len(files(out)) == len(manifest["artifacts"]) + 1 == 6
    model = read(out / "models/revenu_net.yaml")["models"][0]
    assert model["metadata"] == {"delivered_by": "atlas-export/v1", "atlas_manifest": "../export.yaml"}
    assert model["dimensions"] == [{"name": "mois", "sql": "mois", "type": "date", "timezone": "UTC"},
                                   {"name": "entite", "sql": "entite", "type": "string"}]
    assert model["metrics"] == [{"name": "revenu_net", "sql": "revenu_net", "type": "sum", "additivity": "additive"}]
    assert manifest["models"][0]["date_columns"] == [{"relation": "n01", "column": "jour", "timezone": "UTC"}]
    bridge = out / "bridge.yaml"
    report = json.loads(subprocess.check_output([
        "skifer", "capabilities", str(bridge), "--target", "duckdb", "--action", "compile", "--json"]))
    assert report["ok"]
    assert read(bridge)["data_product"] == {"id": "revenu-net", "version": "1.0.0", "owner": "exemple"}
    assert read(bridge)["contract"]["grain"] == ["mois", "entite"]
    assert manifest["targets"][0]["capabilities"] == {
        key: status["kind"] for key, status in report["capabilities"].items()}
    assert read(out / "bridge.yaml")["contract"]["completeness"] == {
        "entity_column": "entite", "period_column": "mois", "expected_entities": ["A", "B"]}

    capsys.readouterr()
    assert main(["run", str(KPI), "--data", "."]) == 0
    result = list(csv.reader(io.StringIO(capsys.readouterr().out)))
    with duckdb.connect() as conn:
        conn.execute("CREATE TABLE ventes AS SELECT * FROM read_csv_auto('main.ventes.csv')")
        conn.execute("INSERT INTO ventes VALUES ('C', '2026-01-03', 43)")
        conn.execute((out / "views/revenu_net.sql").read_text(encoding="utf-8"))
        cursor = conn.execute(report["sql"] + " ORDER BY entite")
        assert [c[0] for c in cursor.description] == result[0]
        rows = [list(map(str, row)) for row in cursor.fetchall()]
        assert rows == sorted(result[1:]) == [["2026-01-01", "A", "5"], ["2026-01-01", "B", "7"]]

    second = tmp_path / "second"
    assert export(second) == 0
    verify(second)
    assert files(second) == files(out)


def test_bridge_data_product_certification(workspace, tmp_path):
    doc = read(KPI)
    doc["data_product"].update(version=12, owner="finance", description="Revenu après déductions.")
    KPI.write_text(yaml.safe_dump(doc), encoding="utf-8")
    commit_all(workspace, "Revenu net en version 12")
    out = tmp_path / "export"
    assert export(out) == 0
    bridge = out / "bridge.yaml"
    assert read(bridge)["data_product"] == {
        "id": "revenu-net", "version": "12.0.0", "owner": "finance", "description": "Revenu après déductions."}
    contract = canonicalize_contract(parse_to_ir(load_schema(bridge)))
    assert (contract.data_product_id, contract.contract_version, contract.owner) == ("revenu-net", "12.0.0", "finance")


def test_subset_and_workspace_order(workspace, tmp_path):
    meta = read(Path("atlas.yaml"))
    meta["entities"][1]["perimeter"] = ["entite:in:B,C"]
    Path("atlas.yaml").write_text(yaml.safe_dump(meta), encoding="utf-8")
    commit_all(workspace, "Deux valeurs dans le second périmètre")
    for number, (selection, expected) in enumerate((
        ("entite-b", ["B", "C"]), ("entite-b,entite-a", ["A", "B", "C"]),
    )):
        out = tmp_path / str(number)
        assert export(out, "--entities", selection, "--schema", "calcul") == 0
        manifest = verify(out)
        assert [m["id"] for m in manifest["scope"]["expected_entities"]] == expected
        assert manifest["models"][0]["relation"] == "calcul.atlas_revenu_net"
        with duckdb.connect() as conn:
            conn.execute("CREATE SCHEMA calcul")
            conn.execute("CREATE TABLE ventes AS SELECT * FROM read_csv_auto('main.ventes.csv')")
            conn.execute((out / "views/revenu_net.sql").read_text(encoding="utf-8"))
            assert conn.sql("SELECT entite FROM calcul.atlas_revenu_net ORDER BY entite").fetchall() == [
                (member,) for member in expected if member != "C"]


@pytest.mark.parametrize(("change", "message"), [
    ("metrics", "revenu_net"), ("completeness", "completeness"), ("currency", "revenu_net"),
    ("entity_column", "entity_column"), ("unknown_column", "entity_column"),
    ("no_period", "dimension de temps"), ("two_periods", "dimension de temps"),
    ("calendar_key", "calendar.key"), ("source", "n01"), ("deduplicate", "n04"),
    ("window", "rang k"), ("contract", "R9"), ("timezone", "n01.jour"),
    ("semantic", "revenu_net"), ("conversion", "R10"),
])
def test_definition_refusals(workspace, tmp_path, capsys, change, message):
    doc = read(KPI)
    source, period, output = doc["graph"]["nodes"]
    if change in ("metrics", "completeness", "entity_column"):
        del doc[change]
    elif change == "currency":
        del doc["semantics"]["currency"]
    elif change == "unknown_column":
        doc["entity_column"] = "jour"
    elif change == "no_period":
        output["group_by"] = ["entite"]
    elif change == "two_periods":
        output["group_by"].append("jour")
    elif change == "calendar_key":
        doc["semantics"]["calendar"]["key"] = "non-sql"
    elif change == "source":
        source["platform"] = "snowflake"
    elif change in ("deduplicate", "window"):
        node = ({"type": "deduplicate", "keys": ["entite"], "keep": {"order_by": [["jour", "asc"]]}}
                if change == "deduplicate" else
                {"type": "compute", "column": "rang", "expr": "RANK() OVER (PARTITION BY entite ORDER BY jour)"})
        doc["graph"]["nodes"].insert(1, dict(node, id="n04", inputs=["n01"]))
        period["inputs"] = ["n04"]
    elif change == "contract":
        doc["metrics"][0].update(additivity="non_additive", multi_entity="combine_results")
    elif change == "semantic":
        doc["metrics"][0].update(additivity="semi_additive", non_additive_dimensions=["revenu_net"])
    elif change == "conversion":
        doc["metrics"][0]["currency_conversion"] = {
            "to": "USD", "rate_relation": "main.taux", "rate_date": "period_end"}
    elif change == "timezone":
        source["columns"][1]["timezone"] = "Europe/Paris"
    KPI.write_text(yaml.safe_dump(doc), encoding="utf-8")
    commit_all(workspace, "Définition à refuser")
    out = tmp_path / "refus"
    assert export(out) == 1
    assert message in capsys.readouterr().err
    assert not out.exists()
    if change == "unknown_column":
        assert main(["check", str(KPI)]) == 1
        assert "invalid_entity_column" in capsys.readouterr().out


@pytest.mark.parametrize("perimeter", [None, ["jour:equals:A"], ["entite:in:A,B"],
                                       ["entite:equals:B", "entite:equals:C"], ["entite:like:B"]])
def test_invalid_workspace_perimeter(workspace, tmp_path, capsys, perimeter):
    meta = read(Path("atlas.yaml"))
    meta["entities"][1]["perimeter"] = perimeter
    Path("atlas.yaml").write_text(yaml.safe_dump(meta), encoding="utf-8")
    commit_all(workspace, "Périmètre incorrect")
    out = tmp_path / "refus"
    assert export(out) == 1
    assert "entite-b" in capsys.readouterr().err
    assert not out.exists()


def test_target_usage_and_output_refusals(workspace, tmp_path, capsys):
    out = tmp_path / "refus"
    assert export(out, target="bigquery") == 1
    assert "bigquery" in capsys.readouterr().err
    assert export(out, "--entities", "inconnue") == 1
    assert "inconnue" in capsys.readouterr().err
    assert not out.exists()
    with pytest.raises(SystemExit) as exc:
        main(["export", "revenu-net", "--out", str(out)])
    assert exc.value.code == 2
    out.mkdir()
    (out / "existant").touch()
    assert export(out) == 1
    assert "--out" in capsys.readouterr().err
    assert files(out) == {Path("existant"): b""}


@pytest.mark.parametrize("kind", ["untracked", "modified", "staged"])
def test_dirty_workspace_refused(workspace, tmp_path, capsys, kind):
    if kind == "untracked":
        Path("nouveau").touch()
    else:
        KPI.write_bytes(KPI.read_bytes() + b"\n")
        if kind == "staged":
            git(workspace, "add", str(KPI))
    out = tmp_path / "refus"
    assert export(out) == 1
    assert "Git non propre" in capsys.readouterr().err
    assert not out.exists()


@pytest.mark.parametrize("target", ["duckdb", "databricks", "snowflake", "fabric"])
def test_targets_and_output_measure_order(workspace, tmp_path, target):
    doc = read(KPI)
    source, _, output = doc["graph"]["nodes"]
    source["platform"] = target
    del doc["semantics"]["currency"]
    # Le group_by et les mesures de sortie dictent l'ordre des membres du modèle.
    output["group_by"].reverse()
    output["measures"].append(["*", "ventes", "count"])
    doc["metrics"] = [
        {"name": "ventes", "unit": "count", "additivity": "additive", "multi_entity": "union_rows"},
        {"name": "revenu_net", "unit": "quantity", "additivity": "semi_additive",
         "non_additive_dimensions": ["mois"], "multi_entity": "combine_results"},
    ]
    KPI.write_text(yaml.safe_dump(doc), encoding="utf-8")
    commit_all(workspace, "Deux mesures sur la plateforme cible")
    out = tmp_path / "export"
    assert export(out, target=target) == 0
    manifest = verify(out)
    assert [m["name"] for m in manifest["models"][0]["metrics"]] == ["revenu_net", "ventes"]
    assert manifest["models"][0]["metrics"][0] == doc["metrics"][1]
    model = read(out / "models/revenu_net.yaml")["models"][0]
    assert [d["name"] for d in model["dimensions"]] == ["entite", "mois"]
    assert model["metrics"][0]["non_additive_dimensions"] == ["mois"]
    assert all("currency" not in m for m in manifest["scope"]["expected_entities"])


def test_referenced_source_is_checked_at_requested_version(workspace, tmp_path, capsys):
    document = read(KPI)
    base = read(KPI)
    base["data_product"]["id"] = "base-ventes"
    base["graph"]["nodes"][0]["platform"] = "snowflake"
    path = Path("kpis/base-ventes.yaml")
    path.write_text(yaml.safe_dump(base), encoding="utf-8")
    commit_all(workspace, "Source Snowflake dans la version référencée")
    git(workspace, "tag", "doc/base-ventes/v1")
    base["data_product"]["version"] = 2
    base["graph"]["nodes"][0]["platform"] = "duckdb"
    path.write_text(yaml.safe_dump(base), encoding="utf-8")
    output = document["graph"]["nodes"].pop()
    output.update(inputs=["n01"], measures=[["revenu_net", "revenu_net", "sum"]])
    document["graph"]["nodes"] = [{"id": "n01", "type": "kpi_ref", "kpi": "base-ventes", "version": 1}, output]
    KPI.write_text(yaml.safe_dump(document), encoding="utf-8")
    commit_all(workspace, "Le KPI référence la première version")
    out = tmp_path / "export"
    assert export(out) == 1
    assert "main.ventes" in capsys.readouterr().err
    assert not out.exists()


def test_date_without_temporal_node_and_historical_calendar(workspace, tmp_path):
    doc = read(KPI)
    source, _, output = doc["graph"]["nodes"]
    output.update(inputs=["n01"], group_by=["entite", "jour"])
    doc["graph"]["nodes"] = [source, output]
    KPI.write_text(yaml.safe_dump(doc), encoding="utf-8")
    Path("calendars/mensuel.yaml").write_text(
        'key: mensuel\nversion: "1"\nperiods:\n'
        '  - {name: janvier, start: 2026-01-01, end: 2026-01-31}\n', encoding="utf-8")
    commit_all(workspace, "Date de source et calendrier historique")
    out = tmp_path / "export"
    assert export(out) == 0
    manifest = verify(out)
    assert manifest["calendars"] == [{"key": "mensuel", "path": "calendars/mensuel.yaml"}]
    assert manifest["models"][0]["date_columns"] == []
    assert read(out / "calendars/mensuel.yaml")["periods"][0]["start"] == "2026-01-01"


def test_declared_day_joins_calendar_and_keeps_source_date(workspace, tmp_path):
    doc = read(KPI)
    doc["graph"]["nodes"][1]["grain"] = "day"
    KPI.write_text(yaml.safe_dump(doc), encoding="utf-8")
    path = Path("calendars/mensuel.yaml")
    calendar = read(path)
    calendar["grains"] = ["day"]
    calendar["periods"] = []
    for day in range(1, 32):
        date = f"2026-01-{day:02d}"
        calendar["periods"].append({"name": f"j{day}", "grain": "day", "value": date, "start": date, "end": date})
    path.write_text(yaml.safe_dump(calendar), encoding="utf-8")
    commit_all(workspace, "Périodes journalières déclarées")
    out = tmp_path / "export"
    assert export(out) == 0
    manifest = verify(out)
    assert manifest["calendars"][0]["requested_grain"] == "day"
    with duckdb.connect() as conn:
        conn.execute("CREATE TABLE ventes AS SELECT * FROM read_csv_auto('main.ventes.csv')")
        conn.execute((out / "views/revenu_net.sql").read_text(encoding="utf-8"))
        assert conn.sql("SELECT mois, entite, revenu_net FROM main.atlas_revenu_net ORDER BY 1, 2").fetchall() == (
            conn.sql("SELECT jour, entite, SUM(montant) FROM ventes GROUP BY 1, 2 ORDER BY 1, 2").fetchall())


def test_contrat_moteur_reference_bytes(tmp_path, monkeypatch, atlas_env):  # noqa: F811
    folder = tmp_path / "espace"
    shutil.copytree(FIXTURE / "contrat-moteur", folder)
    git(folder, "init", "-q")
    commit = commit_all(folder, "Espace miroir du contrat moteur")
    monkeypatch.chdir(folder)
    out = tmp_path / "export"
    assert export(out, "--schema", "main") == 0

    reference = FIXTURE / "contrat-moteur.expected"
    reference_commit = verify(reference)["provenance"]["atlas_commit"]
    assert read(out / "export.yaml")["provenance"]["atlas_commit"] == commit
    actual = files(out)
    manifest = Path("export.yaml")
    commit_line = f"  atlas_commit: {commit}\n".encode()
    assert actual[manifest].count(commit_line) == 1
    actual[manifest] = actual[manifest].replace(commit_line, f"  atlas_commit: {reference_commit}\n".encode())
    assert actual == files(reference)
    assert hashlib.sha256(b"".join(actual[p] for p in sorted(actual))).hexdigest() == (
        "dbbca655a8fc6aa152746fc00c3e3170d1cc7bd402e6e801cc76e78b40ef232e")


def test_contrat_moteur_duckdb_values():
    reference = FIXTURE / "contrat-moteur.expected"
    with duckdb.connect() as conn:
        # Données synthétiques de tests/test_atlas_contract.py (fixture atlas_runtime de Skifer).
        conn.execute("""
            CREATE TABLE fact_facturation (
                facture_id VARCHAR, entite VARCHAR, statut VARCHAR, date_facture DATE,
                montant_ttc DECIMAL(12,2), montant_taxes DECIMAL(12,2), avoirs DECIMAL(12,2)
            );
            INSERT INTO fact_facturation VALUES
                ('1', 'A', 'validée', '2025-12-26', 120, 20, 10),
                ('2', 'A', 'validée', '2026-01-20', 60, 10, 0),
                ('3', 'A', 'validée', '2026-01-26', 100, 20, 5),
                ('4', 'B', 'validée', '2026-01-15', 240, 40, 20),
                ('5', 'A', 'annulée', '2026-01-10', 1000, 0, 0),
                ('6', 'A', NULL, '2026-01-10', 200, 0, 0);
            CREATE TABLE periodes_fiscales (
                entite VARCHAR, mois_fiscal DATE, date_debut DATE, date_fin DATE
            );
            INSERT INTO periodes_fiscales VALUES
                ('A', '2026-01-01', '2025-12-26', '2026-01-26'),
                ('A', '2026-02-01', '2026-01-26', '2026-02-26'),
                ('B', '2026-01-01', '2025-12-26', '2026-01-26'),
                ('B', '2026-02-01', '2026-01-26', '2026-02-26');
            CREATE TABLE referentiel_entites (
                entite VARCHAR PRIMARY KEY, segment VARCHAR
            );
            INSERT INTO referentiel_entites VALUES ('A', 'Nord'), ('B', 'Sud');
            CREATE TABLE snapshots_effectifs (
                entite VARCHAR, mois_snapshot DATE, effectif INTEGER,
                PRIMARY KEY (entite, mois_snapshot)
            );
            INSERT INTO snapshots_effectifs VALUES
                ('A', '2026-01-01', 8), ('B', '2026-01-01', 18),
                ('A', '2026-02-01', 10), ('B', '2026-02-01', 20);
        """)
        conn.execute((reference / "views/revenu_net.sql").read_text(encoding="utf-8"))
        assert conn.sql("SELECT * FROM main.atlas_revenu_net ORDER BY mois_fiscal, entite").fetchall() == [
            (date(2026, 1, 1), "A", Decimal("140.00")),
            (date(2026, 1, 1), "B", Decimal("180.00")),
            (date(2026, 2, 1), "A", Decimal("75.00")),
        ]


def test_variant_views_match_compare(tmp_path, monkeypatch, capsys, atlas_env):  # noqa: F811
    folder = tmp_path / "nordis"
    shutil.copytree(FIXTURE.parents[3] / "examples/espace-nordis", folder)
    monkeypatch.chdir(folder)
    canonical = read(KPI)
    for node in canonical["graph"]["nodes"]:
        if node["type"] == "source":
            node.update(platform="duckdb", table="main." + node["table"].split(".")[-1])
    KPI.write_text(yaml.safe_dump(canonical))
    path = Path("variants/revenu-net/nordis-es.yaml")
    spanish = read(path)
    # Recette au calendrier Europe/Paris sur la date de facture, avec un seul nœud temporal (R4, R11).
    source, closed, _, period, aggregate = spanish["graph"]["nodes"]
    source.update(platform="duckdb", table="main.facturas")
    next(col for col in source["columns"] if col["name"] == "fecha_factura")["timezone"] = "Europe/Paris"
    # La ligne ZZ du même jour fausserait même la cellule ES avec un filtrage après le premier agrégat.
    daily = {"id": "n03", "type": "aggregate", "inputs": [closed["id"]], "group_by": ["fecha_factura"],
             "measures": [["importe_neto", "net_du_jour", "sum"], ["sociedad", "sociedad", "min"]]}
    period.update(inputs=[daily["id"]], column="fecha_factura")
    aggregate["measures"][0][0] = "net_du_jour"
    spanish["graph"]["nodes"] = [source, closed, daily, period, aggregate]
    path.write_text(yaml.safe_dump(spanish))
    git(folder, "init", "-q")
    commit_all(folder, "Deux déclinaisons sur DuckDB")

    data = tmp_path / "donnees"
    data.mkdir()
    original = FIXTURE.parent / "compare/revenu-net"
    for src, table in [("nordis-de/gold.finance.fact_facturation", "fact_facturation"),
                       ("nordis-es/gold.finance.dim_date", "dim_date"),
                       ("nordis-es/FINANZAS.PUBLIC.FACTURAS", "facturas")]:
        rows = (original / f"{src}.csv").read_text(encoding="utf-8").splitlines()
        if table != "dim_date":
            rows.append(rows[1].replace(",ES,", ",ZZ,").replace(",DE,", ",ZZ,"))
        (data / f"main.{table}.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")

    assert main(["compare", ".", "revenu-net", "--variants", "nordis-de,nordis-es",
                 "--by", "mois_fiscal,entite", "--duckdb-data", str(data), "--format", "json"]) == 2
    comparison = json.loads(capsys.readouterr().out)
    assert comparison["status"] == "done"
    with duckdb.connect() as conn:
        for path in data.glob("*.csv"):
            conn.execute(f"CREATE TABLE {path.stem} AS SELECT * FROM read_csv_auto(?)", [str(path)])
        for result in comparison["results"]:
            entity = result["entity"]
            out = tmp_path / entity
            assert export(out, "--variant", entity) == 0
            manifest = verify(out)
            column, members, total = (("entite", ["DE", "AT"], 43415990) if entity == "nordis-de"
                                      else ("sociedad", ["ES"], 16335000))
            scope = manifest["scope"]
            assert scope["entity_dimension"] == column
            assert scope["application"] == "view_before_aggregation"
            assert [member["id"] for member in scope["expected_entities"]] == members
            model = manifest["models"][0]
            assert model["kpi"] == f"revenu-net--{entity}"
            definitions = {d["kpi"]: d for d in manifest["provenance"]["definitions"]}
            assert (out / definitions["revenu-net"]["path"]).read_bytes() == KPI.read_bytes()
            assert read(out / definitions[model["kpi"]]["path"])["data_product"]["id"] == model["kpi"]
            variant = Path("variants/revenu-net") / f"{entity}.yaml"
            assert (out / variant).read_bytes() == variant.read_bytes()
            sql = (out / model["view"]).read_text(encoding="utf-8")
            first = next(cte for cte in sqlglot.parse_one(sql, dialect="duckdb").find_all(sqlglot.exp.CTE)
                         if cte.alias == "n01")
            predicate = first.this.args["where"]
            assert {col.name for col in predicate.find_all(sqlglot.exp.Column)} == {column}
            assert [value.this for value in predicate.find_all(sqlglot.exp.Literal)] == members
            conn.execute(sql)
            actual = conn.sql(f"SELECT mois_fiscal, {column}, revenu_net FROM {model['relation']}").fetchall()
            expected = [(c["dims"]["mois_fiscal"], c["dims"]["entite"], c["variant_value"])
                        for c in result["cells"] if c["variant_value"] is not None]
            assert sorted((day.isoformat(), member, amount) for day, member, amount in actual) == sorted(expected)
            assert sum(amount for _, _, amount in actual) == total
        assert {r[0] for r in conn.sql("SHOW TABLES").fetchall()} >= {
            "atlas_revenu_net__nordis_de", "atlas_revenu_net__nordis_es"}


@pytest.mark.parametrize(("mutation", "message"), [
    ("absente", "entite-a.yaml"), ("hors", "hors du périmètre"), ("version", "v2"),
    ("identite", "entite-a"), ("sans_perimetre", "entite-a"), ("operateur", "entite-a"),
    ("rattachement", "entite-a"),
])
def test_variant_refused_without_delivery(workspace, tmp_path, capsys, mutation, message):
    variant = {"schema_version": 1, "kind": "variant", "mode": "override", "entity": "entite-a",
               "variant_of": {"id": "revenu-net", "version": 2 if mutation == "version" else 1},
               "data_product": {"id": "revenu-net--entite-a", "owner": "finance", "version": 1},
               "justification": "Calcul local", "overrides": [{"node": "semantics.currency",
                                                              "value": "EUR", "justification": "Devise locale"}]}
    if mutation == "identite":
        variant["entity"] = "entite-b"
    if mutation != "absente":
        path = Path("variants/revenu-net/entite-a.yaml")
        path.parent.mkdir(parents=True)
        path.write_text(yaml.safe_dump(variant))
    if mutation in ("sans_perimetre", "operateur"):
        meta = read(Path("atlas.yaml"))
        meta["entities"][0]["perimeter"] = [] if mutation == "sans_perimetre" else ["entite:like:A"]
        Path("atlas.yaml").write_text(yaml.safe_dump(meta))
    if mutation != "absente":
        commit_all(workspace, "Mutation à refuser")
    out = tmp_path / "absent/export"
    args = ["--entities", "entite-b"] if mutation == "hors" else []
    assert export(out, "--variant", "entite-a", *args) == 1
    assert message in capsys.readouterr().err
    assert not out.parent.exists()


def test_export_refuses_a_graph_that_atlas_check_rejects(workspace, tmp_path, capsys, monkeypatch):
    # L'export contrôle le graphe résolu, références chargées, comme `atlas check`.
    # Le contrôle est sur le chemin commun au canonique et aux déclinaisons.
    from skifer_atlas import export as module
    from skifer_atlas.model.errors import Issue

    seen = []

    def rejected(document, library=None):
        seen.append((document.data_product.id, library is not None))
        return [Issue("/graph", "n01", "unknown_metric_measure", "Mesure inconnue.")]

    monkeypatch.setattr(module, "check_document", rejected)
    out = tmp_path / "absent/export"
    assert export(out) == 1
    assert "Mesure inconnue." in capsys.readouterr().err
    assert seen == [("revenu-net", True)]
    assert not out.parent.exists()
