"""Dialecte Fabric : formes, refus et formules exécutables après traduction."""

import datetime

import duckdb
import pytest
import sqlglot
from compile_support import FIXTURES, catalogue, load, nordis_revenue
from sqlglot import exp
from test_ecarts import computed, kpi, weekly

from skifer_atlas.compile import CompileError, NotCompilable, compile_document, reparse
from skifer_atlas.compile.dialects import aggregate, check_expression, check_window, week_start


def test_fabric_week_iso():
    text = compile_document(weekly(), "fabric").sql
    assert "DATETRUNC(ISO_WEEK," in text
    reparse(text, "fabric")
    # SQLGlot traduit ISO_WEEK littéralement ; DuckDB ne reconnaît que WEEK, ISO par défaut.
    expression = week_start(exp.cast(exp.Literal.string("2026-12-09"), "date"), "fabric")
    translated = sqlglot.transpile("SELECT " + expression.sql("fabric"), read="fabric",
                                   write="duckdb")[0]
    assert duckdb.sql(translated.replace("'ISO_WEEK'", "'WEEK'")).fetchall()[0][0] == datetime.date(
        2026, 12, 7)


@pytest.mark.parametrize("dialect", ["databricks", "snowflake", "bigquery", "duckdb"])
def test_other_weeks_are_monday(dialect):
    expression = week_start(exp.cast(exp.Literal.string("2026-12-09"), "date"), dialect)
    translated = sqlglot.transpile("SELECT " + expression.sql(dialect), read=dialect,
                                   write="duckdb")[0]
    assert duckdb.sql(translated).fetchall()[0][0] == datetime.date(2026, 12, 7)


def test_fabric_average_and_other_aggregates():
    document = kpi([{"id": "n02", "type": "aggregate", "inputs": ["n01"], "group_by": [],
                     "measures": [["a", "moyenne", "avg"], ["*", "n", "count"]]}], "n02")
    text = compile_document(document, "fabric").sql
    assert "AVG(CAST(a AS FLOAT))" in text
    assert "COUNT_BIG(*)" in text
    reparse(text, "fabric")
    expression = aggregate("avg", "a", "fabric").sql("fabric")
    translated = sqlglot.transpile(f"SELECT {expression} FROM (VALUES (1), (2)) AS t(a)",
                                   read="fabric", write="duckdb")[0]
    assert duckdb.sql(translated).fetchall()[0][0] == 1.5
    assert aggregate("stddev", "a", "fabric").sql("fabric") == "STDEV(a)"
    assert aggregate("approx_count_distinct", "a", "fabric").sql("fabric") == \
        "APPROX_COUNT_DISTINCT(a)"


@pytest.mark.parametrize("expression", ["DAYOFWEEK(jour)", "WEEKOFYEAR(jour)",
                                         "WEEK(jour)", "ligne ILIKE 'x'", "a DIV b"])
def test_unfaithful_expressions_are_refused(expression):
    with pytest.raises(NotCompilable) as error:
        check_expression(sqlglot.parse_one(expression), {}, "n02", "fabric")
    assert error.value.node_id == "n02" and error.value.reason


def test_ilike_is_refused_in_document():
    with pytest.raises(NotCompilable, match="n02"):
        compile_document(computed(q="ligne ILIKE 'x'"), "fabric")


def test_window_distinct_and_approximate_are_refused():
    for function in ("count_distinct", "sum_distinct", "approx_count_distinct"):
        with pytest.raises(NotCompilable, match="n02"):
            check_window(function, "n02", "fabric")


def test_plan_fixtures_compile_or_explain_refusal():
    documents = [(load(p), {}) for p in FIXTURES.glob("*/kpi.yaml")]
    document, library = catalogue()
    documents.append((document, {"library": library}))
    document, calendars = nordis_revenue()
    documents.append((document, {"calendars": calendars}))
    for document, options in documents:
        try:
            compile_document(document, "databricks", **options)
        except (CompileError, NotCompilable):
            pass
        else:
            try:
                result = compile_document(document, "fabric", **options)
            except NotCompilable as error:
                assert error.node_id and error.reason
            else:
                assert isinstance(reparse(result.sql, "fabric"), exp.Query)


@pytest.mark.parametrize("expression", ["DAYOFWEEK(jour)", "WEEKOFYEAR(jour)"])
def test_forbidden_calendar_functions_report_fabric_node(expression):
    document = computed(q="a + 1")
    node = next(node for node in document.graph.nodes if node.id == "n02")
    node.expr = expression
    with pytest.raises(NotCompilable, match="n02"):
        compile_document(document, "fabric")


def test_fabric_guard_cast_order_try_cast_and_top():
    from test_ecarts import cardinality_kpi

    text = compile_document(cardinality_kpi(), "fabric").sql
    assert "COUNT_BIG(" in text and "CAST(" in text and "atlas:" in text
    reparse(text, "fabric")
    text = compile_document(computed(q="TRY_CAST(ligne AS INT)"), "fabric").sql
    assert "TRY_CAST(ligne AS INT)" in text
    reparse(text, "fabric")
    order = exp.select("a").from_("t").order_by(
        exp.Ordered(this=exp.column("a"), nulls_first=False)).limit(3).sql("fabric")
    assert "TOP 3" in order and "CASE WHEN a IS NULL" in order
    reparse(order, "fabric")


def test_boolean_projection_is_refused():
    with pytest.raises(NotCompilable, match="n02.*booléenne"):
        compile_document(computed(q="a > b"), "fabric")


def test_fabric_avg_respects_propagated_types():
    document = kpi([
        {"id": "n02", "type": "compute", "inputs": ["n01"], "column": "amount",
         "expr": "CAST(a AS DECIMAL(20, 2))"},
        {"id": "n03", "type": "compute", "inputs": ["n02"], "column": "unknown",
         "expr": "NULL"},
        {"id": "n04", "type": "aggregate", "inputs": ["n03"], "group_by": [],
         "measures": [["a", "integer_avg", "avg"], ["amount", "decimal_avg", "avg"],
                      ["x", "float_avg", "avg"], ["unknown", "unknown_avg", "avg"]]},
    ], "n04")
    text = compile_document(document, "fabric").sql
    assert "AVG(CAST(a AS FLOAT)) AS integer_avg" in text
    assert "AVG(amount) AS decimal_avg" in text
    assert "AVG(x) AS float_avg" in text
    assert "AVG(CAST(unknown AS FLOAT)) AS unknown_avg" in text
    reparse(text, "fabric")

    for dialect in ("fabric", "databricks", "duckdb"):
        expression = aggregate("avg", "amount", dialect, "decimal").sql(dialect)
        query = (f"SELECT {expression} FROM (VALUES (CAST(1.10 AS DECIMAL(20, 2))), "
                 "(CAST(2.20 AS DECIMAL(20, 2)))) AS t(amount)")
        translated = sqlglot.transpile(query, read=dialect, write="duckdb")[0]
        assert duckdb.sql(translated).fetchall()[0][0] == pytest.approx(1.65)


def test_fabric_avg_window_respects_source_type():
    document = kpi([
        {"id": "n02", "type": "compute", "inputs": ["n01"], "column": "amount",
         "expr": "CAST(a AS DECIMAL(20, 2))"},
        {"id": "n03", "type": "temporal", "inputs": ["n02"], "operation": "window",
         "column": "amount", "target": "moving_avg", "function": "avg",
         "order_by": [["a", "asc"]], "frame": "ROWS BETWEEN 1 PRECEDING AND CURRENT ROW"},
        {"id": "n04", "type": "aggregate", "inputs": ["n03"], "group_by": [],
         "measures": [["moving_avg", "result", "avg"]]},
    ], "n04")
    text = compile_document(document, "fabric").sql
    assert "AVG(amount) OVER" in text
    reparse(text, "fabric")


def test_fabric_avg_rows_first_respects_metric_type():
    document = kpi([
        {"id": "n02", "type": "aggregate", "inputs": ["n01"], "group_by": [],
         "measures": [["a", "a", "sum"]]},
        {"id": "n03", "type": "metric_op", "inputs": ["n02"], "order": "rows_first",
         "metrics": [{"name": "amount", "expr": "CAST(a AS DECIMAL(20, 2))"}],
         "aggregate": {"group_by": [], "measures": [["amount", "result", "avg"]]}},
    ], "n03")
    text = compile_document(document, "fabric").sql
    assert "AVG(amount) AS result" in text
    reparse(text, "fabric")
