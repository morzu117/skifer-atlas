"""Contrôle local d'une publication Atlas avec les droits du lecteur (plan 0050)."""

from __future__ import annotations

import tempfile
from functools import partial
from pathlib import Path

import sqlglot
import yaml
from skifer.observability import DeltaCertificationStore, get_certified_provenance
from skifer.observability.certification import schema_from_definition
from skifer.semantic.atlas_manifest import control_totals_for_run
from sqlglot import exp

from . import connections
from .compile import CompileError, NotCompilable
from .connectors.certification import RegistryReader
from .export import write_export
from .repo.git import RepoError
from .workspaces import repo_dir

DEFAULT_REGISTRY = "_skifer_certification"


def verdict(status, reason):
    return {"status": status, "reason": reason}


def _reference(root, kpi, target, schema, entities, construction=None):
    """Réexporter comme `atlas export` ; sans construction imposée, le pipeline est le défaut."""
    with tempfile.TemporaryDirectory() as scratch:
        out = Path(scratch) / "export"
        context = write_export(root, kpi, target, out, schema, entities, None, construction)
        manifest = yaml.safe_load((out / "export.yaml").read_bytes())
    # Exécuter uniquement le SELECT produit par Atlas, sous les droits du lecteur.
    select = sqlglot.parse_one(context.reference.sql, read=target)
    entity = exp.column(manifest["scope"]["entity_dimension"], quoted=True)
    counts = exp.select(entity, exp.func("COUNT", exp.Star())).from_(select.subquery("kpi")).group_by(entity)
    return manifest, counts.sql(dialect=target)


def _definition_verdicts(result, kpi, manifest, provenance, run):
    definition = next((d for d in provenance.definitions if d[0] == kpi), None)
    reference = next(d for d in manifest["provenance"]["definitions"] if d["kpi"] == kpi)
    covered = (manifest["provenance"]["atlas_commit"] == provenance.atlas_commit
               and definition is not None and definition[2] == reference["sha256"])
    reason = (f"Commit certifié {provenance.atlas_commit}, "
              + (f"{kpi} v{definition[1]}." if definition else
                 f"{kpi} absent du contrat {run.contract_id} v{run.contract_version}."))
    result["definition"] = verdict("couverte" if covered else "différente", reason)
    current = sorted((a["path"], a["role"], a["sha256"]) for a in manifest["artifacts"])
    if covered and tuple(current) != provenance.artifacts:
        result["certificate"] = verdict("expiré", "Les artefacts certifiés diffèrent du réexport.")


def certificate_check(root, kpi, table, target, query, schema="main", entities=None,
                      registry_schema=DEFAULT_REGISTRY):
    manifest, counts_sql = _reference(root, kpi, target, schema, entities)
    result = {"table": table, "kpi": kpi, "commit": manifest["provenance"]["atlas_commit"],
              "reexport": {"target": target, "schema": schema, "entities": entities}}
    backend = RegistryReader(query, target)
    store = DeltaCertificationStore(backend, registry_schema)
    try:
        run = store.get_latest_promoted(table)
        if run is None:
            reason = "Aucun run promu pour cette table."
            return {**result, "certificate": verdict("absent", reason),
                    "definition": verdict("différente", reason), "reading": verdict("indisponible", reason)}
        provenance = get_certified_provenance(store, run.dataset)
        result["certificate"] = verdict("certifié", f"Run {run.run_id} promu le {run.occurred_at.isoformat()}.")
        if provenance is None:
            result["definition"] = verdict("différente", f"Provenance du contrat v{run.contract_version} illisible.")
            result["reading"] = verdict("indisponible", "Définition certifiée illisible.")
            return result
        if provenance.level == "view" and manifest["build"]["path"] == "pipeline":
            # Publication exportée avec `--construction view` : comparer des artefacts de même mode.
            manifest, counts_sql = _reference(root, kpi, target, schema, entities, "view")
        _definition_verdicts(result, kpi, manifest, provenance, run)
        contract = store.get_contract_by_hash(run.contract_id, run.definition_hash)
        population = schema_from_definition(contract).contract_completeness
        # Le moteur masque les exceptions de lecture des mesures. Lire une fois
        # via le backend en cache pour conserver le verdict de droits précis.
        backend.get_certification_check_results(registry_schema, run.run_id)
        try:
            if population is None:
                raise ValueError
            totals = control_totals_for_run(store, run, population.expected_entities)
        except ValueError:
            result["reading"] = verdict("indisponible", "Les totaux certifiés sont absents ou illisibles.")
            return result
        observed = {entity: int(count) for entity, count in query(counts_sql).rows}
        complete = observed == totals
        result["reading"] = verdict("complète" if complete else "partielle",
                                    "Comptes identiques pour chaque entité." if complete else
                                    "Les comptes par entité diffèrent.")
        result["totals"] = [{"entity": e, "certified": totals.get(e), "observed": observed.get(e)}
                            for e in sorted(totals.keys() | observed.keys())]
    except (PermissionError, RepoError) as error:
        if isinstance(error, RepoError) and error.code != "platform_forbidden":
            raise
        denied = verdict("indisponible", "Contrôle indisponible (droits).")
        result.setdefault("certificate", denied)
        result.setdefault("definition", denied)
        result["reading"] = denied
    return result


def check_point(ws, kpi, table, point, schema="main", entities=None, registry_schema=DEFAULT_REGISTRY):
    if connections.access_point(ws, point).platform != "databricks":
        raise RepoError("access_point_mismatch", "Le point déclaré doit être sur Databricks.")
    try:
        return certificate_check(repo_dir(ws), kpi, table, "databricks", partial(connections.run_aggregate, ws, point),
                                 schema, entities, registry_schema)
    except (ValueError, CompileError, NotCompilable) as error:
        raise RepoError("invalid_document", str(error)) from None


def exit_code(result):
    if result["reading"]["status"] == "indisponible":
        return 4
    return 0 if all(result[key]["status"] == expected for key, expected in
                    (("certificate", "certifié"), ("definition", "couverte"), ("reading", "complète"))) else 3


def format_check(result):
    opts = result["reexport"]
    lines = [f"{result['kpi']} · {result['table']} · {result['commit']}",
             f"Réexport {opts['target']} schema={opts['schema']} entities={opts['entities'] or '(toutes)'}"]
    for key, label in (("certificate", "Certificat"), ("definition", "Définition"), ("reading", "Lecture")):
        decision = result[key]
        lines.append(f"{label} : {decision['status']} — {decision['reason']}")
    if "totals" in result:
        lines.append("Entité | Certifié | Observé")
        for row in result["totals"]:
            lines.append(" | ".join("—" if value is None else str(value) for value in row.values()))
    return "\n".join(lines)
