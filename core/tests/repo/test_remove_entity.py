"""Retrait d'entités et conservation du YAML (plan 0045)."""

import copy

import pytest
from test_admin import ADMIN, as_, atlas_env, client, joined, remote
from workspace_helpers import git

from skifer_atlas.proposals.create import _remove_entities
from skifer_atlas.repo.git import RepoError

__all__ = ["as_", "atlas_env", "client", "joined", "remote"]


@pytest.mark.parametrize("before,after", [
    ("entities: [aa, bb, cc] # fin\n", "entities: [aa, cc] # fin\n"),
    ("entities: [aa, {id: bb, label: B}, cc]\r\n", "entities: [aa, cc]\r\n"),
    ("entities:\n  - aa\n  - bb # fin\n  - cc\nname: X\n", "entities:\n  - aa\n  - cc\nname: X\n"),
    ("entities:\r\n  - aa\r\n  - id: bb\r\n    label: B\r\n  - cc\r\nname: X\r\n", "entities:\r\n  - aa\r\n  - cc\r\nname: X\r\n"),
    ("entities:\n  - bb\nname: X\n", "entities: []\nname: X\n"),
])
def test_removal_preserves_other_bytes(before, after):
    assert _remove_entities(before, ["bb"]) == after


def post(client, state, entity, governance=None):
    return client.post(f"{ADMIN}/governance", json={"governance": governance or state["governance"],
                       "base_digest": state["base_digest"], "entities_removed": [entity]})


def test_variant_refuses_without_branch(client, joined, as_):
    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    entity = "nordis-fr"
    assert any(r["kind"] == "variant" for r in state["in_use"][entity])
    before = git(bare, "show-ref")
    response = post(client, state, entity)
    assert response.status_code == 409
    assert any(r["kind"] == "variant" for r in response.json()["detail"]["details"])
    assert git(bare, "show-ref") == before


def test_member_move_and_removal(client, joined, as_):
    as_("julien.h")
    state = client.get(ADMIN).json()
    # Add an entity with no other references, then assign a member to it.
    result = client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                         "base_digest": state["base_digest"], "entities_added": ["test-entity"]})
    assert result.status_code == 201
    state = client.get(ADMIN).json()
    governance = copy.deepcopy(state["governance"])
    governance["members"][-1]["entity"] = "test-entity"
    result = client.post(f"{ADMIN}/governance", json={"governance": governance,
                         "base_digest": state["base_digest"]})
    assert result.status_code == 201
    state = client.get(ADMIN).json()
    response = post(client, state, "test-entity")
    assert response.status_code == 409
    assert any(r["kind"] == "member" for r in response.json()["detail"]["details"])
    governance = copy.deepcopy(state["governance"])
    governance["members"][-1]["entity"] = "groupe"
    response = post(client, state, "test-entity", governance)
    assert response.status_code == 201, response.text
    assert "Entité « test-entity » retirée." in response.json()["changes"]
    assert "test-entity" not in client.get(ADMIN).json()["entities"]


def test_unreachable_proposals_fail_closed(client, joined, as_, monkeypatch):
    from skifer_atlas import entity_usage

    as_("julien.h")

    def unreachable(*args, **kwargs):
        raise RepoError("host_unreachable", "inaccessible")
    monkeypatch.setattr(entity_usage, "list_proposals", unreachable)
    state = client.get(ADMIN).json()
    assert state["proposals_unknown"] is True
    response = post(client, state, state["entities"][0])
    assert response.status_code == 409
    assert {"kind": "proposal", "id": None, "label": "propositions inaccessibles"} in response.json()["detail"]["details"]


def test_access_point_and_open_proposal_are_reported(client, joined, as_, monkeypatch, tmp_path):
    from skifer_atlas import entity_usage
    from skifer_atlas.governance.model import Governance

    as_("julien.h")
    governance = Governance.model_validate(client.get(ADMIN).json()["governance"])
    (tmp_path / "access_points.yaml").write_text(
        "access_points:\n  - id: dbx-de\n    entity: nordis-de\n", encoding="utf-8")
    monkeypatch.setattr(entity_usage, "list_proposals", lambda *a, **k: [
        {"document_kind": "variant", "entity": "nordis-de", "id": 12, "title": "Revenu"}])
    usage, unknown = entity_usage.entity_usage(tmp_path, governance, "unused")
    assert not unknown
    assert {"kind": "access_point", "id": "dbx-de", "label": "dbx-de"} in usage["nordis-de"]
    assert {"kind": "proposal", "id": 12, "label": "Revenu"} in usage["nordis-de"]


@pytest.mark.parametrize("kind", ["access_point", "proposal"])
def test_reference_refuses_before_creating_branch(client, joined, as_, monkeypatch, kind):
    from workspace_helpers import commit_all

    from skifer_atlas import entity_usage

    bare, work = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    result = client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                         "base_digest": state["base_digest"], "entities_added": ["test-entity"]})
    assert result.status_code == 201
    if kind == "access_point":
        (work / "access_points.yaml").write_text(
            "schema_version: 1\naccess_points:\n  - id: dbx-de\n    platform: databricks\n"
            "    host: https://example.com\n    warehouse_id: abc123\n    owner: julien.h\n"
            "    entity: test-entity\n", encoding="utf-8")
        git(work, "pull", "--ff-only", "origin", "main")
        commit_all(work, "Point d'accès")
        git(work, "push", "origin", "main")
        assert client.post("/api/workspaces/groupe-nordis/sync").status_code == 200
    else:
        monkeypatch.setattr(entity_usage, "list_proposals", lambda *a, **k: [
            {"document_kind": "variant", "entity": "test-entity", "id": 12, "title": "Revenu"}])
    state = client.get(ADMIN).json()
    assert any(r["kind"] == kind for r in state["in_use"]["test-entity"])
    before = git(bare, "show-ref")
    response = post(client, state, "test-entity")
    assert response.status_code == 409, response.text
    assert any(r["kind"] == kind for r in response.json()["detail"]["details"])
    assert git(bare, "show-ref") == before


def test_new_host_proposal_blocks_removal_even_when_absent_from_cached_queue(
        client, joined, as_, monkeypatch):
    from skifer_atlas import entity_usage

    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    added = client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                        "base_digest": state["base_digest"], "entities_added": ["test-entity"]})
    assert added.status_code == 201
    state = client.get(ADMIN).json()
    assert state["in_use"]["test-entity"] == []
    # Une autre personne ouvre ensuite une proposition dans le dépôt local distant.
    as_("anna.k")
    variant = (joined[1] / "variants/revenu-net/nordis-fr.yaml").read_text()
    variant = variant.replace("nordis-fr", "test-entity")
    created = client.post("/api/workspaces/groupe-nordis/proposals", json={
        "document_yaml": variant, "justification": "Nouvelle déclinaison", "base_version": None})
    assert created.status_code == 201, created.text
    as_("julien.h")
    calls = []
    actual_list = entity_usage.list_proposals

    def queue(_workspace_id, *, status, fetch):
        calls.append((status, fetch))
        return actual_list(_workspace_id, status=status, fetch=fetch)

    monkeypatch.setattr(entity_usage, "list_proposals", queue)
    before = git(bare, "show-ref")
    response = post(client, state, "test-entity")
    assert calls[-1] == ("open", True)
    assert response.status_code == 409, response.text
    assert any(r["kind"] == "proposal" and r["id"] == created.json()["id"]
               for r in response.json()["detail"]["details"])
    assert git(bare, "show-ref") == before


def test_variant_entity_field_also_blocks_removal(client, joined, as_):
    from workspace_helpers import commit_all

    bare, work = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    added = client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                        "base_digest": state["base_digest"], "entities_added": ["test-entity"]})
    assert added.status_code == 201
    git(work, "pull", "--ff-only", "origin", "main")
    variant = work / "variants/revenu-net/nordis-fr.yaml"
    variant.write_text(variant.read_text().replace("entity: nordis-fr", "entity: test-entity"))
    commit_all(work, "Déclinaison mal rangée")
    git(work, "push", "origin", "main")
    assert client.post("/api/workspaces/groupe-nordis/sync").status_code == 200
    state = client.get(ADMIN).json()
    ref = {"kind": "variant", "id": "revenu-net--nordis-fr", "label": "Revenu net"}
    assert ref in state["in_use"]["nordis-fr"]
    assert ref in state["in_use"]["test-entity"]
    before = git(bare, "show-ref")
    response = post(client, state, "test-entity")
    assert response.status_code == 409, response.text
    assert ref in response.json()["detail"]["details"]
    assert git(bare, "show-ref") == before


def test_fresh_proposal_lookup_failure_blocks_removal(client, joined, as_, monkeypatch):
    from skifer_atlas import entity_usage

    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    added = client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                        "base_digest": state["base_digest"], "entities_added": ["test-entity"]})
    assert added.status_code == 201

    def queue(_workspace_id, *, status, fetch):
        if fetch:
            raise RepoError("host_unreachable", "inaccessible")
        return []

    monkeypatch.setattr(entity_usage, "list_proposals", queue)
    state = client.get(ADMIN).json()
    assert state["proposals_unknown"] is False
    before = git(bare, "show-ref")
    response = post(client, state, "test-entity")
    assert response.status_code == 409, response.text
    assert {"kind": "proposal", "id": None, "label": "propositions inaccessibles"} in response.json()["detail"]["details"]
    assert git(bare, "show-ref") == before


@pytest.mark.parametrize("operation", ["add", "change", "remove_other", "remove_object", "governance"])
@pytest.mark.parametrize("object_last", [False, True])
@pytest.mark.parametrize("newline", [b"\n", b"\r\n"])
def test_admin_multiline_entity_preserves_bytes(client, joined, as_, operation, object_last, newline):
    import subprocess

    from workspace_helpers import commit_all

    bare, work = joined
    as_("julien.h")
    path = work / "atlas.yaml"
    # La copie de travail peut être en CRLF (core.autocrlf sous Windows) : partir de LF.
    original = path.read_bytes().replace(b"\r\n", b"\n")
    block = (b"  - id: nordis-it\n    label: Nordis Italie\n"
             b"    perimeter:\n      - entite:equals:IT\n")
    old_list = b"entities: [nordis-fr, nordis-de, nordis-es]\n"
    prefix = b"entities:\n  - nordis-fr\n  - nordis-de\n"
    suffix = b"  - nordis-es\n  - nordis-uk\n"
    new_list = prefix + (suffix + block if object_last else block + suffix)
    before = original.replace(old_list, new_list)
    assert before != original
    path.write_bytes(before.replace(b"\n", newline))
    commit_all(work, "Entité en bloc")
    git(work, "push", "origin", "main")
    assert client.post("/api/workspaces/groupe-nordis/sync").status_code == 200
    state = client.get(ADMIN).json()
    body = {"governance": copy.deepcopy(state["governance"]), "base_digest": state["base_digest"]}
    if operation == "add":
        body["entities_added"] = ["nordis-pt"]
        last = block if object_last else b"  - nordis-uk\n"
        expected = before.replace(last, last + b"  - nordis-pt\n")
    elif operation == "change":
        body["entities_changed"] = [{"id": "nordis-it", "label": "Italie",
                                     "perimeter": ["entite:equals:IT"]}]
        expected = before.replace(block, b"  - {id: nordis-it, label: Italie, perimeter: ['entite:equals:IT']}\n")
    elif operation == "remove_other":
        body["entities_removed"] = ["nordis-uk"]
        expected = before.replace(b"  - nordis-uk\n", b"")
    elif operation == "remove_object":
        body["entities_removed"] = ["nordis-it"]
        expected = before.replace(block, b"")
    else:
        body["governance"]["validators_required"]["canonical"] += 1
        expected = before
    base = git(bare, "rev-parse", "main").strip()
    response = client.post(f"{ADMIN}/governance", json=body)
    assert response.status_code == 201, response.text
    after = subprocess.check_output(["git", "show", "main:atlas.yaml"], cwd=bare)
    assert after == expected.replace(b"\n", newline)
    changed_paths = git(bare, "diff", "--name-only", base, "main").splitlines()
    assert ("atlas.yaml" in changed_paths) == (operation != "governance")
