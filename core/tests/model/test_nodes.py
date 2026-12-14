import pytest
from conftest import MINIMAL_NODES, codes, kpi_with, read_fixture
from sql_guard_cases import ISSUE_ROOTS, typed_sql_cases, typed_sql_document

from skifer_atlas.model import NODE_TYPES, validate_data


def test_every_node_type_has_a_minimal_fixture():
    assert set(MINIMAL_NODES) == set(NODE_TYPES)


@pytest.mark.parametrize("node_type", NODE_TYPES)
def test_minimal_node_is_valid(node_type):
    result = validate_data(kpi_with(MINIMAL_NODES[node_type]))
    assert result.valid, result.issues


@pytest.mark.parametrize(
    ("node_type", "field"),
    [(t, f) for t, node in MINIMAL_NODES.items() for f in node],
)
def test_missing_required_field(node_type, field):
    node = dict(MINIMAL_NODES[node_type])
    del node[field]
    result = validate_data(kpi_with(node))
    expected_node = None if field == "id" else "n01"
    assert (f"/graph/nodes/0/{field}", expected_node, "missing_field") in codes(result)


@pytest.mark.parametrize(
    ("operation", "extra"),
    [
        ("convert_timezone", {"to": "UTC"}),
        ("to_date", {"timezone": "Europe/Paris", "format": "yyyy-MM-dd"}),
        ("period", {"grain": "quarter"}),
        ("window", {"function": "sum", "frame": "ROWS BETWEEN 6 PRECEDING AND CURRENT ROW", "order_by": [["d", "asc"]]}),
    ],
)
def test_temporal_operations(operation, extra):
    node = {k: v for k, v in MINIMAL_NODES["temporal"].items() if k != "grain"}
    node.update(operation=operation, **extra)
    assert validate_data(kpi_with(node)).valid
    for field in extra:
        if field == "format":
            continue
        partial = {k: v for k, v in node.items() if k != field}
        assert (f"/graph/nodes/0/{field}", "n01", "missing_field") in codes(
            validate_data(kpi_with(partial))
        )


def test_unknown_node_type():
    node = dict(MINIMAL_NODES["filter"], type="pivot")
    assert codes(validate_data(kpi_with(node))) == [("/graph/nodes/0/type", "n01", "unknown_node_type")]


def test_filter_without_nulls_is_refused():
    node = {k: v for k, v in MINIMAL_NODES["filter"].items() if k != "nulls"}
    assert ("/graph/nodes/0/nulls", "n01", "missing_field") in codes(validate_data(kpi_with(node)))


@pytest.mark.parametrize(
    ("condition", "canonical"),
    [
        ("statut:eq:validée", "statut:equals:validée"),
        ("statut:=:validée", "statut:equals:validée"),
        ("statut:in: validée ; expédiée", "statut:in:validée,expédiée"),
        ("montant:between:0,100", "montant:between:0,100"),
        ("client_id:is_not_null", "client_id:is_not_null"),
    ],
)
def test_filter_condition_is_rewritten_in_canonical_form(condition, canonical):
    node = dict(MINIMAL_NODES["filter"], condition=condition)
    result = validate_data(kpi_with(node))
    assert result.valid, result.issues
    assert result.document.graph.nodes[0].condition == canonical


@pytest.mark.parametrize(
    "condition",
    ["statut", "statut:pivot:x", "statut:sql:1=1", "statut:equals", "x:is_null:1",
     "montant:between:1", "statut:EQUALS:x", {"expr": "a >"}],
)
def test_invalid_filter_condition(condition):
    node = dict(MINIMAL_NODES["filter"], condition=condition)
    issues = codes(validate_data(kpi_with(node)))
    assert issues and all(code == "invalid_value" for _, _, code in issues)
    assert all(path.startswith("/graph/nodes/0/condition") for path, _, _ in issues)


def test_filter_accepts_sql_expression():
    node = dict(MINIMAL_NODES["filter"], condition={"expr": "statut = 'validée' AND montant > 0"})
    assert validate_data(kpi_with(node)).valid


def test_join_without_cardinality_is_refused():
    node = {k: v for k, v in MINIMAL_NODES["join"].items() if k != "cardinality"}
    assert ("/graph/nodes/0/cardinality", "n01", "missing_field") in codes(
        validate_data(kpi_with(node))
    )


def test_join_bypass_needs_a_reason():
    node = dict(MINIMAL_NODES["join"], check="bypass")
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/bypass_reason", "n01", "missing_field")
    ]
    node["bypass_reason"] = "Doublons connus dans la table de référence, corrigés en amont."
    assert validate_data(kpi_with(node)).valid


def test_join_keys_depend_on_how():
    assert not validate_data(kpi_with(dict(MINIMAL_NODES["join"], keys=[]))).valid
    assert not validate_data(kpi_with(dict(MINIMAL_NODES["join"], how="cross"))).valid
    assert validate_data(kpi_with(dict(MINIMAL_NODES["join"], how="cross", keys=[]))).valid


def test_unquoted_cardinality_gets_a_hint():
    # YAML 1.1 lit 1:1 sans guillemets comme l'entier 61.
    result = validate_data(kpi_with(dict(MINIMAL_NODES["join"], cardinality=61)))
    assert "guillemets" in result.issues[0].message


@pytest.mark.parametrize("expr", ["ROUND(a, 2)", "a + round(b)", "bround(a, 2) * 3"])
def test_round_is_forbidden_in_compute(expr):
    node = dict(MINIMAL_NODES["compute"], expr=expr)
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/expr", "n01", "forbidden_function")
    ]


def test_round_is_forbidden_in_metrics():
    node = dict(MINIMAL_NODES["metric_op"], metrics=[{"name": "m", "expr": "round(a / b, 2)"}])
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/metrics/0/expr", "n01", "forbidden_function")
    ]


def test_unreadable_sql_is_refused():
    node = dict(MINIMAL_NODES["compute"], expr="a + (b")
    assert codes(validate_data(kpi_with(node))) == [("/graph/nodes/0/expr", "n01", "invalid_value")]


@pytest.mark.parametrize("function", ["first", "last"])
def test_first_and_last_are_forbidden(function):
    node = dict(MINIMAL_NODES["aggregate"], measures=[["a", "b", function]])
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/measures/0/2", "n01", "forbidden_function")
    ]


def test_aggregate_aliases_are_rewritten():
    node = dict(MINIMAL_NODES["aggregate"], measures=[["a", "b", "mean"]])
    result = validate_data(kpi_with(node))
    assert result.document.graph.nodes[0].measures == [("a", "b", "avg")]


def test_star_only_with_count():
    node = dict(MINIMAL_NODES["aggregate"], measures=[["*", "n", "sum"]])
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/measures/0", "n01", "invalid_value")
    ]


@pytest.mark.parametrize("column_type", ["date", "timestamp"])
def test_temporal_source_column_needs_timezone_and_format(column_type):
    node = dict(MINIMAL_NODES["source"], columns=[{"name": "d", "type": column_type}])
    assert ("/graph/nodes/0/columns/0/timezone", "n01", "missing_field") in codes(
        validate_data(kpi_with(node))
    )
    node["columns"] = [{"name": "d", "type": column_type, "timezone": "Europe/Paris"}]
    assert ("/graph/nodes/0/columns/0/format", "n01", "missing_field") in codes(
        validate_data(kpi_with(node))
    )


def test_unknown_timezone_is_refused():
    columns = [{"name": "d", "type": "date", "timezone": "Europe/Lutece", "format": "yyyy-MM-dd"}]
    node = dict(MINIMAL_NODES["source"], columns=columns)
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/columns/0/timezone", "n01", "invalid_value")
    ]


def test_binding_needs_a_concept():
    node = dict(MINIMAL_NODES["source"], binding={"x": "commande_id"})
    assert codes(validate_data(kpi_with(node))) == [("/graph/nodes/0/concept", "n01", "missing_field")]


def test_metric_op_rows_first_needs_aggregate():
    node = dict(MINIMAL_NODES["metric_op"], order="rows_first")
    assert codes(validate_data(kpi_with(node))) == [
        ("/graph/nodes/0/aggregate", "n01", "missing_field")
    ]


def test_union_needs_two_inputs():
    node = dict(MINIMAL_NODES["union"], inputs=["n10"])
    assert codes(validate_data(kpi_with(node))) == [("/graph/nodes/0/inputs", "n01", "invalid_value")]


REJECTED_SQL_ROOTS = [
    *ISSUE_ROOTS, "DELETE FROM ventes", "INSERT INTO ventes VALUES (1)",
    "UPDATE ventes SET total = 1", "COMMIT", "USE ventes", "VALUES (1)",
    "GRANT SELECT ON ventes TO lecteur",
]


def expression_node(field, expr):
    if field == "compute":
        return dict(MINIMAL_NODES[field], expr=expr), "/expr"
    if field == "metric_op":
        return dict(MINIMAL_NODES[field], metrics=[{"name": "m", "expr": expr}]), "/metrics/0/expr"
    if field == "filter":
        return dict(MINIMAL_NODES[field], condition={"expr": expr}), "/condition/expr"
    return dict(MINIMAL_NODES["aggregate"], having=[{"expr": expr}]), "/having/0/expr"


@pytest.mark.parametrize("field", ["compute", "metric_op", "filter", "having"])
@pytest.mark.parametrize("expr", REJECTED_SQL_ROOTS)
def test_non_expression_sql_root_is_refused(field, expr):
    node, path = expression_node(field, expr)
    result = validate_data(kpi_with(node))
    assert codes(result) == [(f"/graph/nodes/0{path}", "n01", "invalid_value")]
    assert result.issues[0].message == "Cette expression n'est pas une expression SQL."


@pytest.mark.parametrize("expr", [
    "a", "1", "'texte'", "NULL", "TRUE", "a + 1", "(a)",
    "CASE WHEN a > 0 THEN 1 ELSE 0 END", "COALESCE(a, 0)", "CAST(a AS INT)",
    "TRY_CAST(a AS INT)", "a IN (1, 2)", "a BETWEEN 1 AND 2", "a LIKE 'x'",
    "a IS NULL", "NOT a", "IF(a > 0, 1, 0)", "SUM(a)",
    "ROW_NUMBER() OVER (ORDER BY a)", "DATE '2020-01-01'", "d + INTERVAL 1 DAY",
])
def test_sql_expression_roots_are_accepted(expr):
    node, _ = expression_node("compute", expr)
    result = validate_data(kpi_with(node))
    assert result.valid, result.issues


def test_having_accepts_sql_expression():
    node, _ = expression_node("having", "n > 0")
    result = validate_data(kpi_with(node))
    assert result.valid, result.issues


def window_node(frame):
    return {"id": "n01", "type": "temporal", "operation": "window", "inputs": ["n00"],
            "column": "x", "target": "total", "function": "sum", "order_by": [["d", "asc"]],
            "frame": frame}


@pytest.mark.parametrize("text", ISSUE_ROOTS)
def test_window_frame_refuses_statement(text):
    result = validate_data(kpi_with(window_node(text)))
    assert codes(result) == [("/graph/nodes/0/frame", "n01", "invalid_value")]
    assert result.issues[0].message.startswith("Expression SQL illisible")


@pytest.mark.parametrize("fixture", [
    "commande.yaml", "revenu-net--nordis-es.yaml", "revenu-net--nordis-de.yaml",
])
@pytest.mark.parametrize(("field", "accepted"), [
    ("compute", "a + 1"), ("metric_op", "a - b"), ("filter", "x > 0"), ("having", "n > 0"),
    ("frame", "ROWS BETWEEN 1 PRECEDING AND CURRENT ROW"),
])
@pytest.mark.parametrize("rejected", [None, *ISSUE_ROOTS], ids=["valid", "python", "drop", "select"])
def test_sql_fields_in_concept_and_variants(fixture, field, accepted, rejected):
    document = read_fixture(fixture)
    text = rejected if rejected is not None else accepted
    if field == "frame":
        node, suffix = window_node(text), "/frame"
    else:
        node, suffix = expression_node(field, text)
    if document.get("mode") == "override":
        document["overrides"] = [{"node": "n01", "justification": "Test", "replace": node}]
        path = "/overrides/0/replace" + suffix
    else:
        document["graph"] = {"nodes": [node], "output": "n01"}
        path = "/graph/nodes/0" + suffix
    result = validate_data(document)
    if rejected is None:
        assert result.valid, result.issues
    else:
        assert codes(result) == [(path, "n01", "invalid_value")]
        if field != "frame":
            assert result.issues[0].message == "Cette expression n'est pas une expression SQL."


@pytest.mark.parametrize("text", ISSUE_ROOTS)
def test_typed_sql_fields_refuse_statement(text):
    document = typed_sql_document()
    result = validate_data(document)
    assert result.valid, result.issues
    for path, changed in typed_sql_cases(document, text):
        issues = validate_data(changed).issues
        assert any(i.path == path and i.code == "invalid_value" for i in issues), (path, issues)
