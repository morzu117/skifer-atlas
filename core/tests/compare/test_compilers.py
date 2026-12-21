"""Recette 0054 au grain fiscal du KPI exporté."""
import json
from dataclasses import replace
from decimal import Decimal
from importlib.metadata import version
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from skifer_atlas.api.app import create_app
from skifer_atlas.cli import main
from skifer_atlas.compare import compilers
from skifer_atlas.connectors.base import QueryResult
from skifer_atlas.repo.git import RepoError


@pytest.fixture
def client(compiler_space, monkeypatch):
    _, data = compiler_space("duckdb")
    monkeypatch.setenv("ATLAS_COMPARE_DATA", str(data))
    return TestClient(create_app(token="test"), headers={"Authorization": "Bearer test"})


URL = "/api/workspaces/nordis/comparisons"


@pytest.mark.parametrize("changed", ["skifer", "sqlglot"])
def test_compiler_api_and_freshness(client, monkeypatch, changed, capsys):
    response = client.post(URL, json={"kpi_id": "revenu-net"})
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["versions"] == {k: version(k) for k in ("sqlglot", "skifer")}
    assert not result["needs_rerun"]
    assert result["mode"] == "parity"
    assert [Decimal(c["skifer_value"]) for c in result["cells"]] == [100, 100, 190, 180, 50]
    assert all(c["skifer_value"] == c["atlas_value"] and c["within_tolerance"] for c in result["cells"])
    monkeypatch.setattr(compilers, "version", lambda k: "future" if k == changed else version(k))
    assert client.get(f"{URL}/compilers/{result['id']}").json() == {**result, "needs_rerun": True}
    assert main(["compare", "nordis", "revenu-net", "--result", result["id"]]) == 0
    assert "à relancer" in capsys.readouterr().out


def test_cli_mutation(compiler_space, monkeypatch, capsys, tmp_path):
    root, data = compiler_space("duckdb")
    original = compilers.compile_export

    def mutate(*args):
        export = original(*args)
        model, = export.models
        sql = f'SELECT mois_fiscal, entite, revenu_net + 10 AS revenu_net FROM ({model.kpi_sql}) AS q'
        return replace(export, models=(replace(model, kpi_sql=sql),))

    monkeypatch.setattr(compilers, "compile_export", mutate)
    assert main(["compare", str(root), "revenu-net", "--format", "json", "--duckdb-data", str(data),
                 "--db", str(tmp_path / "results.db")]) == 2
    cells = json.loads(capsys.readouterr().out)["cells"]
    assert len(cells) == 5
    for cell in cells:
        assert Decimal(cell["skifer_value"]) == Decimal(cell["atlas_value"]) + 10
        assert not cell["within_tolerance"]
    assert cells[0]["dims"] == {"mois_fiscal": "2025-10-01", "entite": "FR"}


def test_duplicate_blocks_kpi(compiler_space, tmp_path, monkeypatch):
    root, data = compiler_space("duckdb")
    with (data / "main.dim_date.csv").open("a", encoding="utf-8") as out:
        out.write("2025-10-15,2025-10-15\n")
    execute = compilers._query_local
    queries = []

    def record(conn, sql):
        queries.append(sql)
        return execute(conn, sql)

    monkeypatch.setattr(compilers, "_query_local", record)
    with pytest.raises(RepoError, match="pré-contrôle") as failure:
        compilers.compare(root, tmp_path / "result.db", compilers.CompilerRequest(kpi_id="revenu-net"), None, data)
    assert failure.value.code == "join_check_failed"
    assert len(queries) == 1
    assert not (tmp_path / "result.db").exists()


@pytest.mark.parametrize("rows", [[], [(None,)], [(False,)], [("0",)], [(0,), (0,)]])
def test_bad_check_response_blocks_all_kpis(rows):
    compiled = SimpleNamespace(models=[SimpleNamespace(join_checks=["check"], model_key="kpi")])
    calls = []

    def query(sql):
        calls.append(sql)
        return QueryResult(["duplicates"], ["long"], rows)

    with pytest.raises(RepoError, match="pré-contrôle"):
        compilers.execute(compiled, None, query, 0)
    assert calls == ["check"]


def test_truncated_result_refused(client, monkeypatch):
    monkeypatch.setattr(compilers, "MAX_ROWS", 2)
    result = client.post(URL, json={"kpi_id": "revenu-net"})
    assert result.status_code == 422 and result.json()["detail"]["code"] == "result_too_large"


def test_read_only_published_duckdb_with_native_sources(compiler_space, tmp_path, capsys):
    import duckdb

    root, data = compiler_space("databricks")
    published = tmp_path / "source.duckdb"
    with duckdb.connect(str(published)) as connection:
        connection.execute("CREATE TABLE fact_facturation AS SELECT * FROM read_csv(?)",
                           [str(data / "main.fact_facturation.csv")])
        connection.execute("CREATE TABLE dim_date AS SELECT * FROM read_csv(?)", [str(data / "main.dim_date.csv")])
    before = published.read_bytes()
    assert main(["compare", str(root), "revenu-net", "--duckdb", str(published), "--db",
                 str(tmp_path / "atlas.duckdb"), "--format", "json"]) == 0
    cells = json.loads(capsys.readouterr().out)["cells"]
    assert len(cells) == 5 and all(c["within_tolerance"] for c in cells)
    assert published.read_bytes() == before
    assert main(["compare", str(root), "revenu-net", "--duckdb", str(published), "--db", str(published)]) == 1


def test_ratio_and_components_at_declared_grain(compiler_space, tmp_path):
    root, data = compiler_space("databricks")
    (data / "SUPPLY.PUBLIC.LIVRAISONS.csv").write_text(
        "ligne_id,entite,date_promise,livree_complete_a_temps\n"
        "1,FR,2026-01-03,1\n2,FR,2026-01-04,0\n3,ZZ,2026-01-03,1\n")
    result = compilers.compare(root, tmp_path / "atlas.duckdb", compilers.CompilerRequest(kpi_id="taux-de-service"),
                               None, data)
    fr = [c for c in result["cells"] if c["dims"] == {"mois": "2026-01-01", "entite": "FR"}]
    assert all(c["within_tolerance"] and c["skifer_value"] == c["atlas_value"] for c in fr)
    assert {c["metric"]: c["skifer_value"] for c in fr} == {"lignes_ok": 1, "lignes": 2, "taux_de_service": 0.5}
    # Écart du compilateur Atlas gelé : entity_values porte sur un agrégat terminal,
    # alors que ce graphe se termine par metric_op. Les trois cellules restent visibles.
    zz = [c for c in result["cells"] if c["dims"] == {"mois": "2026-01-01", "entite": "ZZ"}]
    assert {c["metric"] for c in zz} == {"lignes_ok", "lignes", "taux_de_service"}
    assert all(c["atlas_value"] == 1 and c["skifer_value"] is None and c["missing"] == "skifer"
               and not c["within_tolerance"] for c in zz)
