"""Recette 0053 des définitions Nordis, du dossier livré à la requête."""
import shutil
import subprocess
from contextlib import closing
from copy import deepcopy
from datetime import date
from pathlib import Path
from uuid import uuid4

import pytest
import yaml
from skifer.core.ir import parse_to_ir
from skifer.core.schema_loader import load_schema
from skifer.core.sql_compiler import compile_select
from skifer.observability.certified_publisher import publish_certified
from skifer.semantic.resolver import SemanticQuery
from skifer.semantic.semantic import SemanticEngine
from skifer_duckdb import DuckDBConnector
from skifer_duckdb.certified_publication import DuckDBCertifiedPublisher
from workspace_helpers import atlas_env, commit_all, git  # noqa: F401

from skifer_atlas.cli import main

DEMO = Path(__file__).resolve().parents[3] / "examples/espace-nordis"


@pytest.fixture
def nordis(tmp_path, monkeypatch, atlas_env):  # noqa: F811
    folder = tmp_path / "nordis"
    shutil.copytree(DEMO, folder)
    git(folder, "init", "-q")
    commit_all(folder, "Nordis")
    monkeypatch.chdir(folder)
    return folder


def read(path):
    return yaml.safe_load(path.read_bytes())


def export(folder, kpi, target, *options):
    assert main(["export", kpi, "--target", target, "--out", str(folder), *options]) == 0
    return read(folder / "export.yaml")


@pytest.mark.parametrize("kpi,target", [
    ("revenu-net", "databricks"), ("marge-brute", "databricks"),
    ("panier-moyen", "databricks"), ("taux-de-service", "snowflake"),
])
def test_nordis_pipeline(nordis, tmp_path, kpi, target):
    out = tmp_path / kpi
    manifest = export(out, kpi, target)
    assert manifest["build"] == {"path": "pipeline"}
    model, = manifest["models"]
    assert "view" not in model
    for cmd in (["atlas", "check-export", str(out)], ["semantic", "validate", "--schema", str(out / model["model"])]):
        result = subprocess.run(["skifer", *cmd], check=False, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr + result.stdout
    for artifact in manifest["artifacts"]:
        path = out / artifact["path"]
        assert artifact["role"] != "view"
        assert b"row_policy" not in path.read_bytes().lower()
        if artifact["role"] == "pipeline":
            load_schema(path, allow_raw_sql=False)
    pipeline = read(out / model["pipeline"])
    if kpi in ("marge-brute", "panier-moyen"):
        upstream, preparation = pipeline["tables"]
        assert upstream["name"] == "main.atlas_revenu_net"
        assert upstream["depends_on"] == {"data_product": "revenu-net", "version": "4.0.0"}
        prep = read(out / (preparation["name"].split(".")[-1] + ".yaml"))
        assert prep["aggregate"]["group_by"] == ["mois_fiscal", "entite"]
        assert pipeline["join"][0]["keys"] == [["mois_fiscal", "mois_fiscal"], ["entite", "entite"]]
    if kpi == "taux-de-service":
        assert manifest["calendars"] == []
        assert pipeline["calendar_period"] == [{"column": "date_promise", "calendar": "civil",
                                                "grain": "month", "target": "mois"}]
    if kpi != "revenu-net":
        delivered = read(out / model["model"])["models"][0]["metrics"][-1]
        assert delivered["type"] == "derived"
        assert delivered["expr"] == model["metrics"][-1]["expr"]


@pytest.mark.parametrize("publication", [False, True], ids=["calcul", "publication"])
def test_revenue_matches_view(nordis, tmp_path, publication):
    path = nordis / "kpis/revenu-net.yaml"
    document = read(path)
    for node in document["graph"]["nodes"]:
        if node["type"] == "source":
            node.update(platform="duckdb", table="main." + node["table"].split(".")[-1])
    path.write_text(yaml.safe_dump(document))
    commit_all(nordis, "Sources DuckDB de même schéma")
    out = tmp_path / "pipeline"
    options = ["--entities", "nordis-fr,nordis-es"]
    model, = export(out, "revenu-net", "duckdb", *options)["models"]
    view = tmp_path / "view"
    other, = export(view, "revenu-net", "duckdb", "--construction", "view", "--schema", "temoin", *options)["models"]
    with DuckDBConnector(str(tmp_path / "recette.db")) as connector:
        con = connector.connection
        con.execute("""
            CREATE TABLE fact_facturation(facture_id VARCHAR, commande_id VARCHAR, entite VARCHAR,
                statut VARCHAR, date_facture DATE, montant_ttc INTEGER, montant_taxes INTEGER, avoirs INTEGER);
            INSERT INTO fact_facturation VALUES
                ('1','a','FR','validée','2026-01-15',120,20,10),
                ('2','b','FR','validée','2026-01-15',65,10,5),
                ('3','c','ES','validée','2026-01-15',100,20,10),
                ('4','d','FR','validée','2026-01-31',45,10,0),
                ('5','e','FR','annulée','2026-01-15',999,0,0),
                ('6','f','ZZ','validée','2026-01-15',999,0,0);
            CREATE TABLE dim_date(date_jour DATE, date_comptable DATE);
            INSERT INTO dim_date VALUES ('2026-01-15','2026-01-15'), ('2026-01-31','2026-02-01');
            CREATE SCHEMA temoin;
        """)
        con.execute((view / other["view"]).read_text(encoding="utf-8"))
        expected = sorted(con.sql("SELECT * FROM temoin.atlas_revenu_net").fetchall())
        assert expected == [(date(2026, 1, 1), "ES", 70), (date(2026, 1, 1), "FR", 140),
                            (date(2026, 2, 1), "FR", 35)]
        parsed = parse_to_ir(load_schema(out / model["pipeline"], allow_raw_sql=False))
        catalog = {"models": [{"key": model["key"], "file": Path(model["model"]).name,
                               "metrics": ["revenu_net"], "dimensions": ["mois_fiscal", "entite"]}]}
        (out / "models/semantic_catalog.yaml").write_text(yaml.safe_dump(catalog))
        query = SemanticQuery(model["key"], metrics=["revenu_net"], group_by=["mois_fiscal", "entite"])
        if not publication:
            sql = compile_select(parsed, dialect="duckdb", allow_raw_sql=False)
            con.execute(f"CREATE VIEW {model['relation']} AS {sql}")
            engine = SemanticEngine.from_backend(connector, models_dir=str(out / "models"))
            assert sorted(engine.query(query).fetchall()) == expected
            return
        with closing(DuckDBCertifiedPublisher(connector)) as publisher:
            result = publish_certified(parsed, monitor=publisher.monitor, store=publisher.store,
                                       run_id=str(uuid4()), target_fqn=model["relation"], publisher=publisher)
            assert result.state == "PROMOTED"
            engine = SemanticEngine.from_backend(publisher.monitor, models_dir=str(out / "models"),
                                                 certification_store=publisher.store)
            assert sorted(engine.query(query).fetchall()) == expected


def test_variant_and_rank_before_aggregation(nordis, tmp_path):
    doc_path = nordis / "kpis/revenu-net.yaml"
    doc = read(doc_path)
    output = doc["graph"]["nodes"][-1]
    doc["graph"]["nodes"].append({"id": "n08", "type": "deduplicate", "inputs": output["inputs"],
                                  "keys": ["entite"], "keep": {"order_by": [["date_facture", "desc"],
                                                                           ["facture_id", "asc"]]}})
    output["inputs"] = ["n08"]
    doc_path.write_text(yaml.safe_dump(doc))
    commit_all(nordis, "Ligne par entité")
    out = tmp_path / "de"
    model, = export(out, "revenu-net", "databricks", "--variant", "nordis-de")["models"]
    pipeline = read(out / model["pipeline"])
    rank = pipeline["keep_rank"]
    assert rank["k"] == 1 and rank["partition_by"] == ["entite"]
    assert rank["order_by"] == [["_atlas_null_0", "desc"], ["date_facture", "desc"]]
    assert rank["tiebreak"][:2] == [["_atlas_null_1", "asc"], ["facture_id", "asc"]]
    assert "entite:in:DE,AT" in pipeline["tables"][0]["filter"]
    assert pipeline["contract"]["completeness"]["expected_entities"] == ["DE", "AT"]
    assert "filter" not in pipeline["tables"][1]
    with DuckDBConnector(":memory:") as connector:
        con = connector.connection
        con.execute("""
            CREATE TABLE fact_facturation AS SELECT * FROM (VALUES
                (NULL, 'a', 'DE', 'expédiée', DATE '2026-01-15', 1190, 0, 0),
                ('b', 'c', 'DE', 'expédiée', DATE '2026-01-15', 238, 0, 0),
                ('b', 'a', 'DE', 'expédiée', DATE '2026-01-15', 119, 0, 0),
                ('a', 'b', 'ZZ', 'expédiée', DATE '2026-01-15', 357, 0, 0))
                t(facture_id, commande_id, entite, statut, date_facture, montant_ttc, montant_taxes, avoirs);
            CREATE TABLE dim_date AS SELECT DATE '2026-01-15' date_jour, DATE '2026-01-15' date_comptable;
        """)
        parsed = parse_to_ir(load_schema(out / model["pipeline"], allow_raw_sql=False))
        sql = compile_select(parsed, resolve_table=lambda name: "main." + name.split(".")[-1], dialect="duckdb")
        assert con.sql(sql).fetchall() == [(date(2026, 1, 1), "DE", 100)]


def test_fallback_reports_cause_and_forced_refusal(nordis, tmp_path, capsys):
    path = nordis / "kpis/revenu-net.yaml"
    doc = read(path)
    doc["graph"]["nodes"][1]["condition"] = {"expr": "statut = 'validée'"}
    path.write_text(yaml.safe_dump(doc))
    commit_all(nordis, "Condition d’expression")
    assert export(tmp_path / "auto", "revenu-net", "databricks")["build"]["path"] == "view"
    assert "SQL libre" in capsys.readouterr().err
    out = tmp_path / "refus"
    assert main(["export", "revenu-net", "--target", "databricks", "--out", str(out),
                 "--construction", "pipeline"]) == 1
    assert "SQL libre" in capsys.readouterr().err
    assert not out.exists()


@pytest.mark.parametrize("mode,expected", [("all", 14), ("distinct", 7)])
def test_union_preserves_multiplicity(tmp_path, monkeypatch, atlas_env, mode, expected):  # noqa: F811
    folder = tmp_path / "space"
    fixture = Path(__file__).resolve().parents[1] / "fixtures/export"
    shutil.copytree(fixture, folder, ignore=shutil.ignore_patterns("contrat-*"))
    path = folder / "kpis/revenu-net.yaml"
    doc = read(path)
    first, period, aggregate = doc["graph"]["nodes"]
    second = {**deepcopy(first), "id": "n04", "table": "main.autres"}
    union = {"id": "n05", "type": "union", "mode": mode, "inputs": ["n01", "n04"],
             "columns": [{"name": c["name"], "from": {"n01": c["name"], "n04": c["name"]}}
                         for c in first["columns"]]}
    period["inputs"] = ["n05"]
    doc["graph"]["nodes"] = [first, second, union, period, aggregate]
    path.write_text(yaml.safe_dump(doc))
    git(folder, "init", "-q")
    commit_all(folder, "Union des sources")
    monkeypatch.chdir(folder)
    out = tmp_path / mode
    manifest = export(out, "revenu-net", "duckdb")
    with DuckDBConnector(str(tmp_path / "union.db")) as connector:
        con = connector.connection
        for table in ("ventes", "autres"):
            con.execute(f"CREATE TABLE {table} AS SELECT 'A' entite, DATE '2026-01-15' jour, 7 montant")

        # Publier les préparations selon les tables que le YAML consomme.
        def prepare(path):
            pipeline = read(path)
            for table in pipeline["tables"]:
                child = out / (table["name"].split(".")[-1] + ".yaml")
                if child.exists():
                    prepare(child)
                    connector.publish_schema(parse_to_ir(load_schema(child)), table["name"], "overwrite")

        bridge = out / manifest["models"][0]["pipeline"]
        prepare(bridge)
        sql = compile_select(parse_to_ir(load_schema(bridge)), dialect="duckdb")
        assert con.sql(sql).fetchall() == [(date(2026, 1, 1), "A", expected)]


def test_selected_rank_becomes_keep_rank(nordis, tmp_path):
    path = nordis / "kpis/revenu-net.yaml"
    doc = read(path)
    output = doc["graph"]["nodes"][-1]
    rank = {"id": "n08", "type": "compute", "inputs": output["inputs"], "column": "pos",
            "expr": "ROW_NUMBER() OVER (PARTITION BY entite ORDER BY date_facture DESC, facture_id ASC)"}
    selected = {"id": "n09", "type": "filter", "inputs": ["n08"], "condition": "pos:equals:2", "nulls": "drop"}
    output["inputs"] = ["n09"]
    doc["graph"]["nodes"].extend([rank, selected])
    path.write_text(yaml.safe_dump(doc))
    commit_all(nordis, "Avant-dernière facture")
    out = tmp_path / "rank"
    model, = export(out, "revenu-net", "databricks")["models"]
    assert read(out / model["pipeline"])["keep_rank"] == {
        "partition_by": ["entite"], "order_by": [["date_facture", "desc"]],
        "tiebreak": [["facture_id", "asc"]], "k": 2}


@pytest.mark.parametrize(("expr", "expected"), [
    ("COALESCE(montant, 0)", ["montant", "net", ["nvl:0"]]),
    ("COALESCE(montant, secours)", None),
    ("COALESCE(montant, secours, 0)", None),
])
def test_coalesce_translates_only_a_single_literal_fallback(expr, expected):
    # nvl: ne porte qu'un littéral : un repli sur une colonne changerait le sens du KPI.
    from types import SimpleNamespace

    from skifer_atlas.export_pipeline import column_spec

    node = SimpleNamespace(id="n09", column="net", expr=expr)
    if expected is None:
        with pytest.raises(ValueError, match="COALESCE"):
            column_spec(node, ["montant"])
    else:
        assert column_spec(node, ["montant"]) == expected


def test_rank_filter_other_than_equality_never_becomes_keep_rank(nordis, tmp_path, capsys):
    # keep_rank garde exactement le rang k : `pos <= 2` n'a pas de traduction fidèle.
    # Le modèle Atlas le refuse dès le chargement, avant le gabarit et l'émetteur.
    path = nordis / "kpis/revenu-net.yaml"
    doc = read(path)
    output = doc["graph"]["nodes"][-1]
    rank = {"id": "n08", "type": "compute", "inputs": output["inputs"], "column": "pos",
            "expr": "ROW_NUMBER() OVER (PARTITION BY entite ORDER BY date_facture DESC, facture_id ASC)"}
    selected = {"id": "n09", "type": "filter", "inputs": ["n08"], "condition": "pos:less_than_equal:2",
                "nulls": "drop"}
    output["inputs"] = ["n09"]
    doc["graph"]["nodes"].extend([rank, selected])
    path.write_text(yaml.safe_dump(doc))
    commit_all(nordis, "Deux dernières factures")
    out = tmp_path / "rank"
    assert main(["export", "revenu-net", "--target", "databricks", "--out", str(out)]) == 1
    assert "forbidden_function" in capsys.readouterr().err
    assert not out.exists()
