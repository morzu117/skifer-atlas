"""Ajout d'entités dans les propositions d'administration (plan 0041)."""

import re

import pytest
import yaml
from test_admin import ADMIN, as_, atlas_env, client, joined, save
from workspace_helpers import git, remote

from skifer_atlas.proposals.create import _append_entities

__all__ = ["as_", "atlas_env", "client", "joined", "remote"]


@pytest.fixture(autouse=True)
def memory_vault(monkeypatch):
    monkeypatch.setenv("ATLAS_VAULT", "memory")


def post(client, state, entities):
    return client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                       "base_digest": state["base_digest"], "entities_added": entities})


def test_entity_only_is_merged_and_preserves_every_other_byte(client, joined, as_):
    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    base = git(bare, "rev-parse", "main").strip()
    before = git(bare, "show", "main:atlas.yaml")
    result = post(client, state, ["nordis-uk"])
    assert result.status_code == 201, result.text
    assert result.json()["merged"] is True
    assert result.json()["changes"] == ["Entité « nordis-uk » ajoutée."]
    after = git(bare, "show", "main:atlas.yaml")
    assert after == _append_entities(before, ["nordis-uk"])
    assert after.replace("  - nordis-uk\n", "") == before
    assert yaml.safe_load(after)["entities"] == [*yaml.safe_load(before)["entities"], "nordis-uk"]
    assert client.get(ADMIN).json()["entities"] == [*state["entities"], "nordis-uk"]
    assert "atlas.yaml" in git(bare, "diff", "--name-only", base, "main")
    assert post(client, client.get(ADMIN).json(), []).json()["detail"]["code"] == "no_change"


@pytest.mark.parametrize("entities", [["Nordis"], ["nordis de"], ["groupe"],
                                      ["nordis-fr"], ["nordis-uk", "nordis-uk"]])
def test_invalid_entity_leaves_no_branch(client, joined, as_, entities):
    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    before = git(bare, "show-ref")
    response = post(client, state, entities)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_entity"
    assert any(entity in response.json()["detail"]["message"] for entity in entities)
    assert git(bare, "show-ref") == before


def test_open_proposal_contains_both_paths_and_justification(client, joined, as_):
    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()

    def add_referent(g):
        g["members"][1]["roles"] = [{"role": "referent", "domains": []}]

    assert save(client, state, add_referent).status_code == 201
    state = client.get(ADMIN).json()
    state["governance"]["validators_required"]["canonical"] = 3
    result = post(client, state, ["nordis-uk"])
    assert result.status_code == 201, result.text
    assert result.json()["merged"] is False
    detail = client.get(f"/api/workspaces/groupe-nordis/proposals/{result.json()['id']}").json()
    assert "Entité « nordis-uk » ajoutée." in detail["justification"]
    assert detail["block"]["paths"] == ["governance.yaml", "atlas.yaml"]
    paths = git(bare, "diff", "--name-only", "main", detail["branch"]).splitlines()
    assert "atlas.yaml" in paths and "governance.yaml" in paths


@pytest.mark.parametrize("before,after", [
    ("entities: [a, b] # commentaire\nname: x\n", "entities: [a, b, cc] # commentaire\nname: x\n"),
    ("entities: []\nname: x\n", "entities: [cc]\nname: x\n"),
    ("entities: [a,]\nname: x\n", "entities: [a, cc]\nname: x\n"),
    ("entities: [a]\r\nname: x\r\n", "entities: [a, cc]\r\nname: x\r\n"),
    ("entities:\n  - a # commentaire\nname: x\n", "entities:\n  - a # commentaire\n  - cc\nname: x\n"),
])
def test_yaml_format_is_preserved(before, after):
    assert _append_entities(before, ["cc"]) == after


def test_yaml_reserved_slug_remains_a_string():
    assert yaml.safe_load(_append_entities("entities: []\n", ["no", "null"])) == {
        "entities": ["no", "null"]}


def test_removing_entities_is_not_an_admin_operation(client, joined, as_):
    as_("julien.h")
    state = client.get(ADMIN).json()
    response = client.post(f"{ADMIN}/governance", json={"governance": state["governance"],
                           "base_digest": state["base_digest"], "entities": []})
    assert response.status_code == 422


def test_sync_and_commit_preserve_crlf_bytes(client, joined, as_):
    import subprocess

    from workspace_helpers import commit_all

    bare, work = joined
    as_("julien.h")
    path = work / "atlas.yaml"
    original = path.read_bytes().replace(b"\r\n", b"\n")
    original = original.replace(b"main_branch:", b"  - nordis-it\nmain_branch:")
    path.write_bytes(original.replace(b"\n", b"\r\n"))
    commit_all(work, "Entité distante et fins de ligne")
    git(work, "push", "origin", "main")
    assert client.post("/api/workspaces/groupe-nordis/sync").status_code == 200
    state = client.get(ADMIN).json()
    assert "nordis-it" in state["entities"]
    before = subprocess.check_output(["git", "show", "main:atlas.yaml"], cwd=bare)
    response = post(client, state, ["nordis-uk"])
    assert response.status_code == 201, response.text
    after = subprocess.check_output(["git", "show", "main:atlas.yaml"], cwd=bare)
    assert after.replace(b"  - nordis-uk\r\n", b"") == before
    assert b"\r\n" in after


@pytest.mark.parametrize("value", ["", "null", "~"])
def test_null_entities_are_replaced_without_reformatting(value):
    before = f"name: Espace\nentities: {value} # commentaire\nmain_branch: main\n"
    after = _append_entities(before, ["nordis-uk"])
    assert after == "name: Espace\nentities: [nordis-uk] # commentaire\nmain_branch: main\n"


@pytest.mark.parametrize("blob", [b"entities: texte\n", b"entities: {a: b}\n", b"- une-liste\n",
                                  b"[yaml: invalide", b"\xff"])
def test_invalid_remote_meta_is_refused_without_creating_a_branch(client, joined, as_,
                                                                   monkeypatch, blob):
    from skifer_atlas.proposals import create

    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    before = git(bare, "show-ref")
    monkeypatch.setattr(create, "show_bytes", lambda *args: blob)
    response = post(client, state, ["nordis-uk"])
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "invalid_workspace"
    assert git(bare, "show-ref") == before


@pytest.mark.parametrize("value", ["", "null"])
def test_null_entities_in_workspace_can_be_saved(client, joined, as_, value):
    from workspace_helpers import commit_all

    bare, work = joined
    as_("julien.h")
    path = work / "atlas.yaml"
    before = path.read_text(encoding="utf-8")
    text = re.sub(r"(?m)^entities:.*(?:\n  - .*)*", f"entities: {value} # vide", before)
    path.write_text(text, encoding="utf-8")
    commit_all(work, "Entités nulles")
    git(work, "push", "origin", "main")
    assert client.post("/api/workspaces/groupe-nordis/sync").status_code == 200
    state = client.get(ADMIN).json()
    assert state["entities"] == []
    response = post(client, state, ["nordis-uk"])
    assert response.status_code == 201, response.text
    after = git(bare, "show", "main:atlas.yaml")
    assert after == text.replace(f"entities: {value} # vide", "entities: [nordis-uk] # vide")


@pytest.mark.parametrize("blob", [b"entities: texte\n", b"entities: {a: b}\n", b"- une-liste\n",
                                  b"[yaml: invalide", b"\xff"])
def test_invalid_local_meta_is_reported_by_api(client, joined, as_, blob):
    from skifer_atlas.workspaces import repo_dir

    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    before = git(bare, "show-ref")
    (repo_dir("groupe-nordis") / "atlas.yaml").write_bytes(blob)
    response = post(client, state, ["nordis-uk"])
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "invalid_workspace"
    assert git(bare, "show-ref") == before


def test_omitted_entity_value_without_spaces():
    assert _append_entities("entities:\nname: x\n", ["nordis-uk"]) == (
        "entities: [nordis-uk]\nname: x\n")


def test_entity_object_edit_and_invalid_perimeter(client, joined, as_):
    bare, _ = joined
    as_("julien.h")
    state = client.get(ADMIN).json()
    body = {"governance": state["governance"], "base_digest": state["base_digest"],
            "entities_changed": [{"id": "nordis-de", "label": "Nordis Allemagne",
                                  "perimeter": ["entite:equals:DE"]}]}
    before = git(bare, "show", "main:atlas.yaml")
    bad = {**body, "entities_changed": [{"id": "nordis-de", "perimeter": ["incorrect"]}]}
    assert client.post(f"{ADMIN}/governance", json=bad).status_code == 422
    assert git(bare, "show", "main:atlas.yaml") == before
    result = client.post(f"{ADMIN}/governance", json=body)
    assert result.status_code == 201, result.text
    assert "Entité « nordis-de » : nom « Nordis Allemagne », périmètre entite:equals:DE." in result.json()["changes"]
    after = git(bare, "show", "main:atlas.yaml")
    assert yaml.safe_load(after)["entities"][1] == body["entities_changed"][0]
    old_line = next(line for line in before.splitlines() if "{id: nordis-de," in line)
    new_line = next(line for line in after.splitlines() if "{id: nordis-de," in line)
    assert after.replace(new_line, old_line) == before


def test_entity_metadata_validation_and_yaml_preservation(tmp_path):
    from skifer_atlas.proposals.create import _change_entities
    from skifer_atlas.repo.git import RepoError
    from skifer_atlas.repo.layout import EntityMeta, read_meta

    before = "id: espace\nname: Espace\nentities:\n  - nordis-fr # conservé\n  - nordis-de\nmain_branch: main\n"
    path = tmp_path / "atlas.yaml"
    path.write_text(before, encoding="utf-8")
    assert read_meta(tmp_path).entity_ids == ["nordis-fr", "nordis-de"]
    after = _change_entities(before, [EntityMeta(id="nordis-de", label="Allemagne")])
    assert after.replace("{id: nordis-de, label: Allemagne}", "nordis-de") == before
    path.write_text(after, encoding="utf-8")
    assert read_meta(tmp_path).entity_details[1].label == "Allemagne"
    for value in ("[nordis-fr, nordis-fr]", "[{id: nordis-de, extra: x}]",
                  "[{id: nordis-de, perimeter: [incorrect]}]", "[INVALID]"):
        path.write_text(f"id: espace\nname: Espace\nentities: {value}\n", encoding="utf-8")
        with pytest.raises(RepoError) as caught:
            read_meta(tmp_path)
        assert caught.value.code == "invalid_workspace"


def test_append_after_object_preserves_following_content():
    before = "entities:\n  - id: nordis-de\n    label: Allemagne\nmain_branch: main\n"
    after = _append_entities(before, ["nordis-fr"])
    assert after == before.replace("main_branch:", "  - nordis-fr\nmain_branch:")


def test_entity_edit_preserves_another_multiline_object(client, joined, as_):
    """Plan 0044 : modifier une entrée voisine conserve l'objet en bloc à l'octet près."""
    import subprocess

    from workspace_helpers import commit_all

    bare, work = joined
    as_("julien.h")
    path = work / "atlas.yaml"
    # La copie de travail peut être en CRLF (core.autocrlf sous Windows) : partir de LF.
    original = path.read_bytes().replace(b"\r\n", b"\n")
    before = re.sub(
        rb"(?m)^entities:.*(?:\n  - .*)*\n",
        b"entities:\n  - nordis-fr\n  - id: nordis-it\n    label: Nordis Italie\n"
        b"    perimeter:\n      - entite:equals:IT\n  - nordis-de\n  - nordis-es\n", original)
    assert before != original
    path.write_bytes(before)
    commit_all(work, "Entité au format bloc")
    git(work, "push", "origin", "main")
    assert client.post("/api/workspaces/groupe-nordis/sync").status_code == 200
    state = client.get(ADMIN).json()
    result = client.post(f"{ADMIN}/governance", json={
        "governance": state["governance"], "base_digest": state["base_digest"],
        "entities_changed": [{"id": "nordis-de", "label": "Nordis Allemagne"}]})
    assert result.status_code == 201, result.text
    after = subprocess.check_output(["git", "show", "main:atlas.yaml"], cwd=bare)
    assert after == before.replace(b"  - nordis-de\n", b"  - {id: nordis-de, label: Nordis Allemagne}\n")
