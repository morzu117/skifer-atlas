"""Entrées du rejeu de #226 et identifiants lus par les constructeurs SQLGlot."""

from copy import deepcopy
from pathlib import Path

import yaml

ISSUE_ROOTS = ("if x:\n  y = 1\nelse:\n  y = 2", "DROP TABLE ventes", "SELECT 1")

# Chemins relatifs au nœud de la fixture ventes.yaml qui fournit le témoin accepté.
TYPED_NODE_FIELDS = {
    "source": [("table",), ("columns", 0, "name"), ("id",)],
    "union": [("inputs", 0), ("columns", 0, "name")],
    "filter": [("inputs", 0), ("condition",)],
    "compute": [("column",)],
    "join": [("inputs", "left"), ("inputs", "right"), ("keys", 0, 0), ("keys", 0, 1)],
    "temporal": [("target",)],
    "aggregate": [("group_by", 0), ("measures", 0, 1), ("having", 0)],
    "kpi_ref": [("kpi",), ("columns", 0)],
    "metric_op": [("metrics", 0, "name"), ("aggregate", "group_by", 0),
                  ("aggregate", "measures", 0, 1)],
}


def typed_sql_document():
    path = Path(__file__).parent / "fixtures/compile/catalogue/ventes.yaml"
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    nodes = document["graph"]["nodes"]
    next(n for n in nodes if n["type"] == "kpi_ref")["columns"] = ["mois", "segment", "objectif"]
    next(n for n in nodes if n["type"] == "metric_op").update(order="rows_first", aggregate={
        "group_by": ["mois"], "measures": [["ecart", "total", "sum"]],
    })
    document["scopes"] = [{"id": "test", "granularity": ["mois"], "perimeter": ["entite:eq:FR"]}]
    return document


def typed_sql_cases(document, text):
    paths = [("graph", "output"), ("scopes", 0, "granularity", 0), ("scopes", 0, "perimeter", 0)]
    nodes = document["graph"]["nodes"]
    for node_type, fields in TYPED_NODE_FIELDS.items():
        index = next(i for i, n in enumerate(nodes) if n["type"] == node_type)
        paths.extend(("graph", "nodes", index, *field) for field in fields)
    for path in paths:
        changed = deepcopy(document)
        parent = changed
        for key in path[:-1]:
            parent = parent[key]
        parent[path[-1]] = text
        yield "/" + "/".join(map(str, path)), changed
