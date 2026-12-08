"""Créer une proposition : branche, commit, pull request (plan 0006).

Le commit est construit à côté du clone, puis contrôlé sur une extraction de l'arbre
proposé, avec tout l'espace autour (`kpi_ref`, canoniques, tags). Rien n'est poussé si
le document est refusé. La version du document est celle qui sera fusionnée (base + 1) :
les validateurs approuvent exactement ce qui entrera dans la branche principale.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

import yaml

from ..connectors.access_points import FILE as ACCESS_POINTS_FILE
from ..connectors.access_points import (
    AccessPoint,
    dump_access_points,
    parse_access_points,
    validate_access_points,
)
from ..diff import DiffContext, diff
from ..governance.codeowners import PATH as CODEOWNERS_PATH
from ..governance.codeowners import OwnedDocument, generate
from ..governance.model import (
    dump_governance,
    parse_governance,
    space_referents,
    validate_governance,
)
from ..governance.rules import requirement
from ..index.build import Analysis, Entry, analyze
from ..model.document import validate_data
from ..model.identity import identity_issues
from ..model.io import dump_data, read_yaml
from ..model.resolve import ResolvedGraph, resolve
from ..repo.git import RepoError, show_bytes
from ..repo.layout import (
    GOVERNANCE_FILE,
    META_FILE,
    SLUG,
    EntityMeta,
    WorkspaceMeta,
    document_path,
    read_meta,
    variant_path,
)
from .common import (
    Context,
    checkout,
    commit_files,
    open_context,
    push,
    remote_branches,
    render_body,
    review_domain,
)

# Fichiers partagés de l'espace, approuvés par un référent d'espace et sans version.
SHARED_FILES = {"governance": GOVERNANCE_FILE, "access_points": ACCESS_POINTS_FILE}
MAX_DIFFERENCES = 200  # au-delà, seul le résumé figure dans le corps de la PR


def _issues(issues: list) -> list[dict]:
    return [i.to_dict() for i in issues]


def _mapping(value: Any) -> dict:
    return value if isinstance(value, dict) else {}


def _target(raw: dict) -> dict:
    """Ce que désigne le document : identifiant, chemin, entité, KPI d'une variante."""
    kind = raw.get("kind")
    product = _mapping(raw.get("data_product"))
    if kind in ("concept", "kpi"):
        document_id = product.get("id")
        if not isinstance(document_id, str) or not _slug(document_id):
            raise RepoError("invalid_document", "Identifiant de document invalide.")
        return {"kind": kind, "id": document_id, "path": document_path(kind, document_id),
                "entity": None, "kpi_id": document_id if kind == "kpi" else None}
    if kind == "variant":
        kpi_id, entity = _mapping(raw.get("variant_of")).get("id"), raw.get("entity")
        if not (isinstance(kpi_id, str) and isinstance(entity, str) and _slug(kpi_id)
                and _slug(entity)):
            raise RepoError("invalid_document", "Une variante doit désigner son KPI "
                            "(`variant_of.id`) et son entité (`entity`).")
        return {"kind": "variant", "id": f"{kpi_id}--{entity}",
                "path": variant_path(kpi_id, entity), "entity": entity, "kpi_id": kpi_id}
    raise RepoError("invalid_document", "Type de document inconnu : concept, kpi ou variant.")


def _slug(value: str) -> bool:
    return re.match(SLUG, value) is not None


def current_version(context: Context, path: str) -> int | None:
    text = context.show(path)
    if text is None:
        return None
    raw, _ = read_yaml(text)
    version = _mapping(_mapping(raw).get("data_product")).get("version")
    return version if isinstance(version, int) else None


def _check_base(current: int | None, base_version: int | None, document_id: str) -> None:
    if current != base_version:
        if current is None:
            message = f"« {document_id} » n'existe plus sur la branche principale."
        elif base_version is None:
            message = f"« {document_id} » existe déjà (v{current}) : partir de cette version."
        else:
            message = (f"La base v{base_version} de « {document_id} » n'est plus la version "
                       f"courante (v{current}) : repartir de la version courante.")
        raise RepoError("stale_base", message)


def _branch(context: Context, stem: str) -> str:
    taken = remote_branches(context, f"prop/{stem}-")
    n = 1
    while f"prop/{stem}-{n}" in taken:
        n += 1
    return f"prop/{stem}-{n}"


def _nature(target: dict, entry: Entry) -> str:
    if target["kind"] != "variant":
        return "new_version"
    if entry.raw.get("mode") == "from_scratch":
        return "from_scratch"
    return "undeclared" if entry.undeclared_count else "declared_point"


def _domain(target: dict, analysis: Analysis, entry: Entry) -> str | None:
    source = entry if target["kind"] != "variant" else analysis.entry(target["kpi_id"])
    domain = _mapping(source.raw.get("data_product")).get("domain") if source else None
    return domain if isinstance(domain, str) else None


def _diff(context: Context, target: dict, analysis: Analysis, entry: Entry) -> dict | None:
    """Écarts classés : contre la version courante pour un canonique, contre le canonique
    désigné pour une variante. None pour une création ou un concept sans graphe."""
    document = entry.document
    if target["kind"] == "variant":
        canonical = analysis.library.kpi(document.variant_of.id, document.variant_of.version)
        if canonical is None:
            return None
        base, other = ResolvedGraph(canonical), resolve(document, canonical, analysis.library)
        relation = document.mode
    else:
        text = context.show(target["path"])
        previous = validate_data(read_yaml(text)[0]).document if text else None
        if previous is None or previous.graph is None or document.graph is None:
            return None
        base, other, relation = ResolvedGraph(previous), ResolvedGraph(document), "version"
    report = diff(base, other, DiffContext(relation, analysis.library))
    differences = [{
        "node": d.node_ref.base if d.node_ref else None, "node_type": d.node_type,
        "kind": d.kind, "classification": d.classification, "severity": d.severity,
        "message": d.message,
    } for d in report.differences]
    return {"relation": relation, "identical": report.identical,
            "summary": report.summary.model_dump(),
            "differences": differences[:MAX_DIFFERENCES],
            "truncated": len(differences) > MAX_DIFFERENCES}


def _title(target: dict, entry: Entry, analysis: Analysis, version: int) -> str:
    if target["kind"] == "variant":
        kpi = analysis.entry(target["kpi_id"])
        label = (kpi.raw.get("label") if kpi else None) or target["kpi_id"]
        return f"{label} — {target['entity']} v{version}"
    return f"{entry.raw.get('label') or target['id']} v{version}"


def _open_pull(context: Context, stem: str, commit: str, title: str, justification: str,
               block: dict) -> dict:
    branch = _branch(context, stem)
    push(context, f"{commit}:refs/heads/{branch}")
    pull = context.host.create_pull_request(branch, title, render_body(justification, block))
    from .status import describe  # évite un import circulaire

    return describe(context, pull)


def create_proposal(workspace_id: str, document_yaml: str, justification: str,
                    base_version: int | None) -> dict:
    context = open_context(workspace_id, sync=True)
    context.require("contributeur")
    raw, issues = read_yaml(document_yaml)
    if issues or not isinstance(raw, dict):
        raise RepoError("invalid_document", "Le document n'est pas un YAML lisible.",
                        _issues(issues))
    target = _target(raw)
    identity = identity_issues(raw, read_meta(context.repo).entity_ids)
    if identity:
        raise RepoError(identity[0].code, identity[0].message, _issues(identity))
    current = current_version(context, target["path"])
    _check_base(current, base_version, target["id"])
    version = (current or 0) + 1
    raw.setdefault("data_product", {})["version"] = version
    content = dump_data(raw)
    commit = commit_files(context.repo, context.base, {target["path"]: content},
                          f"{target['id']} v{version}\n\n{justification.strip()}")
    with checkout(context.repo, commit) as root:
        analysis = analyze(root, context.repo)
    entry = analysis.entry(target["id"])
    errors = [i for i in entry.issues if i.severity == "error"]
    if entry.document is None or errors:
        raise RepoError("invalid_document", "Le document est refusé : corriger les erreurs "
                        "avant de proposer.", _issues(errors or entry.issues))
    nature = _nature(target, entry)
    domain = _domain(target, analysis, entry)
    need = requirement(context.governance, nature,
                       review_domain(context, target, base_version, domain))
    title = _title(target, entry, analysis, version)
    block = {
        "schema_version": 1, "target": target, "nature": nature, "domain": domain,
        "base_version": base_version, "version": version, "mention": need.mention,
        "diff": _diff(context, target, analysis, entry),
        "warnings": _issues([i for i in entry.issues if i.severity != "error"]),
    }
    stem = target["id"] if target["kind"] != "variant" else \
        f"{target['kpi_id']}-{target['entity']}"
    if target["kind"] != "variant":
        stem += "-canonical"
    return _open_pull(context, stem, commit, title, justification, block)


def owned_documents(analysis: Analysis) -> list[OwnedDocument]:
    return [OwnedDocument(e.file.path, e.file.kind,
                          _mapping(e.raw.get("data_product")).get("domain"))
            for e in analysis.entries if e.file.kind in ("concept", "kpi")]


def _append_entities(text: str, added: list[str]) -> str:
    """Ajoute à la séquence YAML sans reformater le reste du fichier."""
    added = [item if yaml.safe_load(item) == item else f"'{item}'" for item in added]
    root = yaml.compose(text)
    if not isinstance(root, yaml.MappingNode):
        raise RepoError("invalid_workspace", "« atlas.yaml » doit être un mapping YAML.")
    node = next((value for key, value in root.value if key.value == "entities"), None)
    newline = "\r\n" if "\r\n" in text else "\n"
    if node is None:
        return text + ("" if not text or text.endswith(("\n", "\r")) else newline) + \
            "entities:" + newline + "".join(f"- {item}{newline}" for item in added)
    if isinstance(node, yaml.ScalarNode) and node.tag == "tag:yaml.org,2002:null":
        start, end = node.start_mark.index, node.end_mark.index
        if start == end:  # valeur omise : le marqueur précède les espaces après « : »
            if text[start:start + 1] in (" ", "\t"):
                start += 1
                end += 1
            else:
                return text[:start] + " [" + ", ".join(added) + "]" + text[end:]
            suffix = " " if text[end:end + 1] == "#" else ""
            return text[:start] + "[" + ", ".join(added) + "]" + suffix + text[end:]
        return text[:start] + "[" + ", ".join(added) + "]" + text[end:]
    if not isinstance(node, yaml.SequenceNode):
        raise RepoError("invalid_workspace", "« entities » dans atlas.yaml doit être une liste.")
    if node.flow_style:
        index = node.end_mark.index - 1
        separator = (" " if text[node.start_mark.index:index].rstrip().endswith(",") else ", ") \
            if node.value else ""
        return text[:index] + separator + ", ".join(added) + text[index:]
    last = node.value[-1]
    end = text.find("\n", max(last.start_mark.index, last.end_mark.index - 1))
    index = len(text) if end < 0 else end + 1
    indent = " " * (last.start_mark.column - 2)
    prefix = newline if end < 0 else ""
    return text[:index] + prefix + "".join(f"{indent}- {item}{newline}" for item in added) + text[index:]


def _change_entities(text: str, changes: list[EntityMeta]) -> str:
    """Remplace seulement les entrées modifiées de la séquence YAML."""
    root = yaml.compose(text)
    node = next((v for k, v in root.value if k.value == "entities"), None)
    replacements = {e.id: e for e in changes}
    edits = []
    if isinstance(node, yaml.SequenceNode):
        for item in node.value:
            entity_id = (item.value if isinstance(item, yaml.ScalarNode) else
                         next((v.value for k, v in item.value if k.value == "id"), None))
            if entity_id not in replacements:
                continue
            entity = replacements[entity_id]
            value = entity.model_dump(exclude_none=True, exclude_defaults=True)
            if not value.get("label") and not value.get("perimeter"):
                value = entity.id
            rendered = yaml.safe_dump(value, allow_unicode=True, default_flow_style=True,
                                      sort_keys=False, width=100000).strip()
            rendered = rendered.removesuffix("\n...")
            end = item.end_mark.index
            while end > item.start_mark.index and text[end - 1] in "\r\n ":
                end -= 1
            edits.append((item.start_mark.index, end, rendered))
    for start, end, rendered in reversed(edits):
        text = text[:start] + rendered + text[end:]
    return text


def _remove_entities(text: str, removed: list[str]) -> str:
    """Retire uniquement les entrées de la séquence et leur séparateur."""
    for entity in removed:
        root = yaml.compose(text)
        node = next((v for k, v in root.value if k.value == "entities"), None)
        if not isinstance(node, yaml.SequenceNode):
            continue
        for index, item in enumerate(node.value):
            entity_id = (item.value if isinstance(item, yaml.ScalarNode) else
                         next((v.value for k, v in item.value if k.value == "id"), None))
            if entity_id != entity:
                continue
            if node.flow_style:
                start, end = item.start_mark.index, item.end_mark.index
                if len(node.value) > 1 and index < len(node.value) - 1:
                    end = node.value[index + 1].start_mark.index
                elif index:
                    start = node.value[index - 1].end_mark.index
                text = text[:start] + text[end:]
            else:
                start = text.rfind("\n", 0, item.start_mark.index) + 1
                end = item.end_mark.index
                if isinstance(item, yaml.MappingNode) and not item.flow_style:
                    end = text.rfind("\n", 0, end) + 1 if end < len(text) else end
                elif end and text[end - 1] == "\n":
                    pass
                else:
                    newline = text.find("\n", end)
                    end = len(text) if newline < 0 else newline + 1
                text = text[:start] + text[end:]
                if len(node.value) == 1:
                    # Une séquence vide doit rester une liste YAML.
                    colon = text.rfind(":", 0, start)
                    text = text[:colon + 1] + " []" + text[colon + 1:]
            break
    return text


def create_governance_proposal(workspace_id: str, governance_data: dict,
                               justification: str, base_digest: str | None = None,
                               entities_added: list[str] | None = None,
                               entities_changed: list[dict] | None = None,
                               entities_removed: list[str] | None = None) -> dict:
    """Nouvelle gouvernance, avec `CODEOWNERS` régénéré dans le même commit.

    `base_digest` : empreinte de `governance.yaml` lue par l'écran d'administration
    (0017) ; si la branche principale a changé depuis, `stale_base`."""
    context = open_context(workspace_id, sync=True)
    if context.account not in space_referents(context.governance):
        raise RepoError("forbidden", "Seul un référent de l'espace propose une modification "
                        "de la gouvernance.")
    current = context.show(GOVERNANCE_FILE) or ""
    if base_digest is not None and _digest(current) != base_digest:
        raise RepoError("stale_base", f"{GOVERNANCE_FILE} a changé sur la branche principale "
                        "depuis son ouverture : recharger les paramètres.")
    governance, issues = validate_governance(governance_data)
    if governance is None:
        raise RepoError("invalid_governance", "La gouvernance proposée est refusée.",
                        _issues(issues))
    entities_added = entities_added or []
    try:
        meta_text = show_bytes(context.repo, context.base, META_FILE).decode("utf-8")
        meta = yaml.safe_load(meta_text)
    except RepoError as error:
        if error.code != "not_found":
            raise
        raise RepoError("invalid_workspace", "« atlas.yaml » est introuvable.") from error
    except (UnicodeError, yaml.YAMLError) as error:
        raise RepoError("invalid_workspace", "« atlas.yaml » est illisible ou invalide.") from error
    if not isinstance(meta, dict):
        raise RepoError("invalid_workspace", "« atlas.yaml » doit être un mapping YAML.")
    if meta.get("entities") is None:
        meta["entities"] = []
    try:
        parsed = WorkspaceMeta.model_validate(meta)
    except ValueError as error:
        raise RepoError("invalid_workspace", f"« atlas.yaml » invalide : {error}") from error
    seen = set(parsed.entity_ids) | {"groupe"}
    for entity in entities_added:
        if not re.fullmatch(SLUG, entity) or entity in seen:
            raise RepoError("invalid_entity", f"Entité invalide ou déjà présente : « {entity} ».")
        seen.add(entity)
    changed = []
    changed_ids = set()
    for raw in entities_changed or []:
        try:
            entity = EntityMeta.model_validate(raw)
        except ValueError as error:
            raise RepoError("invalid_entity", f"Entité invalide : {raw} : {error}") from error
        if entity.id not in seen - {"groupe"} or entity.id in changed_ids:
            raise RepoError("invalid_entity", f"Entité inconnue ou dupliquée : « {entity.id} ».")
        changed_ids.add(entity.id)
        changed.append(entity)
    removed = entities_removed or []
    if len(set(removed)) != len(removed) or any(e not in parsed.entity_ids or e in changed_ids for e in removed):
        raise RepoError("invalid_entity", "Entité à retirer inconnue, dupliquée ou modifiée.")
    if removed:
        from ..entity_usage import entity_usage

        with checkout(context.repo, context.base) as root:
            usage, unknown = entity_usage(root, governance, workspace_id, fresh=True)
        for entity in removed:
            refs = usage.get(entity, []) + ([{"kind": "proposal", "id": None,
                                            "label": "propositions inaccessibles"}] if unknown else [])
            if refs:
                raise RepoError("entity_in_use", f"Entité « {entity} » encore utilisée.", refs)
    old = {e.id: e for e in parsed.entity_details}
    changed = [e for e in changed if e.id not in old or e != old[e.id]]
    if governance == parse_governance(current)[0] and not entities_added and not changed and not removed:
        raise RepoError("no_change", "La gouvernance proposée est identique à la gouvernance "
                        "en vigueur.")
    with checkout(context.repo, context.base) as root:
        documents = owned_documents(analyze(root, context.repo))
    files = {GOVERNANCE_FILE: dump_governance(governance),
             CODEOWNERS_PATH: generate(governance, documents)}
    if entities_added or changed or removed:
        updated = _append_entities(meta_text, entities_added) if entities_added else meta_text
        if changed:
            updated = _change_entities(updated, changed)
        files[META_FILE] = _remove_entities(updated, removed) if removed else updated
    title = "Gouvernance de l'espace"
    commit = commit_files(context.repo, context.base, files,
                          f"Gouvernance\n\n{justification.strip()}")
    block = {
        "schema_version": 1,
        "target": {"kind": "governance", "id": "governance", "path": GOVERNANCE_FILE,
                   "entity": None, "kpi_id": None},
        "nature": "governance", "domain": None, "base_version": None, "version": None,
        "base_digest": _digest(current), "mention": None, "diff": None,
        "warnings": _issues([i for i in issues if i.severity != "error"]),
    }
    if entities_added or changed or removed:
        block["paths"] = [GOVERNANCE_FILE, META_FILE]
    return _open_pull(context, "governance", commit, title, justification, block)


def create_access_point_proposal(workspace_id: str, access_point: dict,
                                 justification: str) -> dict:
    """Ajoute ou remplace un point d'accès dans `access_points.yaml` (sans secret)."""
    context = open_context(workspace_id, sync=True)
    context.require("contributeur")
    current = context.show(ACCESS_POINTS_FILE) or ""
    registry, issues = parse_access_points(current, None)
    if registry is None:
        raise RepoError("invalid_access_points", f"{ACCESS_POINTS_FILE} de la branche "
                        "principale est invalide.", _issues(issues))
    point_id = access_point.get("id") if isinstance(access_point, dict) else None
    existing = registry.get(point_id) if isinstance(point_id, str) else None
    if existing is not None and access_point.get("platform") != existing.platform:
        raise RepoError("invalid_access_point", "La plateforme d’un point d’accès existant ne peut pas changer.")
    points = [p.model_dump(mode="json", by_alias=True, exclude_none=True)
              for p in registry.access_points if p.id != point_id]
    raw = {"schema_version": 1, "access_points": [*points, access_point]}
    proposed, issues = validate_access_points(raw, context.governance)
    if proposed is None:
        raise RepoError("invalid_access_point", "Le point d'accès est refusé.", _issues(issues))
    point: AccessPoint = proposed.get(point_id)
    replaced = registry.get(point_id) is not None
    title = f"Point d'accès {point.id} ({point.platform})"
    commit = commit_files(context.repo, context.base,
                          {ACCESS_POINTS_FILE: dump_access_points(proposed)},
                          f"{title}\n\n{justification.strip()}")
    block = {
        "schema_version": 1,
        "target": {"kind": "access_points", "id": point.id, "path": ACCESS_POINTS_FILE,
                   "entity": point.entity, "kpi_id": None},
        "nature": "access_points", "domain": None, "base_version": None, "version": None,
        "base_digest": _digest(current), "mention": None, "diff": None,
        "replaced": replaced, "warnings": [],
    }
    return _open_pull(context, f"access-point-{point.id}", commit, title, justification, block)


def remove_access_point_proposal(workspace_id: str, point_id: str, justification: str) -> dict:
    context = open_context(workspace_id, sync=True)
    context.require("contributeur")
    current = context.show(ACCESS_POINTS_FILE) or ""
    registry, issues = parse_access_points(current, None)
    if registry is None:
        raise RepoError("invalid_access_points", f"{ACCESS_POINTS_FILE} de la branche principale est invalide.", _issues(issues))
    point = registry.get(point_id)
    if point is None:
        raise RepoError("not_found", "Point d'accès inconnu.")
    raw = {"schema_version": 1, "access_points": [
        p.model_dump(mode="json", by_alias=True, exclude_none=True)
        for p in registry.access_points if p.id != point_id]}
    proposed, issues = validate_access_points(raw, context.governance)
    if proposed is None:
        raise RepoError("invalid_access_points", "Le registre est invalide.", _issues(issues))
    title = f"Retrait du point d'accès {point_id}"
    commit = commit_files(context.repo, context.base, {ACCESS_POINTS_FILE: dump_access_points(proposed)},
                          f"{title}\n\n{justification.strip()}")
    block = {"schema_version": 1,
             "target": {"kind": "access_points", "id": point_id, "path": ACCESS_POINTS_FILE,
                        "entity": point.entity, "kpi_id": None},
             "nature": "access_points", "domain": None, "base_version": None, "version": None,
             "base_digest": _digest(current), "mention": None, "diff": None,
             "removed": True, "warnings": []}
    return _open_pull(context, f"access-point-{point_id}", commit, title, justification, block)


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
