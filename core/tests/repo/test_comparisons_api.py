"""API des comparaisons chiffrées (plan 0009), sur un espace Git temporaire.

`ATLAS_COMPARE_DATA` fait tourner les comparaisons en local dans DuckDB ; sans lui, elles
passent par les points d'accès et le coffre (plan 0008).
"""

import threading
import time
from pathlib import Path

import duckdb
import pytest
import yaml
from fastapi.testclient import TestClient
from workspace_helpers import atlas_env, remote

from skifer_atlas.api.app import create_app
from skifer_atlas.compare import orchestrate, service, store
from skifer_atlas.repo.git import RepoError
from skifer_atlas.vault import Credential, Vault, keyring_vault
from skifer_atlas.workspaces import index_path, repo_dir

__all__ = ["atlas_env", "remote"]  # fixtures importées

AUTH = {"Authorization": "Bearer secret"}
WS = "/api/workspaces/groupe-nordis"
COMPARISONS = f"{WS}/comparisons"
DATA = Path(__file__).parents[1] / "fixtures" / "compare" / "revenu-net"
BODY = {"kpi_id": "revenu-net", "variants": ["nordis-de", "nordis-fr"],
        "scope_id": "fy2026-mois-entite"}


@pytest.fixture
def client(atlas_env, monkeypatch):
    monkeypatch.setenv("ATLAS_VAULT", "memory")
    keyring_vault._memory._items.clear()
    yield TestClient(create_app(token="secret"), headers=AUTH)
    keyring_vault._memory._items.clear()


@pytest.fixture
def joined(client, remote, monkeypatch):
    monkeypatch.setenv("ATLAS_ACCOUNT", "julien.h")
    response = client.post("/api/workspaces/join", json={"remote_url": str(remote[0])})
    assert response.status_code == 201, response.text
    return remote


@pytest.fixture
def local(monkeypatch):
    monkeypatch.setenv("ATLAS_COMPARE_DATA", str(DATA))


def finished(client, number, url=COMPARISONS):
    for _ in range(500):
        found = client.get(f"{url}/{number}").json()
        if found["status"] != "running":
            return found
        time.sleep(0.01)
    raise AssertionError("comparaison toujours en cours")


def code(response):
    return response.status_code, response.json()["detail"]["code"]


def test_compare_then_read_history_matrix_and_catalog(client, joined, local, monkeypatch):
    catalog = {k["id"]: k for k in client.get(f"{WS}/catalog").json()}
    assert catalog["revenu-net"]["convergence"] == "never_compared"
    created = client.post(COMPARISONS, json=BODY)
    assert created.status_code == 202, created.text
    assert created.json()["id"] == 1
    assert [a["code"] for a in created.json()["alerts"]] == ["undeclared_override"]
    monkeypatch.delenv("ATLAS_COMPARE_DATA")
    found = finished(client, 1)
    assert found["data_source"] == "données locales"
    assert (found["status"], found["user_account"], found["tolerance_pct"]) == (
        "done", "julien.h", 1.5)
    assert [(r["entity"], round(r["validation_pct"]), r["divergent_node"])
            for r in found["results"]] == [("nordis-de", 94, "n02"), ("nordis-fr", 100, None)]
    assert found["scope"]["id"] == "fy2026-mois-entite" and len(found["runs"]) == 4

    [listed] = client.get(COMPARISONS, params={"kpi": "revenu-net"}).json()
    assert listed["id"] == 1 and "cells" not in listed["results"][0]
    assert client.get(COMPARISONS, params={"kpi": "marge-brute"}).json() == []

    matrix = {k["kpi_id"]: k for k in client.get(f"{COMPARISONS}/matrix",
                                                 params={"domain": "finance"}).json()}
    cells = {v["entity"]: v for v in matrix["revenu-net"]["variants"]}
    assert (cells["nordis-de"]["validation_pct"], cells["nordis-de"]["stale"]) == (93.75, False)
    assert cells["nordis-fr"]["max_gap_pct"] == 0 and cells["nordis-es"]["compared"] is False
    assert all(k["domain"] == "finance" for k in matrix.values())

    catalog = {k["id"]: k for k in client.get(f"{WS}/catalog").json()}
    assert catalog["revenu-net"]["convergence"] == "divergences:1"
    last = client.get(f"{WS}/documents/revenu-net/summary").json()["last_comparison"]
    assert (last["id"], last["status"], last["stale"]) == (1, "done", False)
    assert 93.75 < last["validation_pct"] < 100  # cellules de DE et FR confondues


def test_needs_auth_before_any_execution(client, joined):
    """Critère 6 : sans accès valide, `needs_auth` et rien d'exécuté ni d'enregistré."""
    assert code(client.post(COMPARISONS, json=BODY)) == (422, "no_access_point")
    points = [{"id": f"dbx-{e[-2:]}", "platform": "databricks",
               "host": "https://adb-1.2.azuredatabricks.net", "warehouse_id": "abc",
               "entity": e, "owner": "claire.m"} for e in ("nordis-de", "nordis-fr")]
    (repo_dir("groupe-nordis") / "access_points.yaml").write_text(
        yaml.safe_dump({"schema_version": 1, "access_points": points}), encoding="utf-8")
    response = client.post(COMPARISONS, json=BODY)
    assert code(response) == (409, "needs_auth")
    assert [(i["access_point"], i["code"]) for i in response.json()["detail"]["issues"]] == [
        ("dbx-de", "not_connected"), ("dbx-fr", "not_connected")]
    Vault().put("groupe-nordis", "dbx-de", Credential("pat", "dapi-de", host="https://adb-1.2.azuredatabricks.net"))
    Vault().put("groupe-nordis", "dbx-fr", Credential("pat", "dapi-fr", expires_at=1.0, host="https://adb-1.2.azuredatabricks.net"))
    response = client.post(COMPARISONS, json=BODY)
    assert [(i["access_point"], i["code"]) for i in response.json()["detail"]["issues"]] == [
        ("dbx-fr", "access_expired")]
    assert client.get(COMPARISONS).json() == []


def test_missing_point_message_in_setup_preview_and_start(client, joined):
    root = repo_dir("groupe-nordis")
    variants = root / "variants/revenu-net"
    (variants / "nordis-es.yaml").write_text(
        (variants / "nordis-fr.yaml").read_text().replace("nordis-fr", "nordis-es"), encoding="utf-8")
    guid = "f318a1aa-88d3-4f25-94f1-95fd8bc13e0c"
    point = {"id": "fab-es", "platform": "fabric", "entity": "nordis-es",
             "host": "x.datawarehouse.fabric.microsoft.com", "database": "lakehouse",
             "tenant_id": guid, "oauth_client_id": guid, "owner": "claire.m"}
    (root / "access_points.yaml").write_text(yaml.safe_dump({"access_points": [point]}))
    message = ("Les sources de « nordis-es » (n01, n06, héritées du canonique) sont sur "
               "databricks, et aucun point databricks n'est déclaré pour cette entité ni pour le Groupe. "
               "Points déclarés pour nordis-es : fab-es (fabric). Pour lire ces données sur fabric, "
               "remplacez n01 et n06 dans la déclinaison (plateforme et table).")
    body = {**BODY, "variants": ["nordis-es"]}
    for url in (f"{COMPARISONS}/preview", COMPARISONS):
        response = client.post(url, json=body)
        assert code(response) == (422, "no_access_point")
        assert response.json()["detail"]["message"] == message
    setup = client.get(f"{COMPARISONS}/setup", params={"kpi": "revenu-net"}).json()
    assert next(v for v in setup["variants"] if v["entity"] == "nordis-es")["unavailable"] == message


def test_missing_point_from_scratch_sources_are_not_inherited(client, joined):
    root = repo_dir("groupe-nordis")
    point = {"id": "dbx-es", "platform": "databricks", "entity": "nordis-es",
             "host": "https://adb-1.2.azuredatabricks.net", "warehouse_id": "abc", "owner": "claire.m"}
    (root / "access_points.yaml").write_text(yaml.safe_dump({"access_points": [point]}))
    response = client.post(f"{COMPARISONS}/preview", json={**BODY, "variants": ["nordis-es"]})
    assert code(response) == (422, "no_access_point")
    message = response.json()["detail"]["message"]
    assert "héritées" not in message
    assert "dbx-es (databricks)" in message and "sources de « nordis-es »" in message


def test_remote_comparison_uses_my_access(client, joined, monkeypatch):
    """Avec un accès valide, chaque déclinaison passe par le point d'accès de son entité."""
    from skifer_atlas import connections
    from skifer_atlas.compare.orchestrate import LocalRunner

    points = [{"id": "dbx-de", "platform": "databricks",
               "host": "https://adb-1.2.azuredatabricks.net", "warehouse_id": "abc",
               "entity": "nordis-de", "owner": "anna.k"}]
    (repo_dir("groupe-nordis") / "access_points.yaml").write_text(
        yaml.safe_dump({"schema_version": 1, "access_points": points}), encoding="utf-8")
    Vault().put("groupe-nordis", "dbx-de", Credential("pat", "dapi-de", host="https://adb-1.2.azuredatabricks.net"))
    seen, local_for = [], {}
    runner = LocalRunner(DATA)

    def on_databricks(ws, ap, sql, cancel=None):
        seen.append(ap)
        return runner(*local_for[sql], cancel)

    original = service.prepare_in

    def spy(root, request, workspace_id, local):
        found = original(root, request, workspace_id, local)
        # Le SQL Databricks part vers la plateforme ; on rejoue son équivalent DuckDB.
        for remote_plan, local_plan in zip(found.plans, original(root, request, None, True).plans,
                                           strict=True):
            for side in ("canonical", "variant"):
                local_for[getattr(remote_plan, side).compiled.sql] = (
                    local_plan, getattr(local_plan, side).compiled)
        return found

    monkeypatch.setattr(service, "prepare_in", spy)
    monkeypatch.setattr(connections, "run_aggregate", on_databricks)
    created = client.post(COMPARISONS, json={**BODY, "variants": ["nordis-de"]})
    assert created.status_code == 202, created.text
    found = finished(client, created.json()["id"])
    assert found["status"] == "done" and seen == ["dbx-de", "dbx-de"]
    assert {r["access_point"] for r in found["runs"]} == {"dbx-de"}
    assert all("RAISE_ERROR" in r["sql_text"] for r in found["runs"])  # dialecte Databricks
    assert round(found["results"][0]["validation_pct"]) == 94


def test_spaces_never_share_results(client, joined, local):
    """Critère 8 : deux espaces, deux fichiers, aucun résultat de l'un dans l'autre."""
    created = client.post("/api/workspaces", json={"id": "autre-client", "name": "Autre"})
    assert created.status_code == 201
    finished(client, client.post(COMPARISONS, json=BODY).json()["id"])
    assert client.get("/api/workspaces/autre-client/comparisons").json() == []
    assert code(client.get("/api/workspaces/autre-client/comparisons/1")) == (404, "not_found")
    assert index_path("groupe-nordis") != index_path("autre-client")
    with duckdb.connect(str(index_path("autre-client"))) as connection:
        schemas = {s for (s,) in connection.execute(
            "SELECT schema_name FROM duckdb_schemas()").fetchall()}
    assert "results" not in schemas or not store.history(index_path("autre-client"))


def test_cancel_through_the_api(client, joined, local, monkeypatch):
    """Critère 10."""
    started = threading.Event()

    class Blocking:
        def __init__(self, data):
            pass

        def __call__(self, plan, compiled, cancel):
            started.set()
            cancel.wait(5)
            raise RepoError("query_canceled", "Requête annulée.")

    monkeypatch.setattr(service, "LocalRunner", Blocking)
    number = client.post(COMPARISONS, json=BODY).json()["id"]
    assert started.wait(5)
    running = client.get(f"{COMPARISONS}/{number}").json()
    assert running["status"] == "running"
    assert running["progress"] == [{"platform": "databricks",
                                     "entities": ["nordis-de", "nordis-fr"],
                                     "state": "running", "percent": 0}]
    assert client.post(f"{COMPARISONS}/{number}/cancel").json() == {
        "id": number, "status": "cancelling"}
    found = finished(client, number)
    assert found["status"] == "cancelled" and found["results"] == []
    assert code(client.post(f"{COMPARISONS}/{number}/cancel")) == (409, "not_running")
    assert code(client.get(f"{COMPARISONS}/99")) == (404, "not_found")


@pytest.mark.parametrize("outcome", ["done", "failed", "cancelled"])
def test_running_duplicate_then_distinct_tolerance_and_retry(
        client, joined, local, monkeypatch, outcome):
    release = threading.Event()
    runner = orchestrate.LocalRunner(DATA)
    numbers = []

    class Blocking:
        def __init__(self, data):
            pass

        def __call__(self, plan, compiled, cancel):
            assert release.wait(10)
            if outcome == "failed":
                raise RepoError("query_failed", "Échec simulé")
            return runner(plan, compiled, cancel)

    monkeypatch.setattr(service, "LocalRunner", Blocking)
    try:
        first = client.post(COMPARISONS, json=BODY)
        assert first.status_code == 202, first.text
        numbers.append(first.json()["id"])
        assert code(client.post(COMPARISONS, json=BODY)) == (409, "comparison_running")
        different = client.post(COMPARISONS, json={**BODY, "tolerance": 8})
        assert different.status_code == 202, different.text
        numbers.append(different.json()["id"])
        assert numbers[0] != numbers[1]
        if outcome == "cancelled":
            assert client.post(f"{COMPARISONS}/{numbers[0]}/cancel").status_code == 200
    finally:
        release.set()
        for number in numbers:
            finished(client, number)
            for _ in range(500):
                if orchestrate.job(index_path("groupe-nordis"), number) is None:
                    break
                time.sleep(0.01)
            assert orchestrate.job(index_path("groupe-nordis"), number) is None
    assert client.get(f"{COMPARISONS}/{numbers[0]}").json()["status"] == outcome
    assert client.get(f"{COMPARISONS}/{numbers[1]}").json()["tolerance_pct"] == 8
    retried = client.post(COMPARISONS, json=BODY)
    assert retried.status_code == 202, retried.text
    assert retried.json()["id"] not in numbers
    finished(client, retried.json()["id"])


def test_comparison_left_running_by_a_stopped_process(client, joined):
    store.create(index_path("groupe-nordis"), "julien.h", "revenu-net", 4, {"id": "x"}, 1.0)
    assert client.get(f"{COMPARISONS}/1").json()["status"] == "interrupted"


def test_comparison_finishing_while_it_is_read_is_not_interrupted(client, joined, local,
                                                                  monkeypatch):
    """La comparaison se termine entre la lecture de sa ligne (« running ») et celle du
    registre des jobs : elle n'est pas « interrupted » (course vue dans la suite complète)."""
    db = index_path("groupe-nordis")
    number = store.create(db, "julien.h", "revenu-net", 4, {"id": "x"}, 1.0)
    prepared = service.prepare_in(repo_dir("groupe-nordis"), service.CompareRequest(**BODY),
                                  "groupe-nordis", True)
    # `setitem` retire le job à la fin du test, même si une assertion échoue avant (#59).
    monkeypatch.setitem(orchestrate._jobs, (str(db), number),
                        orchestrate.Job(number, db, prepared))
    read = store.get

    def read_then_finish(*args):
        found = read(*args)
        orchestrate._jobs.pop((str(db), number), None)  # le job vient de se terminer
        return found

    monkeypatch.setattr(store, "get", read_then_finish)
    assert client.get(f"{COMPARISONS}/{number}").json()["status"] == "running"
    assert client.get(f"{COMPARISONS}/{number}").json()["status"] == "interrupted"


def test_comparison_registered_while_it_is_read_is_not_interrupted(client, joined, local,
                                                                   monkeypatch):
    """La comparaison démarre entre la lecture du registre des jobs (vide) et celle de sa
    ligne (« running ») : la seconde lecture du registre la trouve (#59)."""
    db = index_path("groupe-nordis")
    number = store.create(db, "julien.h", "revenu-net", 4, {"id": "x"}, 1.0)
    prepared = service.prepare_in(repo_dir("groupe-nordis"), service.CompareRequest(**BODY),
                                  "groupe-nordis", True)
    read = store.get

    def start_then_read(*args):
        monkeypatch.setitem(orchestrate._jobs, (str(db), number),
                            orchestrate.Job(number, db, prepared))  # `start` vient de finir
        return read(*args)

    monkeypatch.setattr(store, "get", start_then_read)
    assert client.get(f"{COMPARISONS}/{number}").json()["status"] == "running"


def test_comparison_read_while_it_is_created_is_not_interrupted(client, joined, local,
                                                                monkeypatch):
    """Une lecture tombe entre la création de la ligne (« running ») et l'inscription du
    job : elle attend l'inscription et ne lit pas « interrupted » (#59)."""
    create, seen, readers, blocked = store.create, [], [], []
    reading = threading.Event()

    def read(number):
        reading.set()
        seen.append(service.get_comparison("groupe-nordis", number)["status"])

    def create_then_read(*args):
        number = create(*args)
        reader = threading.Thread(target=read, args=(number,))
        readers.append(reader)
        reader.start()
        assert reading.wait(5)
        reader.join(0.5)  # sans le verrou de `start`, la lecture finit ici, avant l'inscription
        blocked.append(reader.is_alive())
        return number

    monkeypatch.setattr(store, "create", create_then_read)
    number = client.post(COMPARISONS, json=BODY).json()["id"]
    readers[0].join(10)
    assert blocked == [True]  # la lecture attendait l'inscription du job
    assert len(seen) == 1 and seen[0] != "interrupted"
    assert finished(client, number)["status"] == "done"


def test_a_comparison_being_created_does_not_block_another_workspace(tmp_path, monkeypatch):
    """#86 : la création d'une comparaison, qui peut attendre une base occupée, ne bloque
    pas la lecture du registre d'une autre base."""
    # Ce test tient directement le verrou privé pour isoler la coordination par base :
    # démarrer un vrai job ferait aussi intervenir DuckDB et les connecteurs.
    from skifer_atlas.compare.orchestrate import _creation_lock, registered
    busy, other = tmp_path / "a.duckdb", tmp_path / "b.duckdb"
    done = []
    with _creation_lock(busy):
        reader = threading.Thread(target=lambda: done.append(registered(other, 1).job))
        reader.start()
        reader.join(5)
        assert done == [None]
        waiting = threading.Thread(target=lambda: done.append(registered(busy, 1).job))
        waiting.start()
        waiting.join(0.2)
        assert waiting.is_alive()  # même base : elle attend la fin de la création
    waiting.join(5)
    assert done == [None, None]


def test_a_comparison_still_starting_answers_retry_instead_of_waiting(
        client, joined, monkeypatch):
    """#90 : la lecture HTTP ne reste pas bloquée si la création tient longtemps le verrou."""
    db = index_path("groupe-nordis")
    monkeypatch.setattr(orchestrate, "CREATION_WAIT_SECONDS", 0.01)
    monkeypatch.setattr(store, "get", lambda *args: {"id": 42, "status": "running"})
    # Même invariant que le test ci-dessus : le verrou privé simule le temps passé dans
    # store.create, sans rendre la lecture de DuckDB elle-même lente.
    with orchestrate._creation_lock(db):
        response = client.get(f"{COMPARISONS}/42")
    assert response.status_code == 200
    assert response.json()["status"] == "running"
    assert response.json()["progress"] is None


def test_request_validation(client, joined, local):
    assert client.post(COMPARISONS, json={**BODY, "variants": []}).status_code == 422
    assert client.post(COMPARISONS, json={**BODY, "tolerance": -1}).status_code == 422
    assert code(client.post(COMPARISONS, json={**BODY, "scope_id": "x"})) == (
        422, "unknown_scope")
    es = repo_dir("groupe-nordis") / "variants" / "revenu-net" / "nordis-es.yaml"
    original = es.read_text(encoding="utf-8")
    es.write_text(original.replace("        abonos: avoirs\n", "").replace(
        "        - {name: abonos, type: decimal}\n", ""), encoding="utf-8")
    response = client.post(COMPARISONS, json={**BODY, "variants": ["nordis-es"],
                                              "scope_id": "fy2026-t4"})
    assert code(response) == (422, "canonical_not_rebindable")
    assert "avoirs" in response.json()["detail"]["message"]
    es.write_text(original, encoding="utf-8")


def test_from_scratch_es_compares_through_the_api(client, joined, local):
    """Plan 0022 : nordis-es, from scratch sur Snowflake, se compare en local."""
    created = client.post(COMPARISONS, json={**BODY, "variants": ["nordis-es"]})
    assert created.status_code == 202, created.text
    found = finished(client, created.json()["id"])
    assert found["status"] == "done"
    [result] = found["results"]
    assert (result["entity"], result["platform"], result["validation_pct"]) == (
        "nordis-es", "snowflake", 75)
    # Plan 0029 : l'aperçu annonce la source commune, la synthèse la garde.
    preview = client.post(f"{COMPARISONS}/preview", json={**BODY, "variants": ["nordis-es"]})
    assert [(a["code"], a["nodes"]) for a in preview.json()["alerts"]] == [
        ("common_source", ["n06"])]
    assert [c["node"] for c in result["common_sources"]] == ["n06"]
