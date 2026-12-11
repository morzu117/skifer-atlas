"""Comparaisons chiffrées d'un espace du registre local : API et CLI (plan 0009).

Par défaut, chaque déclinaison s'exécute sur le point d'accès de son entité, avec mes
identifiants (plan 0008). `ATLAS_COMPARE_DATA=<dossier>` fait tout tourner en local
dans DuckDB, sur des fichiers : tests et démonstrations seulement.
"""

from __future__ import annotations

import os
import threading
from contextlib import ExitStack
from pathlib import Path

from .. import connections
from ..compile import CompileError, load_calendars
from ..connectors.base import QueryResult
from ..governance.model import DEFAULT_TOLERANCE
from ..index import ensure_index
from ..index.build import Analysis, analyze
from ..model.resolve import resolve
from ..repo.git import RepoError, clone_lock
from ..repo.layout import read_governance, read_meta, require_local_repo
from ..workspaces import get_workspace, index_path, repo_dir
from . import orchestrate, store
from .orchestrate import CompareRequest, LocalRunner, Prepared, Runner, VariantPlan


def _workspace(workspace_id: str):
    workspace = get_workspace(workspace_id)
    if workspace is None:
        raise RepoError("not_found", f"Espace « {workspace_id} » inconnu.")
    require_local_repo(repo_dir(workspace.id))
    return workspace


def local_data() -> Path | None:
    value = os.environ.get("ATLAS_COMPARE_DATA")
    return Path(value) if value else None


def prepare_in(root: Path, request: CompareRequest, workspace_id: str | None,
               local: bool, analysis: Analysis | None = None) -> Prepared:
    """Prépare depuis un arbre de documents ; en exécution locale, aucun point d'accès."""
    analysis = analysis if analysis is not None else analyze(root)
    governance = read_governance(root)
    tolerance = governance.tolerance_percent if governance else DEFAULT_TOLERANCE
    entities = read_meta(root).entity_details
    perimeters = {e.id: e.perimeter or [] for e in entities}
    labels = {e.id: e.label for e in entities if e.label}
    if local:
        return orchestrate.prepare(analysis, load_calendars(root / "calendars"),
                                   tolerance, request, lambda *_: None, lambda _: "duckdb", perimeters, labels)
    points = connections.registry(workspace_id)

    def choose(entity: str, platform: str, wanted: str | None) -> str:
        if platform == "duckdb" and points.diagnostics:
            raise RepoError("invalid_rest_access_points", "Registre REST invalide.",
                            points.diagnostics[0]["issues"])
        target = "rest" if platform == "duckdb" else platform
        if wanted is not None:
            point = connections.access_point(workspace_id, wanted)
            if point.platform != target or point.platform == "rest" and platform != "duckdb":
                raise RepoError("access_point_mismatch", f"« {wanted} » est sur "
                                f"{point.platform}, les sources de « {entity} » sur {platform}.")
            return point.id
        found = [p for p in points.access_points
                 if p.entity == entity and p.platform == target and
                 (p.platform != "rest" or platform == "duckdb")]
        if not found:
            found = [p for p in points.access_points
                     if p.entity is None and p.platform == target]
        if not found:
            raise RepoError("no_access_point", f"Aucun point d'accès {platform} déclaré pour "
                            f"l'entité « {entity} » ni point « Groupe ». Déclarez un point "
                            "pour cette entité ou un point « Groupe ».")
        if len(found) > 1:
            raise RepoError("ambiguous_access_point", f"Plusieurs points d'accès {platform} "
                            f"pour « {entity} » ({', '.join(p.id for p in found)}) : en "
                            "choisir un (access_points).")
        return connections.access_point(workspace_id, found[0].id).id

    def dialect(platform: str) -> str:
        if platform == "duckdb":
            return "duckdb"
        if platform not in connections.SUPPORTED_PLATFORMS:
            raise RepoError("platform_not_supported", f"Pas encore de connecteur pour "
                            f"« {platform} ».")
        return platform

    def missing_point(error: RepoError, entity: str, platform: str, variant, document) -> RepoError:
        target = "rest" if platform == "duckdb" else platform
        alternatives = sorted((p for p in points.access_points
                               if p.entity == entity and p.platform != target), key=lambda p: p.id)
        if not alternatives:
            return error
        sources = [n.id for n in document.graph.nodes if n.type == "source"]
        inherited = (variant.mode == "override" and
                     not any(o.node in sources for o in variant.overrides))
        source_description = ", ".join(sources) + (", héritées du canonique" if inherited else "")
        declared = ", ".join(f"{p.id} ({p.platform})" for p in alternatives)
        platforms = {p.platform for p in alternatives}
        destination = next(iter(platforms)) if len(platforms) == 1 else "une autre plateforme"
        source_names = " et ".join(sources) if len(sources) <= 2 else ", ".join(sources[:-1]) + " et " + sources[-1]
        return RepoError("no_access_point", f"Les sources de « {entity} » ({source_description}) "
                         f"sont sur {platform}, et aucun point {platform} n'est déclaré pour "
                         f"cette entité ni pour le Groupe. Points déclarés pour {entity} : "
                         f"{declared}. Pour lire ces données sur {destination}, remplacez "
                         f"{source_names} dans la déclinaison (plateforme et table).")

    prepared = orchestrate.prepare(analysis, load_calendars(root / "calendars"), tolerance,
                                    request, choose, dialect, perimeters, labels, missing_point)
    rest_plans = [p for p in prepared.plans
                  if connections.access_point(workspace_id, p.access_point).platform == "rest"]
    if rest_plans:
        from .rebind import compatible
        from .rest_runner import datasets

        declared = datasets(workspace_id)
        for plan in rest_plans:
            for side in (plan.canonical, plan.variant):
                for source in side.compiled.sources:
                    if source.perimeter_conflict:
                        raise RepoError("rest_perimeter_conflict",
                                        "Périmètres distincts pour une même table REST.")
                    ds = declared.require(source.table, plan.access_point)
                    columns = {c.name: c.type for c in ds.columns}
                    if any(n not in columns or t is not None and not compatible(t, columns[n])
                           for n, t in source.columns):
                        raise RepoError("rest_dataset_mismatch", "Colonnes REST incompatibles avec la source.")
                    if ds.window is not None and side.compiled.window is None:
                        raise RepoError("rest_period_required", "Une période est requise pour ce jeu REST.")
    return prepared


def missing_access(workspace_id: str, prepared: Prepared) -> list[dict]:
    """Points d'accès de la comparaison sans accès utilisable pour moi."""
    missing = []
    for point in sorted({p.access_point for p in prepared.plans if p.access_point}):
        try:
            connections.ensure_usable(workspace_id, point)
        except RepoError as error:
            if error.code not in ("not_connected", "access_expired"):
                raise
            missing.append({"access_point": point, "code": error.code,
                            "message": error.message})
    return missing


def check_access(workspace_id: str, prepared: Prepared) -> None:
    """Un accès utilisable pour chaque point d'accès, sinon `needs_auth` : rien ne part."""
    missing = missing_access(workspace_id, prepared)
    if missing:
        raise RepoError("needs_auth", "Se connecter d'abord à : "
                        f"{', '.join(m['access_point'] for m in missing)}.", missing)


class RemoteRunner:
    def __init__(self, workspace_id: str, refresh: bool = False):
        self.workspace_id, self.refresh = workspace_id, refresh
        self.rest = None

    def __call__(self, plan: VariantPlan, compiled, cancel: threading.Event) -> QueryResult:
        point = connections.access_point(self.workspace_id, plan.access_point)
        if point.platform == "rest":
            if self.rest is None:
                from .rest_runner import RestRunner

                self.rest = RestRunner(self.workspace_id, self.refresh)
            return self.rest(plan, compiled, cancel)
        return connections.run_aggregate(self.workspace_id, plan.access_point, compiled.sql,
                                         cancel=cancel)

    def report(self):
        return self.rest.report() if self.rest is not None else []


def remote_runner(workspace_id: str, refresh: bool = False) -> RemoteRunner:
    return RemoteRunner(workspace_id, refresh)


def start_comparison(workspace_id: str, request: CompareRequest,
                     runner: Runner | None = None, wait: bool = False) -> dict:
    # L'enregistrement du job et le retrait s'excluent : le retrait voit ensuite le job.
    _workspace(workspace_id)
    with ExitStack() as stack:
        try:
            stack.enter_context(clone_lock(repo_dir(workspace_id), create_parent=False))
        except OSError:
            _workspace(workspace_id)
            raise
        return _start_comparison_locked(workspace_id, request, runner, wait)


def _start_comparison_locked(workspace_id: str, request: CompareRequest,
                             runner: Runner | None, wait: bool) -> dict:
    workspace = _workspace(workspace_id)
    data = local_data()
    prepared = prepare_in(repo_dir(workspace_id), request, workspace_id, data is not None)
    if data is None:
        check_access(workspace_id, prepared)
    data_source = "données locales" if runner is None and data is not None else None
    runner = runner or (LocalRunner(data) if data is not None else remote_runner(workspace_id))
    started = orchestrate.start(index_path(workspace_id), workspace.account or None, prepared,
                                runner, wait, data_source=data_source)
    return {"id": started.number, "status": "running", "alerts": prepared.alerts()}


def _subsets(dimensions: list[str]) -> list[list[str]]:
    """Granularités proposées : les dimensions du scope, puis chaque sous-ensemble non
    vide, dans l'ordre du scope (« Mois × pays », « Mois », « Pays »)."""
    count = len(dimensions)
    found = [[d for i, d in enumerate(dimensions) if mask >> (count - 1 - i) & 1]
             for mask in range(2 ** count - 1, 0, -1)]
    return sorted(found, key=len, reverse=True)


def comparison_setup(workspace_id: str, kpi_id: str) -> dict:
    """Ce que le panneau de lancement (10.5) propose pour un KPI : déclinaisons avec leur
    plateforme, scopes déclarés et granularités, tolérances du KPI et de l'espace."""
    _workspace(workspace_id)
    root = repo_dir(workspace_id)
    analysis = analyze(root)
    entry = analysis.entry(kpi_id)
    if entry is None or entry.file.kind != "kpi" or entry.document is None:
        raise RepoError("not_found", f"KPI « {kpi_id} » introuvable.")
    kpi = entry.document
    governance = read_governance(root)
    local = local_data() is not None
    first_scope = kpi.scopes[0].id if kpi.scopes else None
    variants = []
    for found in analysis.entries:
        document = found.document
        if document is None or document.kind != "variant" or document.variant_of.id != kpi_id:
            continue
        platform, unavailable = None, None
        outdated = document.variant_of.version != kpi.data_product.version
        if outdated:
            unavailable = (f"Déclinaison de la v{document.variant_of.version} du KPI, "
                           f"canonique en v{kpi.data_product.version}.")
        else:
            resolved = resolve(document, kpi, analysis.library)
            try:
                if not resolved.valid:
                    raise RepoError("invalid", "La déclinaison ne se résout pas sur le canonique.")
                platform = orchestrate.platform_of(resolved.document, document.entity)
                # Préparée seule, comme au lancement : une déclinaison qui ne se compare pas
                # n'est pas cochée et dit pourquoi, au lieu de bloquer les autres.
                prepare_in(root, CompareRequest(kpi_id=kpi_id, variants=[document.entity],
                                                scope_id=first_scope),
                           workspace_id, local, analysis)
            except RepoError as error:
                unavailable = error.message
        variants.append({
            "entity": document.entity, "variant_id": document.data_product.id, "mode": document.mode,
            "version": document.data_product.version, "platform": platform,
            "outdated": outdated, "unavailable": unavailable})
    try:
        output = orchestrate._output_group_by(kpi) if kpi.scopes else []
    except CompileError:
        # Le graphe peut sortir d’une jointure : les scopes explicites restent présentables.
        output = []
    scopes = []
    for scope in kpi.scopes or []:
        dimensions = list(scope.granularity or output)
        scopes.append({**scope.model_dump(mode="json", by_alias=True, exclude_none=True),
                       "granularity": dimensions, "granularities": _subsets(dimensions)})
    return {
        "kpi_id": kpi_id, "label": kpi.label, "version": kpi.data_product.version,
        "variants": sorted(variants, key=lambda v: v["entity"]),
        "scopes": scopes,
        "tolerance": {"kpi": kpi.tolerance.percent if kpi.tolerance else None,
                      "workspace": governance.tolerance_percent if governance
                      else DEFAULT_TOLERANCE},
        "local": local,
    }


def preview_comparison(workspace_id: str, request: CompareRequest) -> dict:
    """La préparation seule, sans rien exécuter : alertes (bypass de cardinalité, surcharge
    hors points déclarés), plateforme et point d'accès de chaque déclinaison, accès qui
    manquent. Une erreur de préparation répond comme le lancement."""
    _workspace(workspace_id)
    data = local_data()
    prepared = prepare_in(repo_dir(workspace_id), request, workspace_id, data is not None)
    return {
        "alerts": prepared.alerts(),
        "plans": [{"entity": p.entity, "platform": p.platform, "access_point": p.access_point,
                   "perimeter": p.perimeter,
                   "access_point_group": (connections.access_point(workspace_id, p.access_point).entity is None
                                          if p.access_point else False)}
                  for p in prepared.plans],
        "tolerance": prepared.tolerance,
        "granularity": prepared.granularity,
        "missing_access": [] if data is not None else missing_access(workspace_id, prepared),
    }


def get_comparison(workspace_id: str, number: int) -> dict:
    _workspace(workspace_id)
    db = index_path(workspace_id)
    # Le job avant la base : `finish` est validé avant que le job quitte le registre, donc
    # un job déjà absent ici avec une ligne encore « running » a vraiment été interrompu.
    running = orchestrate.job(db, number)
    found = store.get(db, number)
    if found is None:
        raise RepoError("not_found", f"Comparaison {number} introuvable.")
    found["progress"] = None
    if found["status"] == "running":
        # Ligne créée après la première lecture du registre : `start` y inscrit le job sous
        # le verrou de création de la base, que la seconde lecture attend.
        if running is None:
            registration = orchestrate.registered(db, number)
            if registration.pending:
                return found  # la lecture suivante trouvera le job après sa création
            running = registration.job
        if running is None:
            found["status"] = "interrupted"  # le processus s'est arrêté pendant l'exécution
        else:
            found["progress"] = running.snapshot()
            found["alerts"] = running.prepared.alerts()
    return found


def cancel_comparison(workspace_id: str, number: int) -> dict:
    _workspace(workspace_id)
    running = orchestrate.job(index_path(workspace_id), number)
    if running is None:
        get_comparison(workspace_id, number)  # 404 si elle n'existe pas
        raise RepoError("not_running", f"La comparaison {number} n'est plus en cours.")
    running.cancel.set()
    return {"id": number, "status": "cancelling"}


def list_comparisons(workspace_id: str, kpi_id: str | None = None, limit: int = 50) -> list:
    _workspace(workspace_id)
    return store.history(index_path(workspace_id), kpi_id, limit)


def comparison_matrix(workspace_id: str, domain: str | None = None) -> list[dict]:
    _workspace(workspace_id)
    connection = ensure_index(repo_dir(workspace_id), index_path(workspace_id))
    try:
        rows = store.matrix(connection, domain)
    finally:
        connection.close()
    governance = read_governance(repo_dir(workspace_id))
    labels = {d.id: d.label for d in governance.domains} if governance else {}
    for row in rows:
        row["domain_label"] = labels.get(row["domain"])
    return rows
