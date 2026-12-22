#!/usr/bin/env python3
"""Mesure statique locale du gabarit pipeline (plans Atlas 0052 et moteur 51)."""

import argparse
import json
import os
import re
from collections import Counter, defaultdict
from graphlib import CycleError, TopologicalSorter
from importlib.util import find_spec
from pathlib import Path

import yaml

VERSION = "1.0"
VOCABULARY = "2026-12-21 (op_catalog d62e93c, causes v1)"
NODES = {
    "source",
    "filter",
    "join",
    "union",
    "compute",
    "deduplicate",
    "aggregate",
    "temporal",
    "kpi_ref",
    "metric_op",
}
AGGREGATES = {
    "sum",
    "avg",
    "mean",
    "average",
    "min",
    "max",
    "count",
    "count_distinct",
    "countdistinct",
    "distinct_count",
    "sum_distinct",
    "sumdistinct",
    "approx_count_distinct",
    "approx_distinct_count",
    "stddev",
    "std",
    "variance",
    "var",
    "first",
    "last",
}
FILTERS = {
    "is_null",
    "is_not_null",
    "equals",
    "eq",
    "=",
    "not_equals",
    "ne",
    "!=",
    "greater_than",
    "gt",
    ">",
    "less_than",
    "lt",
    "<",
    "greater_than_equal",
    "gte",
    ">=",
    "less_than_equal",
    "lte",
    "<=",
    "in",
    "between",
    "not_between",
    "not_in",
    "contains",
    "not_contains",
    "notcontains",
    "starts_with",
    "ends_with",
    "like",
    "not_like",
    "notlike",
    "sql",
}
COLUMN_OPS = {
    "cast",
    "upper",
    "lower",
    "trim",
    "length",
    "split",
    "substring",
    "round",
    "abs",
    "ceil",
    "to_date",
    "nvl",
    "coalesce",
    "calc",
    "bool",
    "lit",
    "expr",
    "col",
    "when",
    "then",
    "else",
}
UNKNOWN, EXPR, ROWS, WINDOW, TIE, JOIN, FILTER, PLATFORM, SQL = CAUSES = (
    "Nœud hors vocabulaire",
    "Expression hors catalogue",
    "Métrique lignes d’abord",
    "Fenêtre hors rang k",
    "Rang sans départage",
    "Jointure sans clés d’égalité",
    "Opérateur de filtre hors catalogue",
    "Plateforme différente",
    "SQL libre",
)
IDENT = r"[A-Za-z_][A-Za-z_0-9]*"
NUMBER = r"(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)"
LITERAL = rf"(?:-?{NUMBER}|'(?:[^']|'')*')"
RAW = re.compile(r"\b(?:SELECT|EXISTS|WITH|DROP|INSERT|UPDATE|DELETE)\b|;", re.IGNORECASE)
RANK = re.compile(
    rf"ROW_NUMBER\s*\(\s*\)\s+OVER\s*\(\s*PARTITION\s+BY\s+"
    rf"(?P<keys>{IDENT}(?:\s*,\s*{IDENT})*)\s+ORDER\s+BY\s+(?P<order>[^()]*)\)",
    re.IGNORECASE,
)


def arithmetic(source, measures=None):
    """Parse the closed arithmetic grammar and return the resulting metric depth, or None."""
    if len(source) > 512 or "--" in source:
        return None
    tokens = re.findall(rf"{IDENT}|{NUMBER}|[^\s]", source)
    position = 0
    depths = []

    def peek():
        return tokens[position] if position < len(tokens) else ""

    def take(expected=None):
        nonlocal position
        token = peek()
        if not token or (expected is not None and token != expected):
            raise ValueError
        position += 1
        return token

    def factor():
        token = take()
        if token == "-":
            return 1 + factor()
        if token == "(":
            level = expression()
            take(")")
            return level
        if re.fullmatch(NUMBER, token):
            return 1
        if not re.fullmatch(IDENT, token):
            raise ValueError
        if peek() == "(":
            if measures is None or token.lower() not in ("coalesce", "nullif"):
                raise ValueError
            take("(")
            level = expression()
            take(",")
            if peek() == "-":
                take("-")
            literal = take()
            if not re.fullmatch(NUMBER, literal) or (
                token.lower() == "nullif" and any(c in "123456789" for c in literal)
            ):
                raise ValueError
            take(")")
            return level + 1
        if measures is not None:
            depths.append(measures[token])
        return 1

    def term():
        level = factor()
        while peek() in ("*", "/"):
            take()
            level = 1 + max(level, factor())
        return level

    def expression():
        level = term()
        while peek() in ("+", "-"):
            take()
            level = 1 + max(level, term())
        return level

    try:
        if expression() > 32 or peek():
            return None
    except (ValueError, KeyError, RecursionError):
        return None
    return max(depths, default=0) + 1


def column_expression(source):
    # A simple searched CASE maps to when/then/else with a closed condition.
    branch = rf"(?:{IDENT}|{LITERAL})"
    comparison = rf"{IDENT}\s*(?:(?:=|<>|!=|<=|>=|<|>)\s*{LITERAL}|IS\s+(?:NOT\s+)?NULL)"
    if re.fullmatch(
        rf"CASE\s+WHEN\s+{comparison}\s+THEN\s+{branch}\s+ELSE\s+{branch}\s+END",
        source,
        re.IGNORECASE,
    ):
        return True
    if arithmetic(source) is not None:
        return True
    # SQL spellings whose arguments map directly to one closed column operation.
    match = re.fullmatch(r"([a-z_]+)\s*\((.*)\)", source, re.IGNORECASE | re.DOTALL)
    if not match:
        return bool(re.fullmatch(rf"{LITERAL}|true|false", source, re.IGNORECASE))
    op, args = match[1].lower(), match[2].strip()
    if op not in COLUMN_OPS:
        return False
    patterns = {
        "upper": IDENT,
        "lower": IDENT,
        "trim": IDENT,
        "length": IDENT,
        "abs": IDENT,
        "ceil": IDENT,
        "coalesce": rf"{IDENT}\s*,\s*{LITERAL}",
        "nvl": rf"{IDENT}\s*,\s*{LITERAL}",
        "substring": rf"{IDENT}\s*,\s*\d+\s*,\s*\d+",
        "to_date": rf"{IDENT}\s*,\s*'[^']+'",
        "cast": rf"{IDENT}\s+as\s+(?:int|integer|bigint|string|double|date|timestamp|boolean|decimal\(\d+,\s*\d+\))",
    }
    return op in patterns and bool(re.fullmatch(patterns[op], args, re.IGNORECASE))


def condition(value):
    if isinstance(value, dict):
        return {SQL}
    parts = value.split(":", 2)
    if len(parts) < 2 or not re.fullmatch(IDENT, parts[0].strip()):
        return {FILTER}
    op = parts[1].strip()
    if op == "sql":
        return {SQL}
    value = parts[2].strip() if len(parts) == 3 else ""
    if op not in FILTERS or bool(value) == (op in ("is_null", "is_not_null")):
        return {FILTER}
    if op in ("in", "not_in", "between", "not_between"):
        items = [item.strip() for item in re.split("[,;]", value)]
        if not all(items) or (op in ("between", "not_between") and len(items) != 2):
            return {FILTER}
    return set()


def ordered(keys, items):
    if not isinstance(keys, list) or not keys or len(items) < 2:
        return False
    names = list(keys)
    for name, direction in items:
        if not re.fullmatch(IDENT, name) or direction.lower() not in ("asc", "desc"):
            return False
        names.append(name)
    return len({n.lower() for n in names}) == len(names)


def selected_rank(column, node):
    if node["type"] != "filter":
        return False
    predicate = node["condition"]
    if isinstance(predicate, dict):
        return bool(
            re.fullmatch(rf"{re.escape(column)}\s*=\s*[1-9][0-9]*", predicate["expr"].strip())
        )
    return bool(
        re.fullmatch(
            rf"{re.escape(column)}\s*:\s*(?:equals|eq|=)\s*:\s*[1-9][0-9]*", predicate.strip()
        )
    )


def rank_cause(node, consumers):
    if node["type"] == "temporal":
        if node.get("function", "").lower() != "row_number":
            return WINDOW
        column = node["target"]
        keys = node.get("partition_by")
        order = node.get("order_by", [])
    else:
        column = node["column"]
        match = RANK.fullmatch(node["expr"].strip())
        if not match:
            return WINDOW
        keys = re.split(r"\s*,\s*", match["keys"])
        order = []
        for term in match["order"].split(","):
            item = re.fullmatch(rf"({IDENT})(?:\s+(asc|desc))?", term.strip(), re.IGNORECASE)
            if not item:
                return WINDOW
            order.append((item[1], item[2] or "asc"))
    if not keys:
        return WINDOW
    if not ordered(keys, order):
        return TIE
    if not consumers or not all(selected_rank(column, node) for node in consumers):
        return WINDOW
    return None


def inspect_node(node, measures, consumers, reference, rank_filters):
    causes = set()
    kind = node["type"]
    if kind not in NODES:
        causes.add(UNKNOWN)
    if any(field in node for field in ("sql", "query", "raw_sql")):
        causes.add(SQL)
    if kind == "kpi_ref":
        measures = reference(node)
    elif kind == "join":
        keys = node.get("keys")
        if (
            node.get("how") == "cross"
            or not keys
            or not all(
                isinstance(pair, list)
                and len(pair) == 2
                and all(re.fullmatch(IDENT, key) for key in pair)
                for pair in keys
            )
        ):
            causes.add(JOIN)
    elif kind == "filter" and node["id"] not in rank_filters:
        causes.update(condition(node["condition"]))
    elif kind == "deduplicate":
        keep = node["keep"]
        order = keep["order_by"]
        if not order or not ordered(node["keys"], order + keep.get("tiebreak", [])):
            causes.add(TIE)
    elif kind == "compute":
        source = node["expr"].strip()
        measures.pop(node["column"], None)
        unquoted = re.sub(r"'(?:[^']|'')*'", "''", source)
        if RAW.search(unquoted):
            causes.add(SQL)
        elif re.search(r"\bover\s*\(", unquoted, re.IGNORECASE):
            reason = rank_cause(node, consumers)
            if reason:
                causes.add(reason)
            else:
                rank_filters.update(child["id"] for child in consumers)
        elif not column_expression(source):
            causes.add(EXPR)
    elif kind == "temporal":
        measures.pop(node["target"], None)
        if node["operation"] == "window":
            reason = rank_cause(node, consumers)
            if reason:
                causes.add(reason)
            else:
                rank_filters.update(child["id"] for child in consumers)
        elif node["operation"] not in ("period", "to_date", "convert_timezone"):
            causes.add(EXPR)
    elif kind == "aggregate":
        measures = {}
        for predicate in node.get("having") or []:
            causes.update(condition(predicate))
    if kind in ("aggregate", "metric_op"):
        specs = node if kind == "aggregate" else node.get("aggregate") or {}
        for source, target, function in specs.get("measures", []):
            if (
                function not in AGGREGATES
                or function in ("first", "last")
                or (source == "*" and function != "count")
            ):
                causes.add(EXPR)
            if kind == "aggregate":
                measures[target] = 0
    if kind == "metric_op":
        derived = node["order"] == "aggregate_first"
        if not derived:
            causes.add(ROWS)
        for metric in node["metrics"]:
            source = metric["expr"]
            depth = arithmetic(source, measures if derived else None)
            unquoted = re.sub(r"'(?:[^']|'')*'", "''", source)
            if RAW.search(unquoted):
                causes.add(SQL)
            elif re.search(r"\bover\s*\(", unquoted, re.IGNORECASE):
                causes.add(WINDOW)
            elif depth is None or depth > 4:
                causes.add(EXPR)
            else:
                measures[metric["name"]] = depth
    return causes, measures


def measure(nodes, output, orphan, target, reference):
    by_id = {node["id"]: node for node in nodes}
    pending = list(by_id) if orphan else [output]
    parents = {}
    consumers = defaultdict(list)
    while pending:
        key = pending.pop()
        if key in parents or (orphan and key not in by_id):
            continue
        inputs = by_id[key].get("inputs", [])
        parents[key] = list(inputs.values()) if isinstance(inputs, dict) else inputs
        for parent in parents[key]:
            consumers[parent].append(by_id[key])
        pending.extend(parents[key])
    causes = set()
    platforms = {target} if target else set()
    schemas = {}
    rank_filters = set()
    for key in TopologicalSorter(parents).static_order():
        if key not in by_id:
            continue
        node = by_id[key]
        measures = {}
        for parent in parents[key]:
            measures.update(schemas.get(parent, {}))
        if node["type"] == "join" and node.get("how") in ("left_anti", "left_semi"):
            measures = dict(schemas.get(node["inputs"]["left"], {}))
        if node["type"] == "source":
            platforms.add(node["platform"])
        if node["type"] == "union":
            measures = {}
            for column in node["columns"]:
                origins = column["from"]
                if all(name in schemas.get(p, {}) for p, name in origins.items()):
                    measures[column["name"]] = max(schemas[p][name] for p, name in origins.items())
        reasons, schemas[key] = inspect_node(
            node, measures, consumers[key], reference, rank_filters
        )
        causes.update(reasons)
    if len(platforms) > 1:
        causes.add(PLATFORM)
    return causes, len(nodes) - len(parents), schemas.get(output, {})


def read_pages(paths, counts):
    pages = []
    files = set()
    for path in paths:
        for folder, dirs, names in os.walk(path):
            dirs[:] = [d for d in dirs if not (Path(folder) / d).is_symlink()]
            for name in names:
                file = Path(folder) / name
                try:
                    if (
                        file.suffix in (".yaml", ".yml")
                        and not file.is_symlink()
                        and file.is_file()
                    ):
                        files.add(file.resolve())
                except OSError:
                    # Aucune trace : elle citerait le chemin.
                    counts["Illisibles"] += 1
    for file in sorted(files):
        try:
            page = yaml.safe_load(file.read_text(encoding="utf-8"))
        except (
            OSError,
            yaml.YAMLError,
            ValueError,
            OverflowError,
            LookupError,
            TypeError,
            AttributeError,
            RecursionError,
        ):
            # PyYAML peut déléguer la conversion d’un scalaire typé à Python.
            counts["Illisibles"] += 1
            continue
        if isinstance(page, dict):
            kind = page.get("kind")
            override = kind == "variant" and page.get("mode") == "override"
            graph_page = kind in ("kpi", "concept") or (
                kind == "variant" and page.get("mode") == "from_scratch"
            )
            if (override and isinstance(page.get("overrides"), list)) or (
                graph_page and isinstance(page.get("graph"), dict)
            ):
                pages.append((file, page))
                continue
        counts["Ignorés"] += 1
    return pages


def effective_graph(page, canonicals):
    if page["kind"] != "variant" or page.get("mode") != "override":
        return page["graph"]["nodes"], page["graph"]["output"], False
    replacements = {
        item["node"]: item["replace"] for item in page["overrides"] if item.get("replace")
    }
    reference = page["variant_of"]
    versions = canonicals.get(reference["id"], {})
    canonical = versions.get(reference.get("version"), next(iter(versions.values()), None))
    if canonical is None:
        return list(replacements.values()), None, True
    return [replacements.get(n["id"], n) for n in canonical["nodes"]], canonical["output"], False


def totals():
    return {
        "Dans le gabarit": 0,
        "Hors gabarit": 0,
        "Nœuds hors sortie": 0,
        "Causes": dict.fromkeys(CAUSES, 0),
        "Combinaisons": Counter(),
    }


def report(paths, target, details):
    counts = dict.fromkeys(("Lus", "Ignorés", "Illisibles"), 0)
    pages = read_pages(paths, counts)
    canonicals = defaultdict(dict)
    for _, page in pages:
        product = page.get("data_product")
        if (
            page["kind"] == "kpi"
            and isinstance(product, dict)
            and isinstance(product.get("id"), str)
        ):
            version = product.get("version")
            if version is None or isinstance(version, int):
                canonicals[product["id"]][version] = page["graph"]

    cache = {}
    visiting = set()

    def reference(node):
        key = (node["kpi"], node["version"])
        graph = canonicals.get(key[0], {}).get(key[1])
        if graph is None:
            return {}
        if key in visiting:
            raise ValueError("Référence cyclique")
        if key not in cache:
            visiting.add(key)
            try:
                _, _, cache[key] = measure(
                    graph["nodes"], graph["output"], False, target, reference
                )
            finally:
                visiting.remove(key)
        measures = cache[key]
        return {
            name: depth
            for name, depth in measures.items()
            if node.get("columns") is None or name in node["columns"]
        }

    groups = {"Graphe résolu": totals(), "Variante sans canonique": totals()}
    local = []
    for path, page in pages:
        try:
            nodes, output, orphan = effective_graph(page, canonicals)
            causes, detached, _ = measure(nodes, output, orphan, target, reference)
        except (
            KeyError,
            TypeError,
            AttributeError,
            IndexError,
            ValueError,
            CycleError,
            RecursionError,
        ):
            counts["Ignorés"] += 1
            continue
        counts["Lus"] += 1
        group = groups["Variante sans canonique" if orphan else "Graphe résolu"]
        group["Nœuds hors sortie"] += detached
        verdict = "Hors gabarit" if causes else "Dans le gabarit"
        group[verdict] += 1
        reasons = [reason for reason in CAUSES if reason in causes]
        if reasons:
            group["Combinaisons"][" + ".join(reasons)] += 1
        for reason in reasons:
            group["Causes"][reason] += 1
        if details:
            local.append([str(path), verdict, reasons])
    result = {
        "Version": VERSION,
        "Vocabulaire": VOCABULARY,
        "SQLGlot": "présent" if find_spec("sqlglot") else "absent",
        "Cible": target or "commune aux sources de chaque document",
        "Fichiers": counts,
        "Mesure": groups,
    }
    if details:
        result["Détails locaux"] = local
    return result


def markdown(result):
    print(f"Version {VERSION} · Vocabulaire {VOCABULARY} · SQLGlot {result['SQLGlot']}")
    print(f"\nCible : {result['Cible']}")
    print("\n" + " · ".join(f"{key} {count}" for key, count in result["Fichiers"].items()))
    groups = result["Mesure"]
    print("\n| Documents | " + " | ".join(groups) + " |")
    print("|---|---:|---:|")

    def row(label, values):
        print(f"| {label} | " + " | ".join(map(str, values)) + " |")

    for label in ("Dans le gabarit", "Hors gabarit", "Nœuds hors sortie"):
        row(label, (group[label] for group in groups.values()))
    for reason in CAUSES:
        row(reason, (group["Causes"][reason] for group in groups.values()))
    combos = sorted({key for group in groups.values() for key in group["Combinaisons"]})
    for combo in combos:
        row("Combinaison · " + combo, (g["Combinaisons"][combo] for g in groups.values()))
    if not combos:
        row("Combinaisons observées", ("Aucune" for _ in groups))
    for path, verdict, reasons in result.get("Détails locaux", []):
        print(path, verdict, ", ".join(reasons), sep=" · ")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folders", metavar="dossier", type=Path, nargs="+")
    parser.add_argument(
        "--target", choices=("duckdb", "databricks", "fabric", "snowflake", "bigquery", "redshift")
    )
    parser.add_argument("--format", choices=("json", "markdown"), default="markdown")
    parser.add_argument("--details", action="store_true", help="Chemins locaux. Ne pas partager.")
    args = parser.parse_args()
    if any(path.is_symlink() or not path.is_dir() for path in args.folders):
        parser.error("Chaque entrée doit être un dossier et non un lien symbolique.")
    result = report(args.folders, args.target, args.details)
    if args.format == "json":
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        markdown(result)


if __name__ == "__main__":
    main()
