"""Traduction du DAG Atlas vers les étapes ordonnées du YAML strict Skifer."""

from __future__ import annotations

import re

import mesure_gabarit as gabarit
from sqlglot import exp

from .compile.scope import perimeter_filters
from .model.functions import parse_sql
from .model.graph import GraphView


def template_causes(document, library, target):
    def reference(node):
        upstream = library.kpi(node["kpi"], node["version"])
        measures = inspect(upstream)[2]
        return {k: v for k, v in measures.items() if node.get("columns") is None or k in node["columns"]}

    def inspect(doc):
        graph = doc.graph.model_dump(mode="json", by_alias=True, exclude_none=True)
        return gabarit.measure(graph["nodes"], graph["output"], False, target, reference)

    causes = inspect(document)[0]
    return [reason for reason in gabarit.CAUSES if reason in causes]


def model_key(identifier):
    key = identifier.replace("-", "_")
    return "_" + key if key[0].isdigit() else key


def literal_op(value):
    if isinstance(value, exp.Column):
        return "col:" + value.name
    if isinstance(value, exp.Boolean):
        return "bool:" + str(value.this).lower()
    if isinstance(value, exp.Literal):
        # lit: interprète les chaînes numériques comme des nombres dans Skifer.
        if value.is_string and (re.fullmatch(r"[+-]?[0-9.]+", value.this) or "," in value.this):
            raise ValueError("Le littéral texte ne conserve pas son type dans lit:.")
        return "lit:" + value.this
    if isinstance(value, exp.Neg) and isinstance(value.this, exp.Literal):
        return "lit:-" + value.this.this
    raise ValueError("Valeur de branche CASE hors catalogue.")


def case_spec(node, tree):
    branch, = tree.args["ifs"]
    test = branch.this
    if isinstance(test, exp.Not) and isinstance(test.this, exp.Is):
        source, condition = test.this.this.name, "is_not_null"
    elif isinstance(test, exp.Is):
        source, condition = test.this.name, "is_null"
    else:
        ops = {exp.EQ: "equals", exp.NEQ: "not_equals", exp.LT: "less_than", exp.GT: "greater_than",
               exp.LTE: "less_than_equal", exp.GTE: "greater_than_equal"}
        source = test.this.name
        operand = test.expression
        value = operand.this if isinstance(operand, exp.Literal) else operand.sql()
        condition = ops[type(test)] + ":" + value
    return [source, node.column, ["when:" + condition, "then:" + literal_op(branch.args["true"]),
                                  "else:" + literal_op(tree.args["default"])]]


def column_spec(node, columns):
    expression = node.expr.strip()
    tree = parse_sql(expression)

    source = next((col.name for col in tree.find_all(exp.Column)), next(iter(columns)))
    if isinstance(tree, exp.Case):
        return case_spec(node, tree)
    if isinstance(tree, exp.Column):
        return [source, node.column]
    if isinstance(tree, (exp.Boolean, exp.Literal)):
        return [source, node.column, [literal_op(tree)]]
    if gabarit.arithmetic(expression) is not None:
        # Atlas rend NULL sur un diviseur nul. calc: seul peut rendre inf ou lever.
        guards = set()
        for division in tree.find_all(exp.Div):
            divisor = division.expression.unnest()
            if isinstance(divisor, exp.Column):
                guards.add(divisor.name)
            elif not (isinstance(divisor, exp.Literal) and any(c in "123456789" for c in divisor.this)):
                raise ValueError(f"{node.id} : diviseur sans garantie de valeur non nulle.")
        if guards:
            if len(guards) != 1:
                raise ValueError(f"{node.id} : plusieurs diviseurs potentiellement nuls.")
            return [guards.pop(), node.column, ["when:not_equals:0", "then:calc:" + expression]]
        op = "calc:" + expression
    elif isinstance(tree, (exp.Abs, exp.Upper, exp.Lower, exp.Trim, exp.Length, exp.Ceil)):
        op = tree.key.lower()
    elif isinstance(tree, exp.Cast):
        op = "cast:" + tree.to.sql(dialect="spark").lower()
    elif isinstance(tree, exp.Coalesce):
        fallback = literal_op(tree.expressions[0]) if len(tree.expressions) == 1 else ""
        if not fallback.startswith("lit:"):
            # nvl: ne porte qu'un littéral : un repli sur une colonne changerait le sens.
            raise ValueError(f"{node.id} : COALESCE hors traduction fermée (un seul repli littéral).")
        op = "nvl:" + fallback.removeprefix("lit:")
    elif isinstance(tree, exp.Substring):
        op = f"substring:{tree.args['start'].this},{tree.args['length'].this}"
    else:
        raise ValueError(f"{node.id} : expression sans traduction fermée fidèle.")
    return [source, node.column, [op]]


def strict_condition(condition):
    column, op, *operand = condition.split(":", 2)
    if op in ("contains", "not_contains", "starts_with", "ends_with") and any(
            c in operand[0] for c in ("%", "_", chr(92))):
        raise ValueError(f"{column} : le filtre {op} doit conserver son motif littéral.")
    return condition


class PipelineBuilder:
    def __init__(self, document, schemas, schema, scope, library):
        self.library = library
        self.document = document
        self.view = GraphView(document.graph)
        self.schemas = schemas
        self.schema = schema
        self.prefix = "prep_atlas_" + model_key(document.data_product.id)
        self.scope = scope
        self.filters = perimeter_filters(self.view, scope) if scope else {}
        self.preparations = {}

    def table(self, node_id, name):
        return {"name": name, "alias": node_id, "fields": [[c, c] for c in self.schemas[node_id]]}

    def materialize(self, node_id, pipeline):
        name = f"{self.prefix}__{node_id}"
        if "aggregate" not in pipeline:
            added = {spec[1]: spec for spec in pipeline.get("add_columns", ())}
            if "keep_rank" not in pipeline:
                pipeline.pop("add_columns", None)
                pipeline["select_final"] = [added.get(c, [c, c]) for c in self.schemas[node_id]]
            else:
                pipeline["select_final"] = [[c, c] for c in self.schemas[node_id]]
        self.preparations[name + ".yaml"] = pipeline
        return {"tables": [self.table(node_id, f"{self.schema}.{name}")]}

    def union(self, node):
        # Deux marqueurs distincts rendent chaque ligne orpheline du FULL JOIN,
        # y compris les doublons. La projection aligne ensuite les deux côtés.
        left = None
        origins = {}
        for index, parent in enumerate(node.inputs):
            stage = self.branch(parent)
            if set(stage) != {"tables"}:
                stage = self.materialize(parent, stage)
            table = stage["tables"][0]
            by_name = {spec[1]: spec for spec in table["fields"]}
            supplied = {}
            projections = []
            for position, col in enumerate(node.columns):
                if parent not in col.source:
                    continue
                spec = list(by_name[col.source[parent]])
                spec[1] = f"u{index}_c{position}"
                supplied[col.name] = spec[1]
                projections.append(spec)
            if not projections:
                raise ValueError(f"{node.id} : branche {parent} sans colonne alignée.")
            tag = f"u{index}_tag"
            projections.append([table["fields"][0][0], tag, [f"lit:{index}"]])
            table.update(alias=f"u{index}", fields=projections)
            if left is None:
                left, origins, marker = table, supplied, tag
                continue
            result = []
            for col in node.columns:
                first, second = origins.get(col.name), supplied.get(col.name)
                if first and second:
                    result.append([marker, col.name, ["when:is_null", "then:col:" + second, "else:col:" + first]])
                elif first or second:
                    result.append([first or second, col.name])
            combined = {"tables": [left, table], "join": [{
                "type": "full", "table_from": left["alias"], "table_to": table["alias"],
                "keys": [[marker, tag]], "cardinality": "many_to_many", "check": "none"}], "select_final": result}
            name = f"{self.prefix}__{node.id}_union_{index}"
            self.preparations[name + ".yaml"] = combined
            origins = {spec[1]: f"u0_c{i}" for i, spec in enumerate(result)}
            marker = "u0_tag"
            left = {"name": f"{self.schema}.{name}", "alias": "u0", "fields":
                    [[col, aliased] for col, aliased in origins.items()] + [[result[0][1], marker, ["lit:0"]]]}
        table = self.table(node.id, f"{self.schema}.{name}")
        if node.mode == "all":
            return {"tables": [table]}
        count = "_atlas_count"
        while count in self.schemas[node.id]:
            count += "_"
        distinct = {"tables": [table], "aggregate": {"group_by": list(self.schemas[node.id]),
                                                      "measures": [["*", count, "count"]]}}
        return self.materialize(node.id, distinct)

    def branch(self, node_id):
        node = self.view.by_id[node_id]
        if node.type == "source":
            table = self.table(node_id, node.table)
            if node_id in self.filters:
                table["filter"] = self.filters[node_id]
            return {"tables": [table]}
        if node.type == "kpi_ref":
            upstream = self.library.kpi(node.kpi, node.version)
            upstream_graph = GraphView(upstream.graph)
            formulas = {m.name for key in upstream_graph.ancestors_of_output()
                        if (n := upstream_graph.by_id[key]).type == "metric_op" for m in n.metrics}
            if formulas.intersection(self.schemas[node.id]):
                raise ValueError(f"{node.id} : une métrique dérivée est calculée à la requête du modèle.")
            table = self.table(node_id, f"{self.schema}.atlas_{model_key(node.kpi)}")
            if self.scope:
                for condition in self.scope.perimeter:
                    if condition.split(":", 1)[0] != upstream.entity_column:
                        raise ValueError(f"{node.id} : périmètre ambigu sur le KPI publié {node.kpi}.")
                table["filter"] = list(self.scope.perimeter)
            table["depends_on"] = {"data_product": node.kpi, "version": f"{node.version}.0.0"}
            return {"tables": [table]}
        if node.type == "join":
            return self.join(node)
        if node.type == "union":
            return self.union(node)
        parent = node.inputs[0]
        prior = self.view.by_id[parent]
        if node.type == "filter" and self.is_rank(prior):
            condition = node.condition if isinstance(node.condition, str) else node.condition.expr
            k = int(re.search(r"[1-9][0-9]*$", condition.strip())[0])
            return self.rank(prior, k)
        pipeline = self.branch(parent)
        if node.type == "metric_op":
            if any(self.view.by_id[child].type != "metric_op" for child in self.view.consumers[node.id]):
                raise ValueError(f"{node.id} : une formule du modèle ne peut pas alimenter une étape physique.")
            return pipeline
        if "aggregate" in pipeline or ("keep_rank" in pipeline and node.type != "aggregate"):
            pipeline = self.materialize(parent, pipeline)
        if node.type == "filter":
            return self.filter(node, prior, pipeline)
        if node.type == "compute":
            return self.project(prior, pipeline, column_spec(node, self.schemas[parent]))
        if node.type == "temporal" and node.operation == "to_date":
            kind = self.schemas[parent][node.column].type
            if kind not in ("date", "string") or (node.format and "%" in node.format):
                raise ValueError(f"{node.id} : conversion de date sans traduction stricte fidèle.")
            spec = [node.column, node.target, ["to_date:" + node.format if kind == "string" and node.format
                                              else "cast:date"]]
            return self.project(prior, pipeline, spec)
        if node.type == "temporal" and node.operation == "period":
            return self.period(node, parent, pipeline)
        if node.type == "deduplicate":
            self.deduplicate(node, pipeline)
        elif node.type == "aggregate":
            pipeline["aggregate"] = node.model_dump(mode="json", include={"group_by", "measures", "having"},
                                                    exclude_none=True)
            for condition in node.having or ():
                strict_condition(condition)
        else:
            raise ValueError(f"{node.id} : opération sans traduction fermée fidèle.")
        return pipeline

    def join(self, node):
        tables = []
        for parent in self.view.inputs(node.id):
            branch = self.branch(parent)
            if set(branch) != {"tables"}:
                branch = self.materialize(parent, branch)
            table, = branch["tables"]
            table["alias"] = parent
            tables.append(table)
        cardinality = {"1:1": "one_to_one", "N:1": "many_to_one", "1:N": "one_to_many"}.get(node.cardinality)
        if cardinality is None:
            raise ValueError(f"{node.id} : cardinalité du pipeline inconnue.")
        return {"tables": tables, "join": [{
            "type": node.how, "table_from": tables[0]["alias"], "table_to": tables[1]["alias"],
            "keys": [list(pair) for pair in node.keys], "cardinality": cardinality,
            "check": "required" if node.check == "required" else "none"}]}

    def filter(self, node, prior, pipeline):
        condition = strict_condition(node.condition)
        table_filter = set(pipeline) == {"tables"} and prior.type in ("source", "filter", "kpi_ref")
        if not table_filter and "add_columns" in pipeline:
            pipeline = self.materialize(prior.id, pipeline)
        stage = pipeline["tables"][0] if table_filter else pipeline
        key = "filter" if table_filter else "where"
        if node.nulls == "keep":
            group_key = key + "_groups"
            if group_key in stage:
                pipeline = self.materialize(prior.id, pipeline)
                stage, group_key = pipeline["tables"][0], "filter_groups"
            stage[group_key] = [[condition], [condition.split(":")[0] + ":is_null"]]
        else:
            stage.setdefault(key, []).append(condition)
        return pipeline

    def project(self, prior, pipeline, spec):
        simple = prior.type in ("source", "filter", "kpi_ref") and set(pipeline) == {"tables"}
        if not simple and spec[1] not in self.schemas[prior.id] and "add_columns" not in pipeline:
            pipeline["add_columns"] = [spec]
            return pipeline
        if not simple:
            pipeline = self.materialize(prior.id, pipeline)
        projections = pipeline["tables"][0]["fields"]
        projections[:] = [f for f in projections if f[1] != spec[1]] + [spec]
        return pipeline

    def period(self, node, parent, pipeline):
        if "add_columns" in pipeline or "where" in pipeline or "where_groups" in pipeline:
            pipeline = self.materialize(parent, pipeline)
        if self.schemas[parent][node.column].type != "date":
            raise ValueError(f"{node.id} : calendar_period exige une colonne DATE.")
        # calendar_period transporte la projection du moteur après la jointure.
        # Une clé droite de nom différent y disparaît. Garder sa valeur physique,
        # y compris NULL sur une ligne sans correspondance.
        if pipeline.get("join") and "calendar_period" not in pipeline:
            join, = pipeline["join"]
            right = pipeline["tables"][1]
            occupied = set(self.schemas[parent])
            restored = set()
            for index, (left_key, right_key) in enumerate(join["keys"]):
                if left_key == right_key or right_key not in occupied or join["type"] in ("left_anti", "left_semi"):
                    continue
                carry = f"_atlas_right_{index}"
                while carry in occupied:
                    carry += "_"
                occupied.add(carry)
                origin = next(f for f in right["fields"] if f[1] == right_key)
                right["fields"].append([origin[0], carry, *origin[2:]])
                pipeline.setdefault("add_columns", []).append([carry, right_key])
                restored.add(right_key)
            if node.column in restored:
                pipeline = self.materialize(parent, pipeline)
        for table in pipeline["tables"]:
            for projection in table["fields"]:
                if projection[1] == node.column:
                    if len(projection) == 2:
                        projection.append([])
                    if not projection[2] or projection[2][-1] != "cast:date":
                        projection[2].append("cast:date")
        pipeline.setdefault("calendar_period", []).append({
            "column": node.column, "calendar": self.document.semantics.calendar.key,
            "grain": node.grain, "target": node.target})
        return pipeline

    def deduplicate(self, node, pipeline):
        # Comme le compilateur Atlas, départager les ex æquo sur les colonnes restantes.
        order = list(node.keep.order_by)
        named = set(node.keys) | {col for col, _ in order}
        order.extend((c, "asc") for c in self.schemas[node.id] if c not in named)
        # Atlas place NULL en dernier en ASC et en premier en DESC.
        # keep_rank suit le tri natif : matérialiser ce critère avant chaque colonne.
        occupied = {c.casefold() for c in self.schemas[node.id]}
        ordering = []
        for index, (column, direction) in enumerate(order):
            flag = f"_atlas_null_{index}"
            while flag.casefold() in occupied:
                flag += "_"
            occupied.add(flag.casefold())
            pipeline.setdefault("add_columns", []).append(
                [column, flag, ["when:is_null", "then:lit:1", "else:lit:0"]])
            ordering.extend([[flag, direction], [column, direction]])
        split = 2 * (len(node.keep.order_by) - 1)
        pipeline["keep_rank"] = {"partition_by": node.keys, "order_by": ordering[:split],
                                 "tiebreak": ordering[split:], "k": 1}

    @staticmethod
    def is_rank(node):
        return ((node.type == "temporal" and node.operation == "window") or
                (node.type == "compute" and gabarit.RANK.fullmatch(node.expr.strip())))

    @staticmethod
    def rank_spec(keys, order, k):
        return {"partition_by": keys, "order_by": [list(pair) for pair in order[:-1]],
                "tiebreak": [list(order[-1])], "k": k}

    def rank(self, node, k):
        if node.type == "temporal":
            keys, order, name = node.partition_by, node.order_by, node.target
        else:
            match = gabarit.RANK.fullmatch(node.expr.strip())
            keys = re.split(r"\s*,\s*", match["keys"])
            order = []
            for term in match["order"].split(","):
                col, *direction = term.split()
                order.append((col, direction[0].lower() if direction else "asc"))
            name = node.column
        parent = node.inputs[0]
        pipeline = self.branch(parent)
        if "aggregate" in pipeline or "keep_rank" in pipeline:
            pipeline = self.materialize(parent, pipeline)
        pipeline["keep_rank"] = self.rank_spec(keys, order, k)
        pipeline.setdefault("add_columns", []).append([keys[0], name, [f"lit:{k}"]])
        return pipeline
