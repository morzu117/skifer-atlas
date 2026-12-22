"""CLI `atlas` : validation, contrôle, résolution, empreinte, diff, extraction,
compilation, exécution locale et comparaison chiffrée.

argparse seulement, sans chargement dynamique de sous-commandes (PyInstaller).
"""

from __future__ import annotations

from .tls import inject

inject()

import argparse
import csv
import json
import sys
import tempfile
from pathlib import Path

import duckdb

from . import extract
from .compile import (
    DIALECTS,
    Calendar,
    CompileError,
    NotCompilable,
    Scope,
    compilability,
    compile_document,
    load_calendars,
)
from .compile.calendar import CIVIL
from .diff import RELATIONS, DiffContext, diff, diff_schema_text, report_text
from .model import DocumentError, Issue, load_document, validate_file
from .model.check import check_document, has_errors
from .model.fingerprint import fingerprint
from .model.graph import Library
from .model.io import dump_data, dump_document
from .model.jsonschema import schema_text
from .model.nodes import PLATFORMS
from .model.normalize import normalized_form
from .model.resolve import ResolvedGraph, resolve
from .repo.git import RepoError
from .run import DataLoadError, MissingData, run_local
from .workspaces import get_workspace, index_path, repo_dir

_SEVERITY = {"error": "erreur", "warning": "avertissement", "info": "info"}


def _validate(args: argparse.Namespace) -> int:
    reports = []
    for name in args.files:
        result = validate_file(Path(name))
        reports.append({
            "file": name,
            "valid": result.valid,
            "errors": [issue.to_dict() for issue in result.issues],
        })
    if args.format == "json":
        print(json.dumps(reports, indent=2, ensure_ascii=False))
    else:
        for report in reports:
            issues = report["errors"]
            errors = sum(issue["severity"] == "error" for issue in issues)
            others = len(issues) - errors
            if report["valid"]:
                extra = f", {others} avertissement(s)" if others else ""
                print(f"{report['file']} : valide{extra}")
            else:
                print(f"{report['file']} : {errors} erreur(s)")
            for issue in issues:
                node = f" ({issue['node_id']})" if issue["node_id"] else ""
                marker = "" if issue["severity"] == "error" else f"{_SEVERITY[issue['severity']]} "
                print(f"  {marker}{issue['path'] or '/'}{node} [{issue['code']}] {issue['message']}")
    return 0 if all(report["valid"] for report in reports) else 1


def _print_issues(issues: list[Issue], file=None) -> None:
    for issue in issues:
        node = f" ({issue.node_id})" if issue.node_id else ""
        print(
            f"  {_SEVERITY[issue.severity]:<13} {issue.path or '/'}{node} "
            f"[{issue.code}] {issue.message}",
            file=file or sys.stdout,
        )


def _library(paths: list[str]) -> Library:
    return Library(load_document(Path(path)) for path in paths)


def _target(path: str, library: Library) -> tuple[object | None, list[Issue], list]:
    """Document contrôlé, avec ses erreurs ; une variante est d'abord résolue sur son
    canonique (passé avec --with)."""
    try:
        document = load_document(Path(path))
    except DocumentError as error:
        return None, error.issues, []
    if document.kind != "variant":
        return document, check_document(document, library), []
    canonical = library.kpi(document.variant_of.id, document.variant_of.version)
    if canonical is None:
        return None, [Issue(
            "/variant_of", None, "missing_canonical",
            f"Canonique {document.variant_of.id} v{document.variant_of.version} introuvable : "
            "le passer avec --with.",
        )], []
    resolved = resolve(document, canonical, library)
    return resolved.document, resolved.issues, resolved.overrides


def _calendar_issues(document, library: Library, calendars: dict[str, Calendar]) -> list[Issue]:
    issues = []
    pending = [document]
    visited = set()
    while pending:
        target = pending.pop()
        key = (target.data_product.id, target.data_product.version)
        if key in visited or target.graph is None:
            continue
        visited.add(key)
        reference = getattr(getattr(target, "semantics", None), "calendar", None)
        calendar = calendars.get(getattr(reference, "key", None))
        for node in target.graph.nodes:
            if node.type == "kpi_ref":
                dependency = library.kpi(node.kpi, node.version)
                if dependency is not None:
                    pending.append(dependency)
            elif (calendar is not None and reference.key != CIVIL
                  and node.type == "temporal" and node.operation == "period"):
                issue = calendar.grain_issue(node.grain, node.id)
                if issue:
                    issues.append(issue)
    return issues


def _check(args: argparse.Namespace) -> int:
    library = _library(args.with_)
    reports = []
    for path in args.files:
        document, issues, overrides = _target(path, library)
        if document is not None and document.graph is not None:
            try:
                issues.extend(_calendar_issues(document, library, _calendars(args, path)))
            except CompileError as error:
                issues.extend(error.issues)
        reports.append((path, document, issues, overrides))
    if args.format == "json":
        print(json.dumps([
            {
                "file": path,
                "valid": not has_errors(issues),
                "issues": [issue.to_dict() for issue in issues],
                "overrides": [vars(o) for o in overrides],
            }
            for path, _, issues, overrides in reports
        ], indent=2, ensure_ascii=False))
    else:
        for path, _, issues, overrides in reports:
            counts = {key: sum(i.severity == key for i in issues) for key in _SEVERITY}
            print(
                f"{path} : {counts['error']} erreur(s), {counts['warning']} avertissement(s), "
                f"{counts['info']} info(s)"
            )
            for override in overrides:
                kind = {"declared": "point déclaré", "relocation": "relocalisation",
                        "undeclared": "hors points"}[override.classification]
                print(f"  surcharge     {override.node} ({kind}) : {override.justification}")
            _print_issues(issues)
    return 1 if any(has_errors(issues) for _, _, issues, _ in reports) else 0


def _checked_graph(path: str, library: Library) -> object | None:
    """Document dont le graphe est sans erreur, ou None après avoir signalé pourquoi."""
    document, issues, _ = _target(path, library)
    if document is not None and document.graph is None:
        issues = [Issue("/graph", None, "missing_field", "Ce document n'a pas de graphe.")]
    if document is None or has_errors(issues):
        print(f"{path} : à corriger d'abord (voir atlas check)", file=sys.stderr)
        for issue in issues:
            if issue.severity == "error":
                print(f"  {issue.path or '/'} [{issue.code}] {issue.message}", file=sys.stderr)
        return None
    return document


def _resolve(args: argparse.Namespace) -> int:
    try:
        document = load_document(Path(args.variant))
    except DocumentError as error:
        _report_failure(args.variant, error.issues)
        return 1
    if document.kind != "variant":
        print("Le document à résoudre doit être une variante.", file=sys.stderr)
        return 1
    try:
        canonical_document = load_document(Path(args.canonical))
    except DocumentError as error:
        _report_failure(args.canonical, error.issues)
        return 1
    library = Library([canonical_document])
    canonical = library.kpi(document.variant_of.id, document.variant_of.version)
    if canonical is None:
        print("La variante ne porte pas sur ce canonique.", file=sys.stderr)
        return 1
    resolved = resolve(document, canonical, library)
    for override in resolved.overrides:
        print(f"{override.node} : {override.classification}", file=sys.stderr)
    _print_issues(resolved.issues, sys.stderr)
    if not resolved.valid:
        return 1
    text = dump_document(resolved.document)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


def _normalize(args: argparse.Namespace) -> int:
    document = _checked_graph(args.file, _library(args.with_))
    if document is None:
        return 1
    sys.stdout.write(dump_data(normalized_form(document)))
    return 0


def _fingerprint(args: argparse.Namespace) -> int:
    library = _library(args.with_)
    status = 0
    for path in args.files:
        document = _checked_graph(path, library)
        if document is None:
            status = 1
            continue
        print(f"{fingerprint(document)}  {path}")
    return status


def _diff_side(path: str, library: Library) -> ResolvedGraph | None:
    """Document prêt à comparer (variante résolue), ou None après avoir dit pourquoi."""
    try:
        document = load_document(Path(path))
    except DocumentError as error:
        _report_failure(path, error.issues)
        return None
    if document.kind == "variant":
        canonical = library.kpi(document.variant_of.id, document.variant_of.version)
        if canonical is None:
            _report_failure(path, [Issue(
                "/variant_of", None, "missing_canonical",
                f"Canonique {document.variant_of.id} v{document.variant_of.version} "
                "introuvable : le passer avec --canonical.",
            )])
            return None
        resolved = resolve(document, canonical, library)
    elif document.graph is None:
        _report_failure(path, [Issue("/graph", None, "missing_field", "Ce document n'a pas de graphe.")])
        return None
    else:
        resolved = ResolvedGraph(document, issues=check_document(document, library))
    if not resolved.valid:
        _report_failure(path, resolved.issues)
        return None
    return resolved


def _report_failure(path: str, issues: list[Issue]) -> None:
    print(f"{path} : à corriger d'abord (voir atlas check)", file=sys.stderr)
    _print_issues([i for i in issues if i.severity == "error"], sys.stderr)


def _relation(base: ResolvedGraph, other: ResolvedGraph) -> str:
    variant = other.variant
    product = base.document.data_product
    if base.variant is None and variant is not None and (
        (variant.variant_of.id, variant.variant_of.version) == (product.id, product.version)
    ):
        return variant.mode
    if base.variant is None and variant is None and (
        other.document.data_product.id == product.id
    ):
        return "version"
    return "free"


def _diff(args: argparse.Namespace) -> int:
    paths = [*args.with_, *([args.canonical] if args.canonical else [])]
    library = _library(paths)
    for path in (args.base, args.other):
        try:
            library.add(load_document(Path(path)))
        except DocumentError:
            pass  # signalé ci-dessous
    base = _diff_side(args.base, library)
    other = _diff_side(args.other, library)
    if base is None or other is None:
        return 1
    report = diff(base, other, DiffContext(args.relation or _relation(base, other), library))
    sys.stdout.write(report.to_json() if args.format == "json" else report_text(report))
    if report.identical:
        return 0
    return 3 if report.has_critical else 2


def _extract(args: argparse.Namespace) -> int:
    results: list[extract.FileExtraction] = []
    for name in args.files:
        path = Path(name)
        if not path.is_file() or path.suffix not in extract.SUFFIXES:
            print(f"{name} : fichier introuvable ou extension non prise en charge "
                  f"({', '.join(extract.SUFFIXES)})", file=sys.stderr)
            return 1
        results.append(extract.extract_file(path, args.dialect, name))
    drafts = [draft for result in results for draft in result.drafts]
    ids = [draft.id for draft in drafts]
    if len(set(ids)) != len(ids):
        twice = sorted({i for i in ids if ids.count(i) > 1})
        print(f"Brouillons de même identifiant : {', '.join(twice)} (fichiers de même nom ?)",
              file=sys.stderr)
        return 1
    report = (extract.report_json if args.format == "json" else extract.report_text)(results)
    if args.out:
        out = Path(args.out)
        out.mkdir(parents=True, exist_ok=True)
        for draft in drafts:
            (out / f"{draft.id}.yaml").write_text(draft.text(), encoding="utf-8")
        sys.stdout.write(report)
    else:
        sys.stdout.write("---\n".join(draft.text() for draft in drafts))
        sys.stderr.write(report)
    extractions = [e for result in results for e in result.extractions]
    if any(e.blocking for e in extractions):
        return 3
    residues = any(e.draft.residues for e in extractions) or any(r.residues for r in results)
    return 2 if residues else 0


def _schema(args: argparse.Namespace) -> int:
    text = diff_schema_text() if args.kind == "diff" else schema_text()
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


def _scope(args: argparse.Namespace) -> Scope:
    granularity = None if args.by is None else tuple(
        d.strip() for d in args.by.split(",") if d.strip())
    return Scope(args.period, tuple(args.perimeter), granularity)


def _calendars(args: argparse.Namespace, path: str) -> dict:
    """`--calendars`, sinon le dossier `calendars/` de l'espace du document."""
    if args.calendars:
        return load_calendars(Path(args.calendars))
    for folder in Path(path).resolve().parents:
        if (folder / "atlas.yaml").is_file():
            calendars = folder / "calendars"
            return load_calendars(calendars) if calendars.is_dir() else {}
        if (folder / ".git").exists():
            break
    return {}


def _compiled(args: argparse.Namespace, dialect: str):
    """SQL compilé, ou None après avoir signalé pourquoi."""
    library = _library(args.with_)
    document = _checked_graph(args.file, library)
    if document is None:
        return None
    try:
        return compile_document(document, dialect, _scope(args), library,
                                _calendars(args, args.file))
    except CompileError as error:
        print(f"{args.file} : non compilable", file=sys.stderr)
        _print_issues(error.issues, sys.stderr)
    except NotCompilable as error:
        print(f"{args.file} : non compilable en {dialect}, {error.node_id} : {error.reason}",
              file=sys.stderr)
    return None


def _compile(args: argparse.Namespace) -> int:
    if args.compilability:
        library = _library(args.with_)
        document = _checked_graph(args.file, library)
        if document is None:
            return 1
        try:
            found = compilability(document, library, _calendars(args, args.file), _scope(args))
        except CompileError as error:
            _print_issues(error.issues, sys.stderr)
            return 1
        print(json.dumps(found, indent=2, ensure_ascii=False))
        return 0 if all(v["status"] == "ok" for v in found.values()) else 2
    compiled = _compiled(args, args.dialect)
    if compiled is None:
        return 1
    if args.out:
        Path(args.out).write_text(compiled.sql, encoding="utf-8")
    else:
        sys.stdout.write(compiled.sql)
    return 0


def _run(args: argparse.Namespace) -> int:
    compiled = _compiled(args, "duckdb")
    if compiled is None:
        return 1
    try:
        result = run_local(compiled, Path(args.data))
    except (MissingData, DataLoadError) as error:
        print(error, file=sys.stderr)
        return 1
    except duckdb.Error as error:
        print(f"Échec de l'exécution : {error}", file=sys.stderr)
        return 1
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(result.columns)
    writer.writerows(result.rows)
    return 0


def _number(value: float | None, digits: int = 1) -> str:
    return "—" if value is None else f"{value:.{digits}f}".replace(".", ",")


def _compare_request(args: argparse.Namespace):
    from .compare import CompareRequest

    scope = None
    if args.period or args.perimeter or args.by:
        scope = {}
        if args.period:
            start, sep, end = args.period.partition("..")
            scope["period"] = ({"from": start.strip(), "to": end.strip()} if sep
                               else {"calendar_period": args.period})
        if args.perimeter:
            scope["perimeter"] = args.perimeter
        if args.by:
            scope["granularity"] = [d.strip() for d in args.by.split(",") if d.strip()]
    return CompareRequest(kpi_id=args.kpi, variants=[
        v.strip() for v in args.variants.split(",") if v.strip()], scope_id=args.scope,
        scope=scope, tolerance=args.tolerance)


def _compare_text(found: dict) -> str:
    from .compare.orchestrate import common_label  # import tardif, comme le reste de compare

    lines = [(f"{found['kpi_id']} v{found['kpi_version']} · scope {found['scope']['id']} · "
              f"tolérance {_number(found['tolerance_pct'])} % · comparaison {found['id']} "
              f"({found['status']})")]
    if found.get("data_source") == "données locales":
        lines.append("sources : données locales")
    if found["error"]:
        lines.append(f"  erreur : {found['error']}")
    for result in found["results"]:
        lines.append(f"{result['entity']} ({result['platform']}) : "
                     f"{_number(result['validation_pct'])} % de validation sur "
                     f"{result['cell_count']} cellule(s), écart max "
                     f"{_number(result['max_gap_pct'], 2)} %")
        if result["divergent"]:
            lines.append(f"  nœud divergent : {result['divergent']['node_id']} — "
                         f"{result['divergent']['message']}")
        if result.get("common_sources"):
            lines.append("  sources communes : "
                         f"{', '.join(common_label(c) for c in result['common_sources'])}")
        if result["bypass_nodes"]:
            lines.append(f"  contrôle de cardinalité contourné : "
                         f"{', '.join(result['bypass_nodes'])}")
        for cell in (c for c in result["cells"] if not c["within_tolerance"]):
            dims = ", ".join(f"{k}={v}" for k, v in cell["dims"].items())
            what = (f"absente du {'canonique' if cell['missing'] == 'canonical' else 'résultat'}"
                    if cell["missing"] else f"écart {_number(cell['gap_pct'], 2)} %")
            lines.append(f"  hors tolérance : {dims} : canonique {cell['canonical_value']}, "
                         f"déclinaison {cell['variant_value']}, {what}")
    for report in found.get("rest", []):
        cache = {"none": "neuf", "immutable": "immuable", "provisional": "provisoire (15 min)",
                 "refreshed": "rafraîchi"}[report["cache"]]
        source = "coffre" if report["key_source"] == "vault" else "environnement"
        lines.append(f"sources REST : {report['access_point']} · {report['table']} : "
                     f"{report['calls']} appel(s), {report['bytes']} octets, cache {cache} ; clé : {source}")
    return "\n".join(lines) + "\n"


def _compare_compilers(args: argparse.Namespace) -> int:
    from .compare import compilers, service

    workspace = get_workspace(args.workspace)
    root = repo_dir(workspace.id) if workspace else Path(args.workspace)
    if not workspace and not args.db:
        print("Pour un dossier, donner --db pour conserver le résultat.", file=sys.stderr)
        return 1
    if any((args.scope, args.period, args.perimeter, args.by, args.table, args.entities, args.refresh)):
        print("La comparaison des compilateurs porte sur le grain et le périmètre du pipeline.", file=sys.stderr)
        return 1
    if sum(bool(value) for value in (args.point, args.duckdb_data, args.duckdb)) > 1:
        print("Choisir un point d’accès ou les fixtures DuckDB.", file=sys.stderr)
        return 1
    db = Path(args.db) if args.db else index_path(workspace.id)
    if args.duckdb and not Path(args.duckdb).is_file():
        print("Fichier DuckDB introuvable.", file=sys.stderr)
        return 1
    source = args.duckdb_data or args.duckdb
    data = Path(source) if source else service.local_data()
    try:
        request = compilers.CompilerRequest(kpi_id=args.kpi, point=args.point, variant=args.variant,
                                            schema=args.schema, tolerance=args.tolerance)
        if args.result:
            result = compilers.saved(db, args.result)
            if result["kpi_id"] != args.kpi:
                raise ValueError("Ce résultat appartient à un autre KPI.")
        else:
            result = compilers.compare(root, db, request, workspace.id if workspace else None, data)
    except (RepoError, ValueError, OSError, duckdb.Error) as error:
        print(f"Comparaison refusée : {error}", file=sys.stderr)
        return 1
    if args.format == "json":
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        status = "à relancer" if result["needs_rerun"] else "versions courantes"
        print(f"{result['kpi_id']} · {result['target']} · {result['id']} · {status}")
        print(f"Skifer {result['versions']['skifer']} · SQLGlot {result['versions']['sqlglot']}"
              f" · tolérance {result['tolerance_pct']} %")
        for cell in result["cells"]:
            coordinates = ", ".join(f"{key}={value}" for key, value in cell["dims"].items())
            values = f"Skifer {cell['skifer_value']}"
            if result["mode"] == "parity":
                values += f" · Atlas {cell['atlas_value']}"
                if cell["missing"]:
                    values += f" · cellule absente ({cell['missing']})"
                if not cell["within_tolerance"]:
                    values += " · hors tolérance"
            print(f"{coordinates} · {cell['metric']} · {values}")
    return 2 if any(cell.get("within_tolerance") is False for cell in result["cells"]) else 0


def _compare(args: argparse.Namespace) -> int:
    from . import connections
    from .compare import LocalRunner, service, store
    from .compare.orchestrate import start

    if args.variants is None:
        return _compare_compilers(args)
    if args.result:
        print("--result désigne une comparaison des compilateurs.", file=sys.stderr)
        return 1
    local = Path(args.duckdb_data) if args.duckdb_data else service.local_data()
    if local is not None and not args.duckdb_data:
        print("Données locales fournies par ATLAS_COMPARE_DATA.", file=sys.stderr)
    workspace = get_workspace(args.workspace)
    folder = Path(args.workspace)
    prepared = None
    with tempfile.TemporaryDirectory() as scratch:
        try:
            request = _compare_request(args)
            if workspace is not None:
                prepared = service.prepare_in(repo_dir(workspace.id), request, workspace.id,
                                              local is not None)
                if local is None:
                    service.check_access(workspace.id, prepared)
                db = Path(args.db) if args.db else index_path(workspace.id)
                account = workspace.account or None
                runner = LocalRunner(local) if local else service.remote_runner(workspace.id, args.refresh)
                if not local:
                    for diagnostic in connections.registry(workspace.id).diagnostics:
                        print(f"{diagnostic['code']} : {diagnostic['file']}", file=sys.stderr)
                if local and (repo_dir(workspace.id) / "rest_access_points.yaml").exists():
                    print("Données locales (--duckdb-data) : les points d'accès REST de l'espace "
                          "ne sont pas appelés.", file=sys.stderr)
            elif folder.is_dir() and local is not None:
                prepared = service.prepare_in(folder, request, None, True)
                db = Path(args.db) if args.db else Path(scratch) / "atlas.duckdb"
                account, runner = None, LocalRunner(local)
            else:
                print(f"« {args.workspace} » n'est pas un espace du registre local ; un dossier "
                      "ne se compare qu'en local (--duckdb-data).", file=sys.stderr)
                return 1
            found = store.get(db, start(db, account, prepared, runner, wait=True).number)
            if isinstance(runner, service.RemoteRunner):
                found["rest"] = runner.report()
            else:
                found["data_source"] = "données locales"
            if args.table:
                found["certificate_check"] = _certificate_result(args, repo_dir(workspace.id) if workspace else folder)
            elif args.point or args.duckdb:
                raise ValueError("--table est requis pour contrôler le certificat.")
        except RepoError as error:
            print(f"{error.code} : {error.message}", file=sys.stderr)
            if error.code == "vault_unavailable" and workspace is not None and prepared is not None:
                used = {plan.access_point for plan in prepared.plans}
                for point in connections.registry(workspace.id).access_points:
                    if point.id in used and point.platform == "rest":
                        print("Sans trousseau : variable " + connections.rest_key_variable(point.id),
                              file=sys.stderr)
            for issue in error.details or []:
                print(f"  {issue}", file=sys.stderr)
            return 1
        except (ValueError, CompileError, NotCompilable, OSError, duckdb.Error) as error:
            print(f"Requête invalide : {error}", file=sys.stderr)
            return 1
    if args.format == "json":
        print(json.dumps(found, indent=2, ensure_ascii=False, default=str))
    else:
        sys.stdout.write(_compare_text(found))
        if "certificate_check" in found:
            from .certificate import format_check

            print(format_check(found["certificate_check"]))
    if found["status"] not in ("done", "partial"):
        return 1
    within = all(r["validation_pct"] == 100 for r in found["results"])
    return 0 if found["status"] == "done" and within else 2


def _add_scope(command: argparse.ArgumentParser) -> None:
    command.add_argument("--with", dest="with_", action="append", default=[], metavar="fichier",
                         help="document référencé (kpi_ref) ou canonique d'une variante")
    command.add_argument("--calendars", metavar="dossier",
                         help="calendriers ; par défaut le dossier calendars/ de l'espace")
    command.add_argument("--period", metavar="AAAA-MM-JJ..AAAA-MM-JJ|PÉRIODE")
    command.add_argument("--perimeter", action="append", default=[], metavar="condition",
                         help="condition sur un attribut de concept, ex. entite:in:FR,DE")
    command.add_argument("--by", metavar="dimensions",
                         help="granularité : dimensions séparées par des virgules")


def _rest_key(args: argparse.Namespace) -> int:
    import getpass

    from . import connections

    try:
        if get_workspace(args.workspace) is None:
            print("not_found : Espace inconnu.", file=sys.stderr)
            return 1
        key = getpass.getpass("Clé d'API : ") if sys.stdin.isatty() else sys.stdin.read()
        connections.store_api_key(args.workspace, args.point, key)
    except RepoError as error:
        message = "Point d'accès inconnu." if error.code == "not_found" else error.message
        print(f"{error.code} : {message}", file=sys.stderr)
        if error.code == "vault_unavailable":
            print("Sans trousseau : variable " + connections.rest_key_variable(args.point),
                  file=sys.stderr)
        return 1
    print("Clé rangée dans le coffre personnel.")
    return 0


def _rest_usage(args: argparse.Namespace) -> int:
    from datetime import date

    from .connectors.rest_budget import read_usage

    try:
        if get_workspace(args.workspace) is None:
            raise RepoError("not_found", "Espace inconnu.")
        rows = read_usage(args.workspace, point_id=args.point,
                          day=date.fromisoformat(args.day) if args.day else None)
    except (RepoError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1
    if args.format == "json":
        print(json.dumps(rows, ensure_ascii=False, default=str))
    else:
        for row in rows:
            print(f"{row['day']} · {row['access_point']} · {row['dataset']} : "
                  f"{row['calls']} appel(s), {row['bytes']} octets, {row['errors']} erreur(s), "
                  f"{row['cache_hits']} cache(s)")
    return 0


def _certificate_result(args, root):
    from .certificate import certificate_check, check_point
    from .connectors.certification import duckdb_reader
    from .workspaces import list_workspaces

    if bool(args.duckdb) == bool(args.point):
        raise ValueError("Indiquez exactement une option parmi --point et --duckdb.")
    options = (args.schema, args.entities, args.registry_schema)
    if args.duckdb:
        with duckdb_reader(args.duckdb) as query:
            return certificate_check(root, args.kpi, args.table, "duckdb", query, *options)
    workspace = next((w for w in list_workspaces() if repo_dir(w.id).resolve() == root.resolve()), None)
    if workspace is None:
        raise ValueError("--point requiert le clone d’un espace déclaré dans Atlas.")
    return check_point(workspace.id, args.kpi, args.table, args.point, *options)


def _certificate(args):
    from .certificate import exit_code, format_check

    try:
        result = _certificate_result(args, Path.cwd())
    except (ValueError, CompileError, NotCompilable, RepoError, OSError, duckdb.Error) as error:
        print(f"Contrôle refusé : {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False) if args.json else format_check(result))
    return exit_code(result)


def _export_options(parser):
    parser.add_argument("--schema", default="main", metavar="schéma")
    parser.add_argument("--entities", metavar="id1,id2", help="entités attendues de l’espace")


def _certificate_options(parser, required):
    from .certificate import DEFAULT_REGISTRY

    parser.add_argument("--table", required=required, help="nom qualifié de la table publiée")
    parser.add_argument("--point", help="point d’accès déclaré dans l’espace")
    parser.add_argument("--duckdb", metavar="fichier", help="base publiée ouverte en lecture seule")
    parser.add_argument("--registry-schema", default=DEFAULT_REGISTRY)
    _export_options(parser)


def _export(args: argparse.Namespace) -> int:
    from .export import export_kpi

    try:
        export_kpi(Path.cwd(), args.kpi, args.target, Path(args.out), args.schema, args.entities, args.variant,
                   args.construction)
    except (DocumentError, CompileError) as error:
        print("Export refusé.", file=sys.stderr)
        _print_issues(error.issues, file=sys.stderr)
        return 1
    except (NotCompilable, RepoError, ValueError, OSError) as error:
        print(f"Export refusé : {error}", file=sys.stderr)
        return 1
    print(f"Export écrit dans {args.out}.")
    return 0


def _init(args: argparse.Namespace) -> int:
    from pydantic import ValidationError

    from .githost.local import local_account
    from .repo.initialise import write_workspace
    from .repo.layout import GOVERNANCE_FILE, META_FILE, WorkspaceMeta
    from .repo.sync import current_user

    root = Path(args.folder)
    branch = args.main_branch
    if (branch == "@" or branch.startswith(("-", ".", "/")) or branch.endswith((".", "/", ".lock"))
            or ".." in branch or "//" in branch or "@{" in branch
            or any(part.startswith(".") or part.endswith(".lock") for part in branch.split("/"))):
        print("Branche principale invalide.", file=sys.stderr)
        return 1
    try:
        meta = WorkspaceMeta(id=args.id, name=args.name, sector=args.sector,
                             entities=args.entity, main_branch=branch)
        account = args.account or local_account()
        member_name = args.member_name or (current_user() if args.account is None else args.account)
        write_workspace(root, meta, account, member_name)
    except (ValidationError, RepoError, OSError, ValueError) as error:
        print(f"Initialisation impossible : {error}", file=sys.stderr)
        return 1
    print(f"Fichiers écrits : {root / META_FILE}, {root / GOVERNANCE_FILE}.")
    print("Validez puis poussez ces fichiers ; l'espace se rejoint par l'adresse du dépôt.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="atlas", description="Skifer Atlas")
    commands = parser.add_subparsers(dest="command", required=True)

    export = commands.add_parser("export", help="exporter le KPI ou sa déclinaison au contrat atlas-export/v1")
    export.add_argument("kpi", metavar="identifiant")
    export.add_argument("--target", required=True, choices=PLATFORMS, metavar="{duckdb,databricks,snowflake,fabric}")
    export.add_argument("--out", required=True, metavar="dossier")
    export.add_argument("--construction", choices=("view", "pipeline"), help="forcer le chemin de construction")
    export.add_argument("--variant", metavar="entité", help="exporter la déclinaison de cette entité")
    _export_options(export)
    export.set_defaults(handler=_export)

    certificate = commands.add_parser("certificate", help="contrôler une publication certifiée")
    control = certificate.add_subparsers(required=True).add_parser("check")
    control.add_argument("kpi")
    _certificate_options(control, True)
    control.add_argument("--json", action="store_true")
    control.set_defaults(handler=_certificate)

    init = commands.add_parser("init", help="initialiser un dossier comme espace Atlas")
    init.add_argument("folder", nargs="?", default=".", metavar="dossier")
    init.add_argument("--id", required=True, metavar="identifiant")
    init.add_argument("--name", required=True, metavar="nom")
    init.add_argument("--sector", default="", metavar="secteur")
    init.add_argument("--entity", action="append", default=[], metavar="entité")
    init.add_argument("--account", metavar="compte")
    init.add_argument("--member-name", metavar="nom")
    init.add_argument("--main-branch", default="main", metavar="branche")
    init.set_defaults(handler=_init)

    validate = commands.add_parser("validate", help="valider des documents YAML")
    validate.add_argument("files", nargs="+", metavar="fichier")
    validate.add_argument("--format", choices=("text", "json"), default="text")
    validate.set_defaults(handler=_validate)

    check = commands.add_parser("check", help="contrôler le graphe et les colonnes")
    check.add_argument("files", nargs="+", metavar="fichier")
    check.add_argument("--with", dest="with_", action="append", default=[], metavar="fichier",
                       help="document référencé (kpi_ref) ou canonique d'une variante")
    check.add_argument("--calendars", metavar="dossier",
                       help="calendriers ; par défaut le dossier calendars/ de l'espace")
    check.add_argument("--format", choices=("text", "json"), default="text")
    check.set_defaults(handler=_check)

    resolve_cmd = commands.add_parser("resolve", help="résoudre une variante sur son canonique")
    resolve_cmd.add_argument("variant")
    resolve_cmd.add_argument("canonical")
    resolve_cmd.add_argument("--out", metavar="fichier")
    resolve_cmd.set_defaults(handler=_resolve)

    normalize = commands.add_parser("normalize", help="écrire la forme normalisée")
    normalize.add_argument("file", metavar="fichier")
    normalize.add_argument("--with", dest="with_", action="append", default=[], metavar="fichier")
    normalize.set_defaults(handler=_normalize)

    fingerprint_cmd = commands.add_parser("fingerprint", help="empreinte des graphes")
    fingerprint_cmd.add_argument("files", nargs="+", metavar="fichier")
    fingerprint_cmd.add_argument("--with", dest="with_", action="append", default=[],
                                 metavar="fichier")
    fingerprint_cmd.set_defaults(handler=_fingerprint)

    diff_cmd = commands.add_parser(
        "diff", help="écarts entre deux graphes (0 identiques, 2 écarts, 3 écart critique)"
    )
    diff_cmd.add_argument("base", metavar="a")
    diff_cmd.add_argument("other", metavar="b")
    diff_cmd.add_argument("--canonical", metavar="fichier",
                          help="canonique d'une variante, s'il n'est pas déjà a")
    diff_cmd.add_argument("--with", dest="with_", action="append", default=[], metavar="fichier")
    diff_cmd.add_argument("--relation", choices=RELATIONS,
                          help="par défaut : déduite des deux documents")
    diff_cmd.add_argument("--format", choices=("text", "json"), default="text")
    diff_cmd.set_defaults(handler=_diff)

    extract_cmd = commands.add_parser(
        "extract", help="brouillons Atlas depuis du SQL existant (0 tout traduit, 2 résidus "
        "à revoir, 3 brouillon à reprendre)",
    )
    extract_cmd.add_argument("files", nargs="+", metavar="fichier",
                             help="script .sql, notebook .py ou .ipynb")
    extract_cmd.add_argument("--dialect", choices=extract.DIALECTS, required=True)
    extract_cmd.add_argument("--out", metavar="dossier",
                             help="un fichier YAML par brouillon ; sinon sur la sortie standard")
    extract_cmd.add_argument("--format", choices=("text", "json"), default="text",
                             help="format du rapport")
    extract_cmd.set_defaults(handler=_extract)

    compile_cmd = commands.add_parser(
        "compile", help="SQL d'un dialecte (2 avec --compilability si un dialecte est exclu)"
    )
    compile_cmd.add_argument("file", metavar="fichier")
    compile_cmd.add_argument("--dialect", choices=DIALECTS, default="databricks")
    compile_cmd.add_argument("--compilability", action="store_true",
                             help="statut par dialecte, en JSON")
    compile_cmd.add_argument("--out", metavar="fichier")
    _add_scope(compile_cmd)
    compile_cmd.set_defaults(handler=_compile)

    run_cmd = commands.add_parser("run", help="exécuter le SQL DuckDB sur des fichiers locaux")
    run_cmd.add_argument("file", metavar="fichier")
    run_cmd.add_argument("--data", required=True, metavar="dossier",
                         help="un fichier <table>.csv ou .parquet par source")
    _add_scope(run_cmd)
    run_cmd.set_defaults(handler=_run)

    compare_cmd = commands.add_parser(
        "compare", help="comparer les compilateurs d’un KPI, ou ses déclinaisons avec --variants (0 tout dans la "
        "tolérance, 2 écarts, 1 échec)")
    compare_cmd.add_argument("workspace", metavar="espace",
                             help="espace du registre local, ou dossier avec --duckdb-data")
    compare_cmd.add_argument("kpi")
    sides = compare_cmd.add_mutually_exclusive_group()
    sides.add_argument("--variant", metavar="entité", help="comparer les compilateurs sur cette déclinaison")
    sides.add_argument("--variants", metavar="entités",
                             help="entités séparées par des virgules, ex. nordis-de,nordis-fr")
    compare_cmd.add_argument("--scope", metavar="id", help="scope déclaré avec le KPI")
    compare_cmd.add_argument("--period", metavar="AAAA-MM-JJ..AAAA-MM-JJ|PÉRIODE")
    compare_cmd.add_argument("--perimeter", action="append", default=[], metavar="condition")
    compare_cmd.add_argument("--by", metavar="dimensions")
    compare_cmd.add_argument("--tolerance", type=float, metavar="pourcentage")
    compare_cmd.add_argument("--duckdb-data", metavar="dossier",
                             help="tout en local dans DuckDB : <dossier>/<entité>/<table>.csv")
    compare_cmd.add_argument("--db", metavar="fichier",
                             help="base DuckDB des résultats ; par défaut celle de l'espace")
    compare_cmd.add_argument("--format", choices=("text", "json"), default="text")
    compare_cmd.add_argument("--result", metavar="id", help="relire une comparaison des compilateurs")
    compare_cmd.add_argument("--refresh", action="store_true", help="rafraîchir le cache REST")
    _certificate_options(compare_cmd, False)
    compare_cmd.set_defaults(handler=_compare)

    rest_key = commands.add_parser("rest-key", help="ranger une clé REST lue sur l'entrée standard")
    rest_key.add_argument("workspace", metavar="espace")
    rest_key.add_argument("point")
    rest_key.set_defaults(handler=_rest_key)

    usage = commands.add_parser("rest-usage", help="registre d'usage REST de l'espace")
    usage.add_argument("workspace", metavar="espace")
    usage.add_argument("--point")
    usage.add_argument("--day", metavar="AAAA-MM-JJ")
    usage.add_argument("--format", choices=("text", "json"), default="text")
    usage.set_defaults(handler=_rest_usage)

    schema = commands.add_parser("schema", help="écrire le JSON Schema des documents")
    schema.add_argument("--kind", choices=("document", "diff"), default="document",
                        help="document Atlas ou rapport de diff")
    schema.add_argument("--out", metavar="fichier")
    schema.set_defaults(handler=_schema)
    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = build_parser()
    actual = sys.argv[1:] if argv is None else argv
    if actual and actual[0] == "rest-key":
        args, extra = parser.parse_known_args(actual)
        if extra:
            # argparse recopierait l'argument inconnu, qui peut être la clé refusée.
            parser.error("La clé REST se lit uniquement sur l'entrée standard.")
    else:
        args = parser.parse_args(argv)
    return args.handler(args)


if __name__ == "__main__":
    sys.exit(main())
