"""Contrôles d'identité partagés par l'éditeur et les propositions."""

from typing import Any

from .errors import Issue


def identity_issues(raw: Any, entities: list[str], opened_id: str | None = None) -> list[Issue]:
    if not isinstance(raw, dict):
        return []
    product = raw.get("data_product")
    document_id = product.get("id") if isinstance(product, dict) else None
    issues = []
    if raw.get("kind") == "variant":
        variant_of = raw.get("variant_of")
        kpi_id = variant_of.get("id") if isinstance(variant_of, dict) else None
        entity = raw.get("entity")
        if all(isinstance(value, str) and value for value in (document_id, kpi_id, entity)):
            expected = f"{kpi_id}--{entity}"
            if document_id != expected:
                issues.append(Issue("/data_product/id", None, "identity_mismatch",
                                    f"L'identifiant {document_id} ne correspond pas à l'entité "
                                    f"{entity} : attendu {expected}."))
        if isinstance(entity, str) and entity and entity not in entities:
            issues.append(Issue("/entity", None, "invalid_entity",
                                f"L'entité « {entity} » n'appartient pas à l'espace."))
    if opened_id and isinstance(document_id, str) and document_id != opened_id:
        issues.append(Issue("/data_product/id", None, "identity_mismatch",
                            f"L'identifiant {document_id} ne correspond pas au document ouvert "
                            f"{opened_id}."))
    return issues
