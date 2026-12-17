"""Contrat des deux blocs du KPI canonique (plan 0049, P1)."""

from copy import deepcopy

import pytest
from conftest import read_fixture
from graphs import build
from graphs import revenu_net as revenue_graph
from jsonschema import Draft202012Validator

from skifer_atlas.diff import DiffContext, diff
from skifer_atlas.model import validate_data
from skifer_atlas.model.check import check_document
from skifer_atlas.model.jsonschema import document_json_schema
from skifer_atlas.model.resolve import ResolvedGraph, resolve

METRIC = {"name": "revenu_net", "unit": "currency", "additivity": "additive",
          "multi_entity": "union_rows"}
CONVERSION = {"to": "EUR", "rate_relation": "finance.taux", "rate_date": "period_end"}
COMPLETENESS = {"rows_per_entity_period": 1, "threshold": 1.0, "delay": "P3D"}
VALIDATOR = Draft202012Validator(document_json_schema())


@pytest.fixture
def revenu_net():
    return revenue_graph()


def diagnostics(raw):
    return [(issue.code, issue.path, issue.severity) for issue in check_document(build(raw))]


def test_metric_names_the_output_measure(revenu_net):
    assert diagnostics(revenu_net) == []
    revenu_net["metrics"].append({**METRIC, "name": "montant_ht"})
    assert diagnostics(revenu_net) == [("unknown_metric_measure", "/metrics/1/name", "error")]


def test_only_the_output_aggregate_declares_measures(revenu_net):
    revenu_net["graph"]["nodes"].append({"id": "n06", "type": "filter", "inputs": ["n05"],
                                         "condition": "entite:is_not_null", "nulls": "drop"})
    revenu_net["graph"]["output"] = "n06"
    assert diagnostics(revenu_net) == [("unknown_metric_measure", "/metrics/0/name", "error")]


def test_duplicate_metric(revenu_net):
    revenu_net["metrics"].append(METRIC)
    assert diagnostics(revenu_net) == [("duplicate_metric", "/metrics/1/name", "error")]


@pytest.mark.parametrize("with_metrics", [True, False])
def test_each_missing_measure_is_informational(revenu_net, with_metrics):
    revenu_net["graph"]["nodes"][-1]["measures"].append(["*", "factures", "count"])
    if not with_metrics:
        del revenu_net["metrics"]
    issues = check_document(build(revenu_net))
    expected = ["factures"] if with_metrics else ["revenu_net", "factures"]
    assert [(i.code, i.severity, i.node_id) for i in issues] == [
        ("missing_metric", "info", "n05") for _ in expected
    ]
    assert all(f"« {name} »" in issue.message for name, issue in zip(expected, issues, strict=True))


def test_non_additive_dimension_must_be_exposed(revenu_net):
    metric = revenu_net["metrics"][0]
    metric.update(additivity="semi_additive", non_additive_dimensions=["mois_fiscal"])
    assert diagnostics(revenu_net) == []
    metric["non_additive_dimensions"].append("date_facture")
    assert diagnostics(revenu_net) == [
        ("unknown_non_additive_dimension", "/metrics/0/non_additive_dimensions/1", "error")]


@pytest.mark.parametrize("key,expected", [("fiscal-nordis", "warning"), ("0fiscal", "warning"),
                                         ("_Fiscal2026", None), ("civil", None)])
def test_calendar_key_warning(revenu_net, key, expected):
    revenu_net["semantics"]["calendar"]["key"] = key
    assert diagnostics(revenu_net) == (
        [("calendar_key_not_sql_identifier", "/semantics/calendar/key", expected)] if expected else [])


@pytest.mark.parametrize("metric", [
    {"name": "bad-name"}, {"unit": "eur"}, {"multi_entity": "sum"}, {"additivity": "semi"},
    {"additivity": "semi_additive"}, {"non_additive_dimensions": ["entite"]},
    {"additivity": "non_additive", "non_additive_dimensions": ["entite"]},
    {"additivity": "semi_additive", "non_additive_dimensions": []},
    {"additivity": "semi_additive", "non_additive_dimensions": ["entite", "entite"]},
    {"additivity": "semi_additive", "non_additive_dimensions": ["bad-name"]},
    {"non_additive_dimensions": None}, {"currency": "EUR"}, {"last_value": {}},
    {"currency_conversion": None}, {"currency_conversion": {"to": "EUR"}},
    {"currency_conversion": {**CONVERSION, "to": "eur"}},
    {"currency_conversion": {**CONVERSION, "rate_date": "period_start"}},
    {"currency_conversion": {**CONVERSION, "rate_relation": 1}},
    {"currency_conversion": {**CONVERSION, "rate": 1}},
])
def test_model_and_schema_refuse_invalid_metric(revenu_net, metric):
    revenu_net["metrics"] = [{**METRIC, **metric}]
    assert not validate_data(revenu_net).valid
    assert not VALIDATOR.is_valid(revenu_net)


@pytest.mark.parametrize("change", [
    {"rows_per_entity_period": 0}, {"rows_per_entity_period": 1.5}, {"rows_per_entity_period": True},
    {"threshold": 0}, {"threshold": -0.5}, {"threshold": 1.1}, {"threshold": "1"},
    {"delay": "P"}, {"delay": "PT"}, {"delay": "P1DT"}, {"delay": "P1M"}, {"delay": "PT6M"},
    {"delay": "P1W"}, {"delay": "PT12S"}, {"denominator": {}},
])
def test_model_and_schema_refuse_invalid_completeness(revenu_net, change):
    revenu_net["completeness"] = {**COMPLETENESS, **change}
    assert not validate_data(revenu_net).valid
    assert not VALIDATOR.is_valid(revenu_net)


@pytest.mark.parametrize("unit,additivity,delay", [
    ("currency", "semi_additive", "P1DT12H"), ("count", "additive", "PT6H"),
    ("quantity", "additive", "P3D"), ("ratio", "non_additive", "P0D"),
])
def test_model_and_schema_accept_contract_values(revenu_net, unit, additivity, delay):
    metric = {**METRIC, "unit": unit, "additivity": additivity}
    if additivity == "semi_additive":
        metric.update(non_additive_dimensions=["mois_fiscal"], multi_entity="combine_results",
                      currency_conversion={**CONVERSION, "rate_date": "transaction_date"})
    revenu_net.update(metrics=[metric], completeness={**COMPLETENESS, "threshold": 0.5, "delay": delay})
    assert diagnostics(revenu_net) == []
    assert VALIDATOR.is_valid(revenu_net)


@pytest.mark.parametrize("target", ["metrics", "metrics[0].unit", "completeness", "completeness.delay"])
def test_variant_cannot_override_canonical_blocks(target):
    raw = read_fixture("revenu-net--nordis-de.yaml")
    raw["overrides"] = [{"node": target, "value": "P3D", "justification": "Essai."}]
    issues = validate_data(raw).issues
    assert [(i.path, i.code) for i in issues] == [("/overrides/0/node", "canonical_only")]
    assert not VALIDATOR.is_valid(raw)


@pytest.mark.parametrize("entity", ["nordis-es", "nordis-de"])
def test_both_variant_modes_inherit_the_blocks(revenu_net, entity):
    revenu_net["completeness"] = COMPLETENESS
    canonical = build(revenu_net)
    variant = read_fixture(f"revenu-net--{entity}.yaml")
    result = resolve(build(variant), canonical)
    assert result.valid
    assert (result.document.metrics, result.document.completeness) == (
        canonical.metrics, canonical.completeness)
    for field in ("metrics", "completeness"):
        assert not validate_data({**variant, field: revenu_net[field]}).valid


@pytest.mark.parametrize("field,before,after", [
    ("metrics", None, [METRIC]), ("metrics", [METRIC], None),
    ("metrics", [METRIC], [{**METRIC, "currency_conversion": CONVERSION}]),
    ("completeness", None, COMPLETENESS), ("completeness", COMPLETENESS, None),
    ("completeness", COMPLETENESS, {**COMPLETENESS, "delay": "PT6H"}),
])
def test_diff_classifies_canonical_blocks(revenu_net, field, before, after):
    def version(block):
        raw = deepcopy(revenu_net)
        if block is None:
            raw.pop(field, None)
        else:
            raw[field] = block
        return ResolvedGraph(build(raw))

    report = diff(version(before), version(after), DiffContext("version"))
    assert not report.identical
    [difference] = report.differences
    assert (difference.classification, difference.severity) == ("critical", "critical")
    [change] = difference.changes
    assert (change.field, change.before, change.after) == (field, before, after)
