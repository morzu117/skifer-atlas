#!/usr/bin/env python3
"""Mesure locale des pages Atlas depuis 0308644. N'importe ni skifer_atlas ni skifer.

Python ≥ 3.11 et PyYAML. SQLGlot est facultatif.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from graphlib import CycleError, TopologicalSorter
from pathlib import Path

import yaml

try:
    import sqlglot
    from sqlglot import exp
except ImportError:
    sqlglot = None

VERSION = "1.0"
DEDUP = "Dédoublonnage explicite"
WINDOW = "Rang fenêtré par entité"
SEQUENCE = "Séquence de source (heuristique)"
MECHANISMS = (DEDUP, WINDOW, SEQUENCE)
UNKNOWN = "indéterminé"
DEFAULT_COLUMNS = "sequence,seq,row_num,row_number"
RANKS = {"row_number", "rank", "dense_rank", "ntile"}
VALUES = {"first_value", "last_value", "nth_value", "lag", "lead"}
SEQUENCE_ROLE = re.compile(r"\b(?:séquence|sequence|rang|rank|ordinal)\b", re.IGNORECASE)


def bucket(value):
    number = str(value).lstrip("0")
    if not re.fullmatch(r"[0-9]+", number):
        return UNKNOWN
    return number if number in ("1", "2") else "3+"


def direction(order, reverse=False):
    if order not in ("asc", "desc"):
        return UNKNOWN
    return "dernier" if (order == "desc") != reverse else "premier"


def first_order(items):
    if items and isinstance(items[0], list) and len(items[0]) == 2:
        return items[0][1]
    return None


@dataclass(frozen=True)
class Window:
    function: str
    order: str | None
    offset: str | None = None

    def position(self):
        if self.function in ("lag", "lead"):
            # Le décalage est relatif à la ligne courante.
            return UNKNOWN, UNKNOWN
        k = {"first_value": "1", "last_value": "1", "nth_value": bucket(self.offset)}
        return k.get(self.function, UNKNOWN), direction(self.order, self.function == "last_value")


@dataclass
class Expression:
    windows: list[Window] = field(default_factory=list)
    alias: str | None = None
    rank_column: bool = False  # L'expression entière produit le rang filtrable.
    columns: set[str] = field(default_factory=set)
    bounds: dict[str, set[str]] = field(default_factory=lambda: defaultdict(set))


def read_tree(tree):
    result = Expression()
    if isinstance(tree.unnest(), exp.Column):
        result.alias = tree.unnest().name.lower()
    result.columns = {col.name.lower() for col in tree.find_all(exp.Column)}
    for win in tree.find_all(exp.Window):
        func = win.this
        if isinstance(func, (exp.IgnoreNulls, exp.RespectNulls)):
            func = func.this
        if not isinstance(func, exp.Func) or not win.args.get("partition_by"):
            continue
        name = func.sql_name().lower()
        if name not in RANKS | VALUES:
            continue
        order = win.args.get("order")
        sort = None
        if order:
            sort = "desc" if order.expressions[0].args.get("desc") else "asc"
        offset = func.args.get("offset")
        result.windows.append(
            Window(
                name,
                sort,
                offset.this if isinstance(offset, exp.Literal) and not offset.is_string else None,
            )
        )
        result.rank_column = tree.unnest() is win and name in RANKS
    for term in tree.find_all(exp.EQ, exp.LTE, exp.GTE):
        if term.find_ancestor(exp.Not):
            continue
        left, right = term.left.unnest(), term.right.unnest()
        if isinstance(right, exp.Column) and isinstance(term, (exp.EQ, exp.GTE)):
            left, right = right, left
        elif isinstance(term, exp.GTE):
            continue
        if isinstance(left, exp.Column) and isinstance(right, exp.Literal) and not right.is_string:
            result.bounds[left.name.lower()].add(bucket(right.this))
    return result


# Les commentaires disparaissent. Les littéraux et les identifiants cités restent des
# jetons entiers, même s'ils contiennent OVER, une virgule ou une parenthèse.
TOKEN = re.compile(
    r"--[^\n]*|/\*[\s\S]*?\*/|'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|`(?:``|[^`])*`"
    r"|[a-zA-Z_]\w*|\d+(?:\.\d+)?|<=|>=|<>|!=|\S"
)
IDENTIFIER = re.compile(r'[a-z_]\w*|"(?:""|[^"])*"|`(?:``|[^`])*`')


def lexical_window(tokens, end, start):
    """Lit exclusivement l'OVER de cet appel, au premier niveau de parenthèses."""
    opening = start + 1
    closing = end[opening]
    over = closing + 2
    if tokens[closing + 1 : over + 1] != ["over", "("]:
        return None
    clause = []
    i = over + 1
    while i < end[over]:
        clause.append(tokens[i])
        i = end[i] + 1 if tokens[i] == "(" else i + 1
    if clause[:2] != ["partition", "by"] or len(clause) < 3:
        return None
    sort = None
    for i in range(len(clause) - 2):
        if clause[i : i + 2] == ["order", "by"]:
            sort = "asc"
            for word in clause[i + 2 :]:
                if word in (",", "rows", "range", "groups"):
                    break
                if word == "desc":
                    sort = "desc"
            break
    offset = tokens[closing - 1] if tokens[closing - 2] == "," else None
    return Window(tokens[start], sort, offset), end[over]


def read_tokens(sql):
    result = Expression()
    tokens = [t.lower() for t in TOKEN.findall(sql) if not t.startswith(("--", "/*"))]
    stack, end = [], {}
    for i, token in enumerate(tokens):
        if token == "(":
            stack.append(i)
        elif token == ")":
            if not stack:
                return result
            end[stack.pop()] = i
    if stack:
        return result
    if len(tokens) == 1 and IDENTIFIER.fullmatch(tokens[0]):
        result.alias = tokens[0].strip('"`')
    for i, token in enumerate(tokens):
        following = tokens[i + 1 : i + 2]
        if token in RANKS | VALUES and following == ["("]:
            match = lexical_window(tokens, end, i)
            if match:
                window, last = match
                result.windows.append(window)
                result.rank_column = i == 0 and last == len(tokens) - 1 and token in RANKS
        if IDENTIFIER.fullmatch(token) and following not in (["("], ["."]):
            column = token.strip('"`')
            result.columns.add(column)
            if (
                following in (["="], ["<="])
                and i + 2 < len(tokens)
                and (i == 0 or tokens[i - 1] in ("(", "and", "or"))
                and (i + 3 == len(tokens) or tokens[i + 3] in (")", "and", "or"))
                and "not" not in tokens
            ):
                result.bounds[column].add(bucket(tokens[i + 2]))
    return result


def expression(sql):
    if not isinstance(sql, str):
        return Expression()
    if sqlglot is None:
        return read_tokens(sql)
    try:
        return read_tree(sqlglot.parse_one(sql))
    except (sqlglot.errors.SqlglotError, RecursionError):
        return Expression()


def predicate(condition):
    if isinstance(condition, dict):
        return expression(condition.get("expr"))
    result = Expression()
    if isinstance(condition, str):
        fields = [part.strip().lower() for part in condition.split(":", 2)]
        if len(fields) >= 2:
            result.columns.add(fields[0])
        if len(fields) == 3 and fields[1] in ("equals", "=", "eq", "less_than_equal", "<=", "lte"):
            result.bounds[fields[0]].add(bucket(fields[2]))
    return result


@dataclass(eq=False)
class Finding:
    mechanism: str
    k: str
    sense: str
    bounds: set[str] = field(default_factory=set)


def compute_column(schema, column, parsed, findings):
    origins = set(schema.get(parsed.alias, ()))
    for win in parsed.windows:
        finding = Finding(WINDOW, *win.position())
        findings.append(finding)
        if parsed.rank_column:
            origins.add(finding)
    schema[column.lower()] = origins


def filter_columns(schema, parsed, findings):
    for column in parsed.columns:
        bounds = parsed.bounds.get(column, set())
        for origin in schema.get(column, ()):
            if origin is None:
                findings.append(Finding(SEQUENCE, UNKNOWN, UNKNOWN, bounds))
            else:
                origin.bounds.update(bounds - {UNKNOWN})


def measure(nodes, output, orphan, sequence_columns):
    by_id = {node["id"]: node for node in nodes}
    parents = {}
    for key, node in by_id.items():
        inputs = node.get("inputs", [])
        parents[key] = list(inputs.values()) if isinstance(inputs, dict) else inputs
    linked = set()
    pending = list(by_id) if orphan else [output]
    while pending:
        key = pending.pop()
        if key in by_id and key not in linked:
            linked.add(key)
            pending.extend(parents[key])

    # Pour chaque colonne, conserver son origine jusqu'à son remplacement ou sa projection.
    # None désigne une séquence de source, un Finding désigne un rang filtrable.
    findings = []
    schemas = {}
    dependencies = {key: parents[key] for key in linked}
    for key in TopologicalSorter(dependencies).static_order():
        if key not in linked:
            continue
        node = by_id[key]
        kind = node["type"]
        schema = {}
        for parent in parents[key]:
            for column, origins in schemas.get(parent, {}).items():
                schema[column] = schema.get(column, set()) | origins

        if kind == "source":
            for col in node.get("columns", []):
                name = col["name"].lower()
                role = f"{col.get('type', '')} {col.get('description', '')}"
                if name in sequence_columns or SEQUENCE_ROLE.search(role):
                    schema[name] = {None}
        elif kind == "deduplicate":
            keep = node.get("keep")
            sort = first_order(keep.get("order_by")) if isinstance(keep, dict) else None
            sense = direction(sort)
            findings.append(Finding(DEDUP, "1" if sense != UNKNOWN else UNKNOWN, sense))
        elif kind == "filter":
            filter_columns(schema, predicate(node.get("condition")), findings)
        elif kind == "join":
            ports = node["inputs"]
            for side, index in (("left", 0), ("right", 1)):
                incoming = schemas.get(ports[side], {})
                if any(None in incoming.get(pair[index].lower(), ()) for pair in node["keys"]):
                    findings.append(Finding(SEQUENCE, UNKNOWN, UNKNOWN))
            if node.get("how") in ("left_anti", "left_semi"):
                schema = schemas.get(ports["left"], {}).copy()
        elif kind == "union":
            schema = {
                col["name"].lower(): set().union(
                    *(
                        schemas.get(parent, {}).get(source.lower(), ())
                        for parent, source in col["from"].items()
                    )
                )
                for col in node["columns"]
            }
        elif kind == "compute":
            compute_column(schema, node["column"], expression(node.get("expr")), findings)
        elif kind == "temporal":
            parsed = Expression()
            name = node.get("function", "").lower()
            if (
                node.get("operation") == "window"
                and node.get("partition_by")
                and name in RANKS | VALUES
            ):
                parsed.windows.append(Window(name, first_order(node.get("order_by"))))
                parsed.rank_column = name in RANKS
            compute_column(schema, node["target"], parsed, findings)
        elif kind == "metric_op":
            for metric in node["metrics"]:
                compute_column(schema, metric["name"], expression(metric.get("expr")), findings)
        aggregate = None
        if kind == "aggregate":
            aggregate = node
        elif kind == "metric_op" and node.get("order") == "rows_first":
            aggregate = node.get("aggregate")
        if aggregate:
            schema = {col.lower(): schema.get(col.lower(), set()) for col in aggregate["group_by"]}
            for _, target, _ in aggregate.get("measures", []):
                schema.pop(target.lower(), None)
            for condition in aggregate.get("having") or []:
                filter_columns(schema, predicate(condition), findings)
        schemas[key] = schema
    return findings, len(by_id.keys() - linked)


def read_pages(paths, counts):
    pages = []
    files = set()
    for path in paths:
        for folder, dirs, names in os.walk(path):
            dirs[:] = [d for d in dirs if not (Path(folder) / d).is_symlink()]
            for name in names:
                file = Path(folder) / name
                try:
                    if file.suffix in (".yaml", ".yml") and not file.is_symlink() and file.is_file():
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
        "Documents": 0,
        "Dépendants": 0,
        "Nœuds hors sortie": 0,
        "Mécanismes": dict.fromkeys(MECHANISMS, 0),
        "Combinaisons": Counter(),
        "k": dict.fromkeys(("1", "2", "3+", UNKNOWN), 0),
        "Sens": dict.fromkeys(("premier", "dernier", UNKNOWN), 0),
    }


def report(paths, sequence_columns, details):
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
    groups = {"Graphe résolu": totals(), "Variante sans canonique": totals()}
    affected = []
    for path, page in pages:
        try:
            nodes, output, orphan = effective_graph(page, canonicals)
            hits, detached = measure(nodes, output, orphan, sequence_columns)
        except (KeyError, TypeError, AttributeError, IndexError, CycleError):
            counts["Ignorés"] += 1
            continue
        counts["Lus"] += 1
        group = groups["Variante sans canonique" if orphan else "Graphe résolu"]
        group["Documents"] += 1
        group["Nœuds hors sortie"] += detached
        if hits:
            affected.append(str(path))
            group["Dépendants"] += 1
            causes = {hit.mechanism for hit in hits}
            group["Combinaisons"][" + ".join(m for m in MECHANISMS if m in causes)] += 1
            for mechanism in causes:
                group["Mécanismes"][mechanism] += 1
            for k in set().union(*(hit.bounds or {hit.k} for hit in hits)):
                group["k"][k] += 1
            for sense in {hit.sense for hit in hits}:
                group["Sens"][sense] += 1
    result = {
        "Version": VERSION,
        "Lecture SQL": "SQLGlot" if sqlglot else "lexicale (sans SQLGlot)",
        "Fichiers": counts,
        "Mesure": groups,
    }
    if details:
        result["Chemins concernés"] = affected
    return result


def markdown(result):
    print(f"Version {result['Version']} · Lecture SQL {result['Lecture SQL']}")
    print("\n" + " · ".join(f"{key} {n}" for key, n in result["Fichiers"].items()))
    headers = [
        "Périmètre",
        "Documents",
        "Dépendants",
        "Nœuds hors sortie",
        *MECHANISMS,
        "Combinaisons observées (effectif)",
        "k (1 / 2 / 3+ / indéterminé)",
        "Sens (premier / dernier / indéterminé)",
    ]
    print("\n| " + " | ".join(headers) + " |")
    print("|" + "---|" * len(headers))
    for label, group in result["Mesure"].items():
        combinations = ", ".join(f"{key} ({n})" for key, n in group["Combinaisons"].items())
        cells = [
            label,
            group["Documents"],
            group["Dépendants"],
            group["Nœuds hors sortie"],
            *group["Mécanismes"].values(),
            combinations or "Aucune",
            " / ".join(map(str, group["k"].values())),
            " / ".join(map(str, group["Sens"].values())),
        ]
        print("| " + " | ".join(map(str, cells)) + " |")
    if "Chemins concernés" in result:
        print("\nChemins concernés (usage local)\n")
        for path in result["Chemins concernés"]:
            print(f"- {path}")


def main():
    parser = argparse.ArgumentParser(
        description="Mesurer la dépendance à une ligne de rang k par entité.", add_help=False
    )
    parser.add_argument("-h", "--help", action="help", help="Afficher cette aide.")
    inputs = parser.add_argument_group("Dossiers à parcourir")
    inputs.add_argument("folders", metavar="dossier", type=Path, nargs="+")
    parser.add_argument(
        "--format", choices=("markdown", "json"), default="markdown", help="Format de sortie."
    )
    parser.add_argument(
        "--details",
        action="store_true",
        help="Ajouter les chemins concernés. Ne pas partager cette sortie.",
    )
    parser.add_argument(
        "--sequence-columns",
        default=DEFAULT_COLUMNS,
        metavar="noms",
        help=f"Noms de colonnes de séquence, séparés par des virgules (défaut : {DEFAULT_COLUMNS}).",
    )
    args = parser.parse_args()
    if any(p.is_symlink() or not p.is_dir() for p in args.folders):
        parser.error("Chaque entrée doit être un dossier et non un lien symbolique.")
    # Un avertissement du parseur SQL pourrait citer l'expression source sur stderr.
    logging.getLogger("sqlglot").disabled = True
    names = {name.strip().lower() for name in args.sequence_columns.split(",") if name.strip()}
    try:
        result = report(args.folders, names, args.details)
    except Exception:  # noqa: BLE001 — une trace citerait un chemin ou un contenu de page.
        print("Mesure interrompue par une erreur inattendue ; aucun détail n'est affiché.",
              file=sys.stderr)
        sys.exit(1)
    if args.format == "json":
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        markdown(result)


if __name__ == "__main__":
    main()
