"""Export local d'un KPI ou de sa déclinaison au contrat atlas-export/v1 (plan 0049)."""

from __future__ import annotations

import hashlib
import re
import tempfile
from pathlib import Path

import sqlglot
import yaml
from jsonschema import Draft7Validator, ValidationError
from skifer.core.ir import parse_to_ir
from skifer.core.sql_compiler import capability_report
from skifer.semantic.atlas_export import check_export
from skifer.semantic.json_schema import generate_semantic_json_schema
from skifer.semantic.validator import SemanticValidator
from sqlglot import exp

from . import __version__
from .compile import CompileError, Scope, compile_document, parse_calendar
from .compile.scope import perimeter_filters
from .model.check import check_document, has_errors
from .model.columns import propagate
from .model.document import KpiDocument
from .model.errors import DocumentError
from .model.functions import parse_sql
from .model.graph import GraphView, Library
from .model.io import dump_document, load_document, read_yaml
from .model.nodes import COLUMN_PATTERN, SLUG_PATTERN, TODO, Aggregate, CalendarRef
from .model.resolve import resolve_graph
from .repo.git import RepoError, head, run_git, show_bytes
from .repo.layout import WorkspaceMeta
from .repo.versions import tag_name

FORMAT = "atlas-export/v1"
TARGETS = ("duckdb", "databricks", "snowflake", "fabric")


class ExportError(ValueError):
    """Refus du contrat v1 avant la remise du dossier."""


def _yaml(data: dict) -> bytes:
    return yaml.safe_dump(data, sort_keys=True, allow_unicode=True, line_break="\n").encode()


def _clean_commit(root: Path) -> str:
    if run_git(["status", "--porcelain", "--untracked-files=all"], root):
        raise ExportError("Arbre Git non propre : valider les changements avant l’export.")
    return head(root)


def _tracked(root: Path, relative: str) -> Path:
    entry = run_git(["ls-tree", "HEAD", "--", relative], root)
    if not entry.startswith(("100644 blob ", "100755 blob ")):
        raise ExportError(f"{relative} doit être un fichier de l’espace suivi à HEAD.")
    return root / relative


def _members(root: Path, column: str, selected: str | None) -> tuple[list[str], tuple[str, ...]]:
    raw, issues = read_yaml(_tracked(root, "atlas.yaml").read_text(encoding="utf-8"))
    if issues or not isinstance(raw, dict):
        raise ExportError("atlas.yaml : " + (issues[0].message if issues else "mapping attendu."))
    wanted = None if selected is None else set(selected.split(","))
    perimeters = []
    owners: dict[str, str] = {}
    # Lire l'opérateur écrit dans l'espace. ConditionText normalise aussi des alias
    # et des séparateurs admis en comparaison qui ne font pas partie du contrat v1.
    declarations = raw.get("entities") or []
    if not isinstance(declarations, list):
        raise ExportError("atlas.yaml : entities doit être une liste.")
    for item in declarations:
        entity = item.get("id") if isinstance(item, dict) else item
        if not isinstance(entity, str) or (wanted is not None and entity not in wanted):
            continue
        conditions = item.get("perimeter") if isinstance(item, dict) else None
        condition = conditions[0] if isinstance(conditions, list) and len(conditions) == 1 else None
        if not isinstance(condition, str) or not condition.startswith(
            (f"{column}:equals:", f"{column}:in:")
        ):
            raise ExportError(f"Périmètre de {entity} : une condition equals ou in sur {column} est requise.")
        perimeters.append(condition)
        _, operator, operand = condition.split(":", 2)
        values = operand.split(",") if operator == "in" else [operand]
        if any(not v.strip() for v in values) or (operator == "in" and ";" in operand):
            raise ExportError(f"Périmètre de {entity} : liste de valeurs invalide.")
        for raw_value in values:
            value = raw_value.strip()
            if value in owners:
                raise ExportError(f"Périmètre de {entity} : « {value} » figure déjà chez {owners[value]}.")
            owners[value] = entity
    meta = WorkspaceMeta.model_validate(raw)
    if wanted is not None and (unknown := wanted.difference(meta.entity_ids)):
        raise ExportError(f"--entities : entité inconnue {sorted(unknown)!r}.")
    if not owners:
        raise ExportError("entities : aucune entité attendue dans l’espace.")
    return list(owners), tuple(perimeters)


def _expressions(node):
    if node.type == "compute":
        yield node.expr
    elif node.type == "metric_op":
        yield from (metric.expr for metric in node.metrics)
    conditions = ([node.condition] if node.type == "filter" else
                  getattr(node, "having", ()) or ())
    for condition in conditions:
        if not isinstance(condition, str):
            yield condition.expr


def _graph_inputs(root: Path, document: KpiDocument, definition: bytes,
                  target: str) -> tuple[Library, dict[str, tuple[int, bytes]]]:
    """Charge uniquement les références du graphe à exporter, aux versions demandées."""
    library = Library([document])
    definitions = {document.data_product.id: (document.data_product.version, definition)}
    pending = [document]
    while pending:
        current = pending.pop()
        for node in current.graph.nodes:
            if node.type == "source" and node.platform != target:
                raise ExportError(f"Source {node.id} ({node.table}) sur {node.platform}, cible {target}.")
            if node.type == "deduplicate" or any(
                isinstance(window.this, (exp.RowNumber, exp.Rank, exp.DenseRank, exp.PercentRank, exp.CumeDist, exp.Ntile,
                                         exp.FirstValue, exp.LastValue, exp.NthValue, exp.Lag, exp.Lead))
                for expression in _expressions(node)
                for window in parse_sql(expression).find_all(exp.Window)
            ):
                raise ExportError(f"Nœud {node.id} : la ligne de rang k exige le chemin pipeline.")
            if node.type == "kpi_ref":
                if node.kpi in definitions:
                    version, _ = definitions[node.kpi]
                    if version != node.version:
                        raise ExportError(f"Le graphe utilise le KPI « {node.kpi} » en v{version} et v{node.version}.")
                    continue
                path = f"kpis/{node.kpi}.yaml"
                data = _tracked(root, path).read_bytes()
                dependency = load_document(data.decode("utf-8"))
                if dependency.data_product.version != node.version:
                    tag = tag_name(node.kpi, node.version)
                    try:
                        data = show_bytes(root, f"refs/tags/{tag}", "./" + path)
                    except RepoError as error:
                        raise ExportError(f"Version {node.version} de « {node.kpi} » introuvable.") from error
                    dependency = load_document(data.decode("utf-8"))
                if (not isinstance(dependency, KpiDocument) or dependency.data_product.id != node.kpi
                        or dependency.data_product.version != node.version):
                    raise ExportError(f"{node.id} : référence {node.kpi} v{node.version} introuvable.")
                library.add(dependency)
                definitions[node.kpi] = (node.version, data)
                pending.append(dependency)
    return library, definitions


def _output(document: KpiDocument) -> tuple[Aggregate, str, list[dict]]:
    output = GraphView(document.graph).by_id[document.graph.output]
    if not isinstance(output, Aggregate):
        raise ExportError(f"{output.id} : le contrat exige un agrégat de sortie.")
    column = document.entity_column
    if column is None or column not in output.group_by:
        raise ExportError(f"entity_column doit désigner une colonne du group_by de {output.id}.")
    periods = [name for name in output.group_by if name != column]
    if len(periods) != 1:
        raise ExportError(f"{output.id} : le group_by doit contenir une seule dimension de temps avec {column}.")
    if document.completeness is None:
        raise ExportError("completeness manque dans le KPI.")
    declared = {metric.name: metric for metric in document.metrics or ()}
    measures = []
    for _, name, _ in output.measures:
        if name not in declared:
            raise ExportError(f"{output.id} : la mesure « {name} » manque dans metrics.")
        metric = declared[name].model_dump(exclude_none=True)
        if metric["unit"] == "currency":
            if not document.semantics.currency:
                raise ExportError(f"La métrique « {name} » exige semantics.currency.")
            metric["currency"] = document.semantics.currency
        measures.append(metric)
    return output, periods[0], measures


def _calendar_file(calendar):
    data = {"key": calendar.key, "version": calendar.version, "periods": []}
    if calendar.grains:
        data.update(grains=list(calendar.grains), timezone=calendar.timezone)
    for period in calendar.periods:
        row = {"name": period.name, "start": period.start.isoformat(), "end": period.end.isoformat()}
        if period.grain:
            row.update(grain=period.grain, value=period.value.isoformat())
        data["periods"].append(row)
    return _yaml(data)


def _calendar_entry(document, calendar, joins, path):
    entry = {"key": calendar.key, "path": path}
    dates = {}
    for join in joins:
        if (join.calendar != calendar.key or
                ("relation" in entry and entry["relation"] != join.relation)):
            raise ExportError(f"semantics.calendar : plusieurs relations calendrier pour {document.data_product.id}.")
        entry.update(requested_grain=join.grain, relation=join.relation)
        if not join.timezone or calendar.timezone != join.timezone:
            raise ExportError(f"Fuseau de {join.input_relation}.{join.column} incompatible avec {calendar.key}.")
        dates[join.input_relation, join.column] = {
            "relation": join.input_relation, "column": join.column, "timezone": join.timezone}
    return entry, list(dates.values())


def _model(document, key, relation, dimensions, types, measures):
    attributes = []
    for name in dimensions:
        kind = types[name]
        attribute = {"name": name, "sql": name, "type": {"decimal": "float", "double": "float"}.get(kind, kind)}
        if kind == "date":
            if document.semantics.timezone == TODO:
                raise ExportError(f"semantics.timezone manque pour la dimension {name}.")
            attribute["timezone"] = document.semantics.timezone
        attributes.append(attribute)
    metrics = []
    for measure in measures:
        # La vue contient une ligne par grain. Seules les dimensions sommables peuvent
        # être regroupées par le moteur, selon l'additivité déclarée.
        metric = {k: v for k, v in measure.items() if k in ("name", "additivity", "non_additive_dimensions")}
        metrics.append(dict(metric, sql=measure["name"], type="sum"))
    return {"models": [{
        "name": key, "key": key, "table": relation, "calendar": document.semantics.calendar.key,
        "metadata": {"delivered_by": FORMAT, "atlas_manifest": "../export.yaml"},
        "description": document.data_product.description or document.label,
        "dimensions": attributes, "metrics": metrics,
        "entities": [{"name": "observation", "type": "primary", "key": list(dimensions)}],
        "grain": ["observation"],
    }]}


def _bridge(document, key, relation, dimensions, period, members, types):
    product = document.data_product
    data_product = {"id": product.id, "version": f"{product.version}.0.0", "owner": product.owner}
    if product.description and product.description.strip():
        data_product["description"] = product.description
    return {
        "data_product": data_product,
        "tables": [{"name": relation, "alias": key}],
        "select_final": [[name, name, ["col"]] for name in types],
        "contract": {"grain": list(dimensions), "output": {
            name: {"logical_type": kind} for name, kind in types.items()},
            "completeness": {"entity_column": document.entity_column, "period_column": period,
                             "expected_entities": members}},
        "semantic": {"model_key": key, "dimensions": list(dimensions), "default_time_dimension": period},
    }


def _variant_document(root: Path, canonical: KpiDocument, entity: str, scope: Scope) -> tuple[KpiDocument, str, bytes]:
    kpi = canonical.data_product.id
    path = f"variants/{kpi}/{entity}.yaml"
    raw = _tracked(root, path).read_bytes()
    variant = load_document(raw.decode("utf-8"))
    if (variant.kind != "variant" or variant.entity != entity
            or variant.data_product.id != f"{kpi}--{entity}"):
        raise ExportError(f"{path} : déclinaison {kpi}--{entity} attendue.")
    resolved = resolve_graph(variant, canonical)
    if not resolved.valid:
        raise DocumentError(resolved.issues)
    document = resolved.document
    view = GraphView(document.graph)
    try:
        filters = perimeter_filters(view, scope)
    except CompileError as error:
        raise ExportError(f"Périmètre de {entity} : {error}") from error
    bound = {condition.split(":", 1)[0] for conditions in filters.values() for condition in conditions}
    output = view.by_id.get(view.output)
    columns = bound.intersection(output.group_by) if isinstance(output, Aggregate) else set()
    if len(columns) != 1:
        raise ExportError(f"Périmètre de {entity} : une seule colonne d'entité rattachée est requise dans le group_by.")
    product = canonical.data_product.model_copy(update=variant.data_product.model_dump(exclude_none=True))
    return document.model_copy(update={"entity_column": columns.pop(), "data_product": product}), path, raw


def _bundle(root: Path, kpi: str, target: str, schema: str, selected: str | None,
            commit: str, variant: str | None) -> tuple[dict, dict[str, bytes]]:
    definition = _tracked(root, f"kpis/{kpi}.yaml").read_bytes()
    document = load_document(definition.decode("utf-8"))
    if not isinstance(document, KpiDocument) or document.data_product.id != kpi:
        raise ExportError(f"Définition canonique attendue pour « {kpi} ».")
    perimeter = None
    inputs = {}
    canonical = document
    canonical_bytes = definition
    if variant:
        if selected is not None and selected != variant:
            raise ExportError(f"--entities : sélection hors du périmètre de la déclinaison {variant}.")
        if not canonical.entity_column:
            raise ExportError("entity_column manque dans le KPI.")
        members, conditions = _members(root, canonical.entity_column, variant)
        perimeter = Scope(perimeter=conditions)
        document, path, raw = _variant_document(root, canonical, variant, perimeter)
        inputs[path] = ("definition", raw)
        kpi = document.data_product.id
        definition = dump_document(document).encode()
    output, period, measures = _output(document)
    library, definitions = _graph_inputs(root, document, definition, target)
    # Contrôle complet du graphe exporté, références chargées, comme `atlas check`.
    if has_errors(issues := check_document(document, library)):
        raise DocumentError([issue for issue in issues if has_errors([issue])])
    if variant:
        identifier = canonical.data_product.id
        version = canonical.data_product.version
        if identifier in definitions and definitions[identifier][0] != version:
            raise ExportError(f"La déclinaison référence deux versions du KPI {identifier}.")
        definitions[identifier] = (version, canonical_bytes)
    else:
        members, _ = _members(root, document.entity_column, selected)
    ref = document.semantics.calendar
    if not isinstance(ref, CalendarRef) or not re.fullmatch(COLUMN_PATTERN, ref.key):
        raise ExportError("semantics.calendar.key doit être un identifiant SQL.")
    calendar_path = f"calendars/{ref.key}.yaml"
    calendar_text = _tracked(root, calendar_path).read_text(encoding="utf-8")
    calendar = parse_calendar(calendar_text, calendar_path)
    compiled = compile_document(document, target, scope=perimeter, library=library, calendars={ref.key: calendar},
                                entity_values=() if variant else tuple(members))
    entry, dates = _calendar_entry(document, calendar, compiled.calendar_joins, calendar_path)
    key = kpi.replace("-", "_")
    if key[0].isdigit():
        key = "_" + key
    relation = f"{schema}.atlas_{key}"
    view_path, model_path = f"views/{key}.sql", f"models/{key}.yaml"
    columns = propagate(document, library)[0][output.id]
    types = {name: col.type for name, col in columns.items()}
    if None in types.values():
        raise ExportError(f"{output.id} : type de colonne de sortie inconnu.")
    model = _model(document, key, relation, output.group_by, types, measures)
    try:
        Draft7Validator(generate_semantic_json_schema()).validate(model)
    except ValidationError as error:
        raise ExportError(f"{model_path}, {error.json_path} : {error.message}") from error
    validation = SemanticValidator().validate_yaml(model)
    if not validation.ok:
        raise ExportError(f"{model_path} : " + " ; ".join(validation.errors))
    bridge = _bridge(document, key, relation, output.group_by, period, members, types)
    files = {
        **inputs,
        calendar_path: ("calendar", _calendar_file(calendar)),
        view_path: ("view", f"CREATE VIEW {relation} AS\n{compiled.sql.rstrip()};\n".encode()),
        model_path: ("semantic_model", _yaml(model)),
        "bridge.yaml": ("pipeline", _yaml(bridge)),
    }
    provenance_definitions = []
    for identifier, (version, data) in sorted(definitions.items()):
        path = f"kpi/{identifier}.yaml" if identifier == kpi else f"kpi/{identifier}/v{version}.yaml"
        files[path] = ("definition", data)
        provenance_definitions.append({"kpi": identifier, "version": version, "path": path,
                                       "sha256": hashlib.sha256(data).hexdigest()})
    entity_defaults = {"calendar": calendar.key}
    if document.semantics.currency:
        entity_defaults["currency"] = document.semantics.currency
    completeness = document.completeness
    model_entry = {
        "key": key, "kpi": kpi, "model": model_path, "view": view_path, "pipeline": "bridge.yaml",
        "relation": relation, "calendar": calendar.key, "time_dimension": period, "date_columns": dates,
        "completeness": {
            "denominator": {"basis": "expected_entities_x_periods",
                            "rows_per_entity_period": completeness.rows_per_entity_period},
            "threshold": completeness.threshold,
            "delay": completeness.delay,
        },
        "metrics": measures,
    }
    manifest = {
        "format": FORMAT,
        "provenance": {
            "atlas_commit": commit,
            "exporter": {"name": "skifer-atlas", "version": __version__},
            "definitions": provenance_definitions,
            "components": {"sql_engine": {"name": target, "version": "unpinned"},
                           "sql_parser": {"name": "sqlglot", "version": sqlglot.__version__}},
        },
        "artifacts": [{"path": path, "role": role, "sha256": hashlib.sha256(data).hexdigest()}
                      for path, (role, data) in sorted(files.items())],
        "build": {"path": "view", "input_dialect": target},
        "targets": [{"target": target, "capabilities": {
            name: status.kind for name, status in capability_report(parse_to_ir(bridge), target).items()
        }}],
        "calendars": [entry],
        "scope": {"entity_dimension": document.entity_column, "application": "view_before_aggregation",
                  "expected_entities": [{"id": member, **entity_defaults} for member in members]},
        "models": [model_entry],
    }
    return manifest, {path: data for path, (_, data) in files.items()}


def export_kpi(root: Path, kpi: str, target: str, out: Path, schema: str,
               entities: str | None, variant: str | None = None) -> None:
    if target not in TARGETS:
        raise ExportError(f"Cible « {target} » hors du moteur Skifer.")
    if not re.fullmatch(SLUG_PATTERN, kpi) or not re.fullmatch(COLUMN_PATTERN, schema):
        raise ExportError("Identifiant de KPI ou --schema invalide.")
    if variant is not None and not re.fullmatch(SLUG_PATTERN, variant):
        raise ExportError("Identifiant de déclinaison invalide.")
    if out.is_symlink() or (out.exists() and (not out.is_dir() or any(out.iterdir()))):
        raise ExportError("--out doit être un dossier vide ou absent.")
    commit = _clean_commit(root)
    manifest, files = _bundle(root, kpi, target, schema, entities, commit, variant)
    if _clean_commit(root) != commit:
        raise ExportError("HEAD a changé pendant l’export.")
    files["export.yaml"] = _yaml(manifest)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as scratch:
        stage = Path(scratch) / "export"
        for path, data in files.items():
            dest = stage / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        try:
            errors = check_export(stage, manifest)
        except ValidationError as error:
            raise ExportError(f"Contrat du manifeste refusé en {error.json_path} : {error.message}") from error
        except sqlglot.errors.SqlglotError as error:
            raise ExportError(f"Vue SQL refusée par le moteur : {error}") from error
        if errors:
            raise ExportError("Contrat refusé : " + " ; ".join(f"{rule} {msg}" for rule, msg in errors))
        if out.is_dir():
            out.rmdir()  # Windows ne remplace pas un dossier existant lors du renommage.
        stage.rename(out)
