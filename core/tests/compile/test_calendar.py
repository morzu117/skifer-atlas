"""Lecture du format D1 et compatibilité des calendriers historiques (ADR 0098)."""

from datetime import date

import pytest
import yaml

from skifer_atlas.compile import CompileError, parse_calendar


@pytest.fixture
def declared():
    return {
        "key": "fiscal-test", "version": "2026.1", "grains": ["month", "quarter"],
        "timezone": "Europe/Paris",
        "periods": [
            {"name": "M2", "grain": "month", "start": "2025-11-02", "end": "2025-12-01",
             "value": "2025-11-01"},
            {"name": "Q1", "grain": "quarter", "start": "2025-10-02", "end": "2026-01-01",
             "value": "2025-10-01"},
            {"name": "M1", "grain": "month", "start": "2025-10-02", "end": "2025-11-01",
             "value": "2025-10-01"},
        ],
    }


def test_overlapping_grains_have_separate_periods_and_values(declared):
    calendar = parse_calendar(yaml.safe_dump(declared))
    assert calendar.grains == ("month", "quarter")
    assert calendar.timezone == "Europe/Paris"
    assert calendar.defines_grain("month") and not calendar.defines_grain("day")
    assert [p.name for p in calendar.periods_for("month")] == ["M1", "M2"]
    assert calendar.periods_for("quarter") == (calendar.period("Q1"),)
    assert calendar.period("M1").value == calendar.period("Q1").value == date(2025, 10, 1)


@pytest.mark.parametrize("grains", [None, [], "month", ["month", "month"], ["fortnight"], [{}]])
def test_invalid_grains(declared, grains):
    declared["grains"] = grains
    with pytest.raises(CompileError, match="invalid_calendar.*grains"):
        parse_calendar(yaml.safe_dump(declared))


@pytest.mark.parametrize("timezone", [None, "Europe/Inconnue", "/Europe/Paris"])
def test_declared_grains_require_an_iana_timezone(declared, timezone):
    del declared["timezone"]
    if timezone is not None:
        declared["timezone"] = timezone
    with pytest.raises(CompileError, match="invalid_calendar.*timezone.*IANA"):
        parse_calendar(yaml.safe_dump(declared))


@pytest.mark.parametrize(("field", "value", "message"), [
    ("grain", "year", "non déclaré"), ("grain", None, "non déclaré"),
    ("value", None, "AAAA-MM-JJ"), ("value", "20251001", "AAAA-MM-JJ"),
    ("value", "2025-02-29", "invalide"), ("value", "2025-10-01", "dupliquée"),
    ("name", "Q1", "nom de période dupliqué"), ("name", "non valide", "identifiant"),
    ("start", "2025-11-03", "trou"), ("start", "2025-11-01", "chevauchement"),
    ("end", "2025-10-01", "finit avant"), ("extra", True, "champs inconnus"),
])
def test_period_error_names_its_grain_and_period(declared, field, value, message):
    period = declared["periods"][0]
    if value is None:
        del period[field]
    else:
        period[field] = value
    with pytest.raises(CompileError) as error:
        parse_calendar(yaml.safe_dump(declared))
    [issue] = error.value.issues
    assert issue.code == "invalid_calendar"
    assert message in issue.message and period["name"] in issue.message
    assert str(period.get("grain")) in issue.message


def test_each_declared_grain_needs_periods(declared):
    declared["grains"].append("week")
    with pytest.raises(CompileError, match="grain 'week'.*aucune période"):
        parse_calendar(yaml.safe_dump(declared))


def test_historical_format_keeps_its_inference_gaps_names_and_ignored_fields(declared):
    del declared["grains"]
    declared["timezone"] = "inconnu"
    del declared["periods"][1]  # Omettre le trimestre qui chevauche les mois.
    declared["periods"][0].update(name="M1", start="2025-11-03", value="ignorée", grain="year")
    calendar = parse_calendar(yaml.safe_dump(declared))
    assert calendar.defines_grain("month") and not calendar.defines_grain("year")
    assert calendar.periods_for("month") == calendar.periods
    assert calendar.periods_for("year") == ()
    assert [p.name for p in calendar.periods] == ["M1", "M1"]
    assert calendar.timezone is None and all(p.value is None for p in calendar.periods)
