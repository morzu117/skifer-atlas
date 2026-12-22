"""Export local d'un KPI ou de sa déclinaison au contrat atlas-export/v1 (plan 0049)."""

from __future__ import annotations

import hashlib
import re
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import sqlglot
import yaml
from jsonschema import Draft7Validator, ValidationError
from skifer.core.ir import parse_to_ir
from skifer.core.schema_loader import load_schema
from skifer.core.sql_compiler import capability_report, compile_select
from skifer.semantic.atlas_export import check_export
from skifer.semantic.json_schema import generate_semantic_json_schema
from skifer.semantic.validator import SemanticValidator
from sqlglot import exp

from . import __version__
from .compile import Compiled, CompileError, Scope, compile_document, parse_calendar
from .compile.scope import perimeter_filters
from .export_pipeline import PipelineBuilder, model_key, template_causes
from .model.check import check_document, has_errors, output_metrics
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
                  target: str | None, *, reachable_only: bool) -> tuple[Library, dict[str, tuple[int, bytes]], str]:
    """Charge uniquement les références du graphe à exporter, aux versions demandées."""
    library = Library([document])
    definitions = {document.data_product.id: (document.data_product.version, definition)}
    pending = [document]
    while pending:
        current = pending.pop()
        useful = GraphView(current.graph).ancestors_of_output() if reachable_only else None
        for node in current.graph.nodes:
            if useful is not None and node.id not in useful:
                continue
            if node.type == "source" and target is None:
                target = node.platform
            if node.type == "source" and node.platform != target:
                raise ExportError(f"Plateforme différente : source {node.id} ({node.table}) sur {node.platform}, cible {target}.")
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
    if target not in TARGETS:
        raise ExportError(f"Cible « {target} » hors du moteur Skifer.")
    return library, definitions, target


def _check_view_ranks(definitions, library):
    for identifier, (version, _) in definitions.items():
        document = library.kpi(identifier, version)
        for node in document.graph.nodes:
            if node.type == "deduplicate" or any(
                isinstance(window.this, (exp.RowNumber, exp.Rank, exp.DenseRank, exp.PercentRank, exp.CumeDist, exp.Ntile,
                                         exp.FirstValue, exp.LastValue, exp.NthValue, exp.Lag, exp.Lead))
                for expression in _expressions(node)
                for window in parse_sql(expression).find_all(exp.Window)
            ):
                raise ExportError(f"Nœud {node.id} : la ligne de rang k exige le chemin pipeline.")


def _output(document, library, pipeline):
    output = GraphView(document.graph).by_id[document.graph.output]
    if not isinstance(output, Aggregate) and not (pipeline and output.type == "metric_op"):
        raise ExportError(f"{output.id} : le contrat exige un agrégat de sortie.")
    dimensions, components, expressions = output_metrics(document, library)
    column = document.entity_column
    if column is None or column not in dimensions:
        raise ExportError(f"entity_column doit désigner une colonne du group_by de {output.id}.")
    periods = [name for name in dimensions if name != column]
    if len(periods) != 1:
        raise ExportError(f"{output.id} : le group_by doit contenir une seule dimension de temps avec {column}.")
    if document.completeness is None:
        raise ExportError("completeness manque dans le KPI.")
    declared = {metric.name: metric for metric in document.metrics or ()}
    measures = []
    for name in [*components, *expressions]:
        if name not in declared:
            raise ExportError(f"{output.id} : la mesure « {name} » manque dans metrics.")
        metric = declared[name].model_dump(exclude_none=True)
        if metric["unit"] == "currency":
            if not document.semantics.currency:
                raise ExportError(f"La métrique « {name} » exige semantics.currency.")
            metric["currency"] = document.semantics.currency
        if name in expressions:
            metric.pop("additivity")
            metric["expr"] = expressions[name]
        measures.append(metric)
    return output, dimensions, periods[0], measures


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
        if "expr" in measure:
            metrics.append({"name": measure["name"], "type": "derived", "expr": measure["expr"]})
            continue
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
    if any(len(conditions) != 1 for conditions in filters.values()):
        raise ExportError(f"Périmètre de {entity} : plusieurs colonnes rattachées sur une même source.")
    bound = {condition.split(":", 1)[0] for conditions in filters.values() for condition in conditions}
    dimensions, _, _ = output_metrics(document, None)
    columns = bound.intersection(dimensions)
    if len(columns) != 1:
        raise ExportError(f"Périmètre de {entity} : une seule colonne d'entité rattachée est requise dans le group_by.")
    product = canonical.data_product.model_copy(update=variant.data_product.model_dump(exclude_none=True))
    return document.model_copy(update={"entity_column": columns.pop(), "data_product": product}), path, raw


@dataclass
class ExportContext:
    document: KpiDocument
    dimensions: list[str]
    metrics: list[str]
    members: list[str]
    reference: Compiled
    commit: str


def _bundle(root: Path, kpi: str, target: str | None, schema: str, selected: str | None,
            commit: str, variant: str | None, construction: str | None) -> tuple[dict, dict[str, bytes], ExportContext]:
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
    local_fixture = target is None
    library, definitions, target = _graph_inputs(root, document, definition, target, reachable_only=construction != "view")
    if construction not in (None, "view", "pipeline"):
        raise ExportError(f"Construction inconnue : {construction}")
    if construction != "view" and has_errors(issues := check_document(document, library)):
        raise DocumentError([issue for issue in issues if has_errors([issue])])
    if construction != "view":
        causes = template_causes(document, library, target)
        if causes:
            message = "Hors gabarit : " + ", ".join(causes)
            if construction == "pipeline":
                raise ExportError(message)
            print(message + " ; construction en vue.", file=sys.stderr)
        pipeline = not causes
    else:
        pipeline = False
    if not pipeline:
        _check_view_ranks(definitions, library)
    output, dimensions, period, measures = _output(document, library, pipeline)
    # Contrôle complet du graphe exporté, références chargées, comme `atlas check`.
    if construction == "view" and has_errors(issues := check_document(document, library)):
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
    calendars = {}
    entries, dates = [], []
    if not (pipeline and ref.key == "civil"):
        calendar_text = _tracked(root, calendar_path).read_text(encoding="utf-8")
        calendar = parse_calendar(calendar_text, calendar_path)
        calendars[ref.key] = calendar
        inputs[calendar_path] = ("calendar", _calendar_file(calendar))
    elif ref.version is not None or (root / calendar_path).exists() or (root / calendar_path).is_symlink():
        raise ExportError("Le calendrier civil intégré exige {key: civil}, sans fichier ni version.")
    # Le pipeline Fabric utilise seulement les métadonnées de sources et calendrier.
    reference_target = "duckdb" if local_fixture or (pipeline and target == "fabric") else target
    compiled = compile_document(document, reference_target, scope=perimeter, library=library, calendars=calendars,
                                entity_values=() if variant else tuple(members))
    if calendars:
        joins = compiled.calendar_joins
        if pipeline:
            # La table d’un kpi_ref est déjà publiée. Son calendrier appartient à son export.
            local_nodes = GraphView(document.graph).ancestors_of_output()
            joins = [j for j in joins if j.input_relation in local_nodes]
        entry, dates = _calendar_entry(document, calendar, joins, calendar_path)
        entries.append(entry)
    key = model_key(kpi)
    relation = f"{schema}.atlas_{key}"
    view_path, model_path = f"views/{key}.sql", f"models/{key}.yaml"
    schemas = propagate(document, library)[0]
    derived = {m["name"] for m in measures if "expr" in m}
    types = {name: col.type for name, col in schemas[output.id].items() if name not in derived}
    missing = (set(dimensions) | {m["name"] for m in measures if "expr" not in m}) - types.keys()
    if missing:
        raise ExportError(f"{output.id} : colonnes absentes du pipeline livré : {sorted(missing)}.")
    if None in types.values():
        raise ExportError(f"{output.id} : type de colonne de sortie inconnu.")
    model = _model(document, key, relation, dimensions, types, measures)
    try:
        Draft7Validator(generate_semantic_json_schema()).validate(model)
    except ValidationError as error:
        raise ExportError(f"{model_path}, {error.json_path} : {error.message}") from error
    validation = SemanticValidator().validate_yaml(model)
    if not validation.ok:
        raise ExportError(f"{model_path} : " + " ; ".join(validation.errors))
    bridge = _bridge(document, key, relation, dimensions, period, members, types)
    if pipeline:
        builder = PipelineBuilder(document, schemas, schema, perimeter, library)
        stages = builder.branch(output.id)
        bridge.pop("select_final")
        if not variant:
            predicate = {"column": document.entity_column, "operator": "in", "value": list(members)}
            if "keep_rank" in stages or any(f[1] == document.entity_column for f in stages.get("add_columns", ())):
                # Le classement et les colonnes calculées précèdent ce prédicat.
                stages["aggregate"].setdefault("having", []).append(predicate)
            else:
                stages.setdefault("where", []).append(predicate)
        if "aggregate" not in stages:
            stages["select_final"] = [[name, name] for name in types]
        bridge.update(stages)
        for path, preparation in builder.preparations.items():
            inputs[path] = ("pipeline", _yaml(preparation))
    else:
        inputs[view_path] = ("view", f"CREATE VIEW {relation} AS\n{compiled.sql.rstrip()};\n".encode())
    files = {**inputs, model_path: ("semantic_model", _yaml(model)), "bridge.yaml": ("pipeline", _yaml(bridge))}
    provenance_definitions = []
    for identifier, (version, data) in sorted(definitions.items()):
        path = f"kpi/{identifier}.yaml" if identifier == kpi else f"kpi/{identifier}/v{version}.yaml"
        files[path] = ("definition", data)
        provenance_definitions.append({"kpi": identifier, "version": version, "path": path,
                                       "sha256": hashlib.sha256(data).hexdigest()})
    entity_defaults = {"calendar": ref.key}
    if document.semantics.currency:
        entity_defaults["currency"] = document.semantics.currency
    completeness = document.completeness
    model_entry = {
        "key": key, "kpi": kpi, "model": model_path, "pipeline": "bridge.yaml",
        "relation": relation, "calendar": ref.key, "time_dimension": period, "date_columns": dates,
        "completeness": {
            "denominator": {"basis": "expected_entities_x_periods",
                            "rows_per_entity_period": completeness.rows_per_entity_period},
            "threshold": completeness.threshold,
            "delay": completeness.delay,
        },
        "metrics": measures,
    }
    if not pipeline:
        model_entry["view"] = view_path
    capabilities = {} if pipeline else capability_report(parse_to_ir(bridge), target)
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
        "build": {"path": "pipeline"} if pipeline else {"path": "view", "input_dialect": target},
        "targets": [{"target": target, "capabilities": {
            name: status.kind for name, status in capabilities.items()
        }}],
        "calendars": entries,
        "scope": {"entity_dimension": document.entity_column, "application": "view_before_aggregation",
                  "expected_entities": [{"id": member, **entity_defaults} for member in members]},
        "models": [model_entry],
    }
    context = ExportContext(document, list(dimensions), [m["name"] for m in measures], members, compiled, commit)
    return manifest, {path: data for path, (_, data) in files.items()}, context


def export_kpi(root: Path, kpi: str, target: str, out: Path, schema: str,
               entities: str | None, variant: str | None = None, construction: str | None = None) -> None:
    if target not in TARGETS:
        raise ExportError(f"Cible « {target} » hors du moteur Skifer.")
    write_export(root, kpi, target, out, schema, entities, variant, construction)


def write_export(root: Path, kpi: str, target: str | None, out: Path, schema: str,
                 entities: str | None, variant: str | None, construction: str | None) -> ExportContext:
    """Livre le dossier et le contexte exact de son SQL Atlas. En recette locale (target=None),
    exporter pour la plateforme déclarée et rendre la référence SQL pour DuckDB."""
    if not re.fullmatch(SLUG_PATTERN, kpi) or not re.fullmatch(COLUMN_PATTERN, schema):
        raise ExportError("Identifiant de KPI ou --schema invalide.")
    if variant is not None and not re.fullmatch(SLUG_PATTERN, variant):
        raise ExportError("Identifiant de déclinaison invalide.")
    if out.is_symlink() or (out.exists() and (not out.is_dir() or any(out.iterdir()))):
        raise ExportError("--out doit être un dossier vide ou absent.")
    commit = _clean_commit(root)
    manifest, files, context = _bundle(root, kpi, target, schema, entities, commit, variant, construction)
    target = manifest["targets"][0]["target"]
    if _clean_commit(root) != commit:
        raise ExportError("HEAD a changé pendant l’export.")
    parent = out.absolute().parent
    staging_parent = next(p for p in (parent, *parent.parents) if p.is_dir())
    with tempfile.TemporaryDirectory(dir=staging_parent) as scratch:
        stage = Path(scratch) / "export"
        for path, data in files.items():
            dest = stage / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        if manifest["build"]["path"] == "pipeline":
            capabilities = manifest["targets"][0]["capabilities"]
            for artifact in manifest["artifacts"]:
                if artifact["role"] == "pipeline":
                    parsed = parse_to_ir(load_schema(stage / artifact["path"], allow_raw_sql=False))
                    compile_select(parsed, dialect=target, allow_raw_sql=False)
                    capabilities.update({k: v.kind for k, v in capability_report(parsed, target).items()})
        (stage / "export.yaml").write_bytes(_yaml(manifest))
        try:
            errors = check_export(stage, manifest)
        except ValidationError as error:
            raise ExportError(f"Contrat du manifeste refusé en {error.json_path} : {error.message}") from error
        except sqlglot.errors.SqlglotError as error:
            raise ExportError(f"Vue SQL refusée par le moteur : {error}") from error
        if errors:
            raise ExportError("Contrat refusé : " + " ; ".join(f"{rule} {msg}" for rule, msg in errors))
        out.parent.mkdir(parents=True, exist_ok=True)
        if out.is_dir():
            out.rmdir()  # Windows ne remplace pas un dossier existant lors du renommage.
        stage.rename(out)
    return context
