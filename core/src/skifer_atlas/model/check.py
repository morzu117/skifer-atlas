"""Contrôle complet d'un document : structure du graphe, puis colonnes (plan 0002)."""

from __future__ import annotations

import re
from collections.abc import Collection
from typing import Any

from .columns import propagate
from .document import KpiDocument
from .errors import Issue, pointer
from .graph import GraphView, Library, structure_issues
from .nodes import COLUMN_PATTERN, Aggregate, CalendarRef, Node


def output_metrics(document, library):
    """Grain commun, composantes physiques et formules au-dessus des agrégats."""
    view = GraphView(document.graph)
    grains = []
    measures = []
    expressions = {}
    seen = set()

    def collect(node):
        if node.id in seen:
            return
        seen.add(node.id)
        if node.type == "metric_op" and node.order == "aggregate_first":
            collect(view.by_id[node.inputs[0]])
            expressions.update((metric.name, metric.expr) for metric in node.metrics)
        elif node.type == "join":
            for parent in view.inputs(node.id):
                collect(view.by_id[parent])
        else:
            if node.type == "kpi_ref":
                upstream = library.kpi(node.kpi, node.version) if library else None
                if upstream is None:
                    return
                node = GraphView(upstream.graph).by_id[upstream.graph.output]
            if isinstance(node, Aggregate):
                grains.append(node.group_by)
                measures.extend(name for _, name, _ in node.measures)

    output = view.by_id[view.output]
    if output.type in ("aggregate", "metric_op"):
        collect(output)
    grain = grains[0] if grains and all(g == grains[0] for g in grains) else []
    return grain, measures, expressions


def _metric_issues(document: KpiDocument, output: Node, columns: Collection[str] | None, library) -> list[Issue]:
    dimensions, components, expressions = output_metrics(document, library)
    measures = [*components, *expressions]
    issues: list[Issue] = []
    if document.entity_column and document.entity_column not in dimensions:
        issues.append(Issue("/entity_column", output.id, "invalid_entity_column",
                            f"« {document.entity_column} » doit figurer dans le group_by de {output.id}."))
    declared: set[str] = set()
    for index, metric in enumerate(document.metrics or []):
        path = pointer(["metrics", index, "name"])
        if metric.name not in measures:
            issues.append(Issue(path, output.id, "unknown_metric_measure",
                                f"« {metric.name} » ne désigne aucune mesure de l’agrégat de sortie."))
        if metric.name in declared:
            issues.append(Issue(path, output.id, "duplicate_metric",
                                f"La métrique « {metric.name} » est déclarée plusieurs fois."))
        declared.add(metric.name)
        for position, name in enumerate(metric.non_additive_dimensions or []):
            if columns is not None and name not in columns:
                issues.append(Issue(pointer(["metrics", index, "non_additive_dimensions", position]),
                                    output.id, "unknown_non_additive_dimension",
                                    f"« {name} » ne désigne aucune colonne de sortie."))
    for name in measures:
        if name not in declared:
            issues.append(Issue("/metrics", output.id, "missing_metric",
                                f"Le sens de la mesure de sortie « {name} » reste à déclarer.", "info"))
    return issues


def check_document(document: Any, library: Library | None = None) -> list[Issue]:
    """Contrôle un concept ou un KPI ; une variante se contrôle après `resolve`."""
    if getattr(document, "kind", None) == "variant":
        raise TypeError("Une variante se contrôle une fois résolue sur son canonique.")
    if document.graph is None:
        return []
    issues = structure_issues(document, library)
    view = GraphView(document.graph)
    if isinstance(document, KpiDocument):
        calendar = document.semantics.calendar
        if isinstance(calendar, CalendarRef) and not re.fullmatch(COLUMN_PATTERN, calendar.key):
            issues.append(Issue("/semantics/calendar/key", None, "calendar_key_not_sql_identifier",
                                f"La clé de calendrier « {calendar.key} » doit être un identifiant SQL "
                                "pour l’export.", "warning"))
    if view.is_dag():
        schemas, column_issues = propagate(document, library)
        issues.extend(column_issues)
        if isinstance(document, KpiDocument):
            issues.extend(_metric_issues(document, view.by_id[view.output], schemas.get(view.output), library))
    return issues


def has_errors(issues: list[Issue]) -> bool:
    return any(issue.severity == "error" for issue in issues)
