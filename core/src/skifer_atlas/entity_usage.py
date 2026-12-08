"""Références qui interdisent le retrait d'une entité."""

from pathlib import Path

import yaml

from .governance.model import Governance
from .index.build import analyze
from .proposals.status import list_proposals
from .repo.git import RepoError


def entity_usage(root: Path, governance: Governance, workspace_id: str, *,
                 fresh: bool = False) -> tuple[dict, bool]:
    usage: dict[str, list[dict]] = {}

    def add(entity, kind, id_, label):
        if entity:
            usage.setdefault(entity, []).append({"kind": kind, "id": id_, "label": label})

    analysis = analyze(root)
    for entry in analysis.entries:
        if entry.file.kind != "variant":
            continue
        parts = Path(entry.file.path).parts
        if len(parts) != 3:
            continue
        kpi, entity = parts[1], Path(parts[2]).stem
        canonical = analysis.entry(kpi)
        label = canonical.raw.get("label") if canonical and isinstance(canonical.raw, dict) else None
        add(entity, "variant", entry.file.expected_id, label or kpi)
        declared = entry.raw.get("entity") if isinstance(entry.raw, dict) else None
        if isinstance(declared, str) and declared != entity:
            add(declared, "variant", entry.file.expected_id, label or kpi)
    for member in governance.members:
        add(member.entity, "member", member.account, member.name)
    path = root / "access_points.yaml"
    if path.exists():
        try:
            registry = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            for point in registry.get("access_points", []):
                add(point.get("entity"), "access_point", point.get("id"), point.get("id"))
        except (yaml.YAMLError, AttributeError, TypeError) as error:
            raise RepoError("invalid_workspace", "Points d'accès illisibles.") from error
    try:
        proposals = list_proposals(workspace_id, status="open", fetch=fresh)
        for proposal in proposals:
            if proposal.get("document_kind") == "variant":
                add(proposal.get("entity"), "proposal", proposal["id"], proposal["title"])
    except (RepoError, OSError):
        return usage, True
    return usage, False
