"""Choix des points Groupe pour les sources SQL et REST (plan 0042)."""

import shutil
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).parents[1] / "connections"))
from test_rest_access_points import point, space, write_points

from skifer_atlas import connections
from skifer_atlas.compare import orchestrate, service, store
from skifer_atlas.compare.orchestrate import CompareRequest
from skifer_atlas.connectors.base import QueryResult
from skifer_atlas.repo.git import RepoError

__all__ = ["space"]


@pytest.fixture
def group_space(space, monkeypatch):
    monkeypatch.setenv("ATLAS_VAULT", "memory")
    shutil.copytree(Path(__file__).parents[1] / "fixtures" / "rest", space, dirs_exist_ok=True)
    variant = space / "variants/cours-total/exemple.yaml"
    (variant.parent / "autre.yaml").write_text(
        variant.read_text().replace("exemple", "autre"), encoding="utf-8")
    columns = [SimpleNamespace(name=n, type=t) for n, t in
               [("trade_date", "date"), ("symbol", "string"), ("close", "double")]]
    from skifer_atlas.compare import rest_runner
    monkeypatch.setattr(rest_runner, "datasets", lambda _: SimpleNamespace(
        require=lambda *_: SimpleNamespace(columns=columns, window=None)))
    return space


def configure(root, platform, entries):
    if platform == "databricks":
        path = root / "kpis/cours-total.yaml"
        path.write_text(path.read_text().replace("platform: duckdb", "platform: databricks"))
        points = [{"id": name, "platform": "databricks", "host": "https://example.test",
                   "warehouse_id": "abc", "owner": "exemple.owner", **entity}
                  for name, entity in entries]
        (root / "access_points.yaml").write_text(yaml.safe_dump({"access_points": points}))
    else:
        write_points(root, [point(id=name, **entity) for name, entity in entries])


def prepare(root, designated=None):
    return service.prepare_in(root, CompareRequest(
        kpi_id="cours-total", variants=["exemple", "autre"], scope_id="total",
        access_points=designated or {}), "exemple", False)


@pytest.mark.parametrize("platform", ["databricks", "duckdb"])
@pytest.mark.parametrize("designated", [False, True])
def test_group_serves_both_entities(group_space, monkeypatch, tmp_path, platform, designated):
    configure(group_space, platform, [("groupe", {})])
    prepared = prepare(group_space, {"exemple": "groupe", "autre": "groupe"} if designated else {})
    assert [p.access_point for p in prepared.plans] == ["groupe", "groupe"]
    checked = []
    monkeypatch.setattr(connections, "ensure_usable", lambda _, point: checked.append(point))
    assert service.missing_access("exemple", prepared) == []
    assert checked == ["groupe"]
    calls = []

    def runner(plan, compiled, cancel):
        calls.append((plan.entity, plan.access_point))
        side = plan.canonical if compiled is plan.canonical.compiled else plan.variant
        return QueryResult([*side.dims, side.value], [], [])

    db = tmp_path / "atlas.duckdb"
    job = orchestrate.start(db, "exemple.owner", prepared, runner, wait=True)
    assert store.get(db, job.number)["status"] == "done"
    assert sorted(calls) == [("autre", "groupe")] * 2 + [("exemple", "groupe")] * 2


@pytest.mark.parametrize("platform", ["databricks", "duckdb"])
@pytest.mark.parametrize("designated", [False, True])
def test_entity_precedes_group_and_explicit_precedes_both(group_space, platform, designated):
    configure(group_space, platform, [("groupe", {}), ("propre", {"entity": "exemple"})])
    prepared = prepare(group_space, {"exemple": "groupe"} if designated else {})
    assert [p.access_point for p in prepared.plans] == (["groupe", "groupe"] if designated
                                                        else ["propre", "groupe"])


@pytest.mark.parametrize("platform", ["databricks", "duckdb"])
@pytest.mark.parametrize("designated", [False, True])
def test_multiple_group_points(group_space, platform, designated):
    configure(group_space, platform, [("groupe-un", {}), ("groupe-deux", {})])
    if designated:
        assert [p.access_point for p in prepare(group_space, {"exemple": "groupe-un", "autre": "groupe-deux"}).plans] == ["groupe-un", "groupe-deux"]
    else:
        with pytest.raises(RepoError) as caught:
            prepare(group_space)
        assert caught.value.code == "ambiguous_access_point"
        assert "groupe-un" in caught.value.message and "groupe-deux" in caught.value.message


@pytest.mark.parametrize("platform", ["databricks", "duckdb"])
@pytest.mark.parametrize("designated", [False, True])
def test_no_point(group_space, platform, designated):
    configure(group_space, platform, [])
    with pytest.raises(RepoError) as caught:
        prepare(group_space, {"autre": "absent"} if designated else {})
    assert caught.value.code == "no_access_point"
    assert "entité" in caught.value.message and "Groupe" in caught.value.message
    assert caught.value.message == (f"Aucun point d'accès {platform} déclaré pour l'entité « exemple » "
                                    "ni point « Groupe ». Déclarez un point pour cette entité "
                                    "ou un point « Groupe ».")


@pytest.mark.parametrize("replace_source", [False, True])
def test_missing_point_explains_sources_and_alternative(group_space, monkeypatch, replace_source):
    configure(group_space, "databricks", [])
    if replace_source:
        path = group_space / "variants/cours-total/exemple.yaml"
        variant = yaml.safe_load(path.read_text())
        source = yaml.safe_load((group_space / "kpis/cours-total.yaml").read_text())["graph"]["nodes"][0]
        variant["overrides"].append({"node": "n01", "justification": "Source locale", "replace": source})
        path.write_text(yaml.safe_dump(variant))
    point = SimpleNamespace(id="fab-ex", entity="exemple", platform="fabric")
    monkeypatch.setattr(connections, "registry", lambda _: connections.ConnectionRegistry([point]))
    with pytest.raises(RepoError) as caught:
        prepare(group_space)
    inherited = "" if replace_source else ", héritées du canonique"
    assert caught.value.code == "no_access_point"
    assert caught.value.message == (
        f"Les sources de « exemple » (n01{inherited}) sont sur databricks, et aucun point "
        "databricks n'est déclaré pour cette entité ni pour le Groupe. Points déclarés pour "
        "exemple : fab-ex (fabric). Pour lire ces données sur fabric, remplacez n01 dans la "
        "déclinaison (plateforme et table).")


def test_missing_point_lists_multiple_platforms(group_space, monkeypatch):
    configure(group_space, "databricks", [])
    points = [SimpleNamespace(id="snow-ex", entity="exemple", platform="snowflake"),
              SimpleNamespace(id="fab-ex", entity="exemple", platform="fabric")]
    monkeypatch.setattr(connections, "registry", lambda _: connections.ConnectionRegistry(points))
    with pytest.raises(RepoError) as caught:
        prepare(group_space)
    assert ("Points déclarés pour exemple : fab-ex (fabric), snow-ex (snowflake). "
            "Pour lire ces données sur une autre plateforme, remplacez n01" in caught.value.message)


@pytest.mark.parametrize("platform", ["databricks", "duckdb"])
def test_entity_ambiguity_is_not_hidden_by_group(group_space, platform):
    configure(group_space, platform, [("groupe", {}), ("propre-un", {"entity": "exemple"}),
                                      ("propre-deux", {"entity": "exemple"})])
    with pytest.raises(RepoError) as caught:
        prepare(group_space)
    assert caught.value.code == "ambiguous_access_point"
    assert "propre-un" in caught.value.message and "propre-deux" in caught.value.message
    assert [p.access_point for p in prepare(group_space, {"exemple": "propre-un"}).plans] == [
        "propre-un", "groupe"]


@pytest.mark.parametrize("platform", ["databricks", "duckdb"])
def test_unknown_designated_point_keeps_existing_error(group_space, platform):
    configure(group_space, platform, [])
    with pytest.raises(RepoError) as caught:
        prepare(group_space, {"exemple": "absent"})
    assert caught.value.code == "not_found"
