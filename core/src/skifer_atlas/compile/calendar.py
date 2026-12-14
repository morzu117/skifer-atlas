"""Calendriers versionnés `calendars/<key>.yaml` du moteur Skifer (plan 0007).

Les bornes sont incluses. Un calendrier déclare ses grains ou, au format historique,
définit un seul grain déduit de la durée des périodes. Le calendrier `civil` n'a pas de fichier.
"""

from __future__ import annotations

import itertools
import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import yaml

from ..model.errors import Issue
from .errors import compile_error

CIVIL = "civil"
GRAINS = ("day", "week", "month", "quarter", "year")
_LENGTHS = {"day": (1, 1), "week": (7, 7), "month": (28, 35), "quarter": (84, 98),
            "year": (364, 371)}


@dataclass(frozen=True)
class Period:
    name: str
    start: date
    end: date
    grain: str | None = None
    value: date | None = None


@dataclass(frozen=True)
class Calendar:
    key: str
    version: str
    periods: tuple[Period, ...]
    grains: tuple[str, ...] = ()
    timezone: str | None = None

    @property
    def grain(self) -> str | None:
        """Grain commun à toutes les périodes, ou None s'il n'y en a pas."""
        if self.grains:
            return self.grains[0] if len(self.grains) == 1 else None
        for grain, (low, high) in _LENGTHS.items():
            if all(low <= (p.end - p.start).days + 1 <= high for p in self.periods):
                return grain
        return None

    def defines_grain(self, grain: str) -> bool:
        return grain in self.grains if self.grains else grain == self.grain

    def periods_for(self, grain: str | None) -> tuple[Period, ...]:
        if not self.grains:
            return self.periods if grain == self.grain else ()
        return tuple(p for p in self.periods if p.grain == grain)

    def grain_issue(self, grain: str, node_id: str) -> Issue | None:
        if grain == "day" or self.defines_grain(grain):
            return None
        return Issue("", node_id, "calendar_grain_unsupported",
                     f"Le calendrier « {self.key} » ne définit pas le grain {grain} "
                     f"demandé par {node_id}.")

    def period(self, name: str) -> Period | None:
        return next((p for p in self.periods if p.name == name), None)


def _date(value: object, where: str) -> date:
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise compile_error("invalid_calendar", f"{where} : date « {value} » invalide, "
                            "AAAA-MM-JJ attendu.") from None


def _declared_date(value: object, where: str) -> date:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise compile_error("invalid_calendar", f"{where} : chaîne AAAA-MM-JJ attendue.")
    return _date(value, where)


def _declared_period(item: object, index: int, grains: list[str], where: str) -> Period:
    if not isinstance(item, dict):
        raise compile_error("invalid_calendar", f"{where} : période #{index} invalide.")
    grain, name = item.get("grain"), item.get("name")
    label = f"{where}, période {name!r} (#{index}), grain {grain!r}"
    extra = item.keys() - {"name", "start", "end", "grain", "value"}
    if extra:
        raise compile_error("invalid_calendar", f"{label} : champs inconnus {list(extra)}.")
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise compile_error("invalid_calendar", f"{label} : identifiant de période invalide.")
    if grain not in grains:
        raise compile_error("invalid_calendar", f"{label} : grain non déclaré.")
    start, end, value = (_declared_date(item.get(k), f"{label}, {k}")
                         for k in ("start", "end", "value"))
    if end < start:
        raise compile_error("invalid_calendar", f"{label} : la période finit avant de commencer.")
    return Period(name, start, end, grain, value)


def _check_contiguous_periods(group: tuple[Period, ...], grain: str, where: str) -> None:
    label = f"{where}, grain {grain!r}"
    if not group:
        raise compile_error("invalid_calendar", f"{label} : aucune période.")
    values = set()
    for period in group:
        if period.value in values:
            raise compile_error("invalid_calendar", f"{label}, période {period.name} : "
                                f"value {period.value} dupliquée.")
        values.add(period.value)
    for before, after in itertools.pairwise(group):
        days = (after.start - before.end).days
        if days != 1:
            problem = "chevauchement" if days <= 0 else "trou"
            raise compile_error("invalid_calendar", f"{label} : {problem} entre les périodes "
                                f"{before.name} et {after.name}.")


def _declared_calendar(raw: dict, where: str) -> Calendar:
    grains = raw["grains"]
    if (not isinstance(grains, list) or not grains or any(g not in GRAINS for g in grains)
            or len(grains) != len(set(grains))):
        raise compile_error("invalid_calendar", f"{where} : grains {grains!r} invalides, liste "
                            f"non vide et sans doublon attendue parmi {', '.join(GRAINS)}.")
    timezone = raw.get("timezone")
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, TypeError, ValueError):
        raise compile_error("invalid_calendar", f"{where} : timezone {timezone!r} invalide, "
                            "un fuseau IANA est requis.") from None
    if not isinstance(raw.get("version"), str) or not raw["version"].strip():
        raise compile_error("invalid_calendar", f"{where} : version non vide attendue.")
    extra = raw.keys() - {"key", "version", "grains", "timezone", "periods"}
    if extra:
        raise compile_error("invalid_calendar", f"{where} : champs inconnus {list(extra)}.")

    periods = []
    names = {}
    for index, item in enumerate(raw["periods"]):
        period = _declared_period(item, index, grains, where)
        if period.name in names:
            raise compile_error("invalid_calendar", f"{where}, période {period.name} : nom de "
                                f"période dupliqué (grains {names[period.name]} et {period.grain}).")
        names[period.name] = period.grain
        periods.append(period)

    periods.sort(key=lambda p: p.start)
    calendar = Calendar(str(raw.get("key", "")), raw["version"], tuple(periods),
                        tuple(grains), timezone)
    for grain in grains:
        _check_contiguous_periods(calendar.periods_for(grain), grain, where)
    return calendar


def parse_calendar(text: str, where: str = "calendrier") -> Calendar:
    try:
        raw = yaml.safe_load(text)
    except (yaml.YAMLError, ValueError):
        raise compile_error("invalid_calendar", f"{where} : YAML illisible.") from None
    if not isinstance(raw, dict) or not isinstance(raw.get("periods"), list) or not raw["periods"]:
        raise compile_error("invalid_calendar", f"{where} : `key`, `version` et `periods` "
                            "sont requis.")
    if "grains" in raw:
        return _declared_calendar(raw, where)
    periods = []
    for item in raw["periods"]:
        if not isinstance(item, dict) or not item.get("name"):
            raise compile_error("invalid_calendar", f"{where} : période sans nom.")
        start, end = _date(item.get("start"), where), _date(item.get("end"), where)
        if end < start:
            raise compile_error("invalid_calendar",
                                f"{where} : la période {item['name']} finit avant de commencer.")
        periods.append(Period(str(item["name"]), start, end))
    periods.sort(key=lambda p: p.start)
    for before, after in itertools.pairwise(periods):
        if after.start <= before.end:
            raise compile_error("invalid_calendar", f"{where} : les périodes {before.name} et "
                                f"{after.name} se chevauchent.")
    return Calendar(str(raw.get("key", "")), str(raw.get("version", "")), tuple(periods))


def load_calendars(folder: Path) -> dict[str, Calendar]:
    """Calendriers d'un dossier `calendars/`, par clé."""
    found: dict[str, Calendar] = {}
    for path in sorted(folder.glob("*.yaml")) if folder.is_dir() else []:
        calendar = parse_calendar(path.read_text(encoding="utf-8"), path.name)
        found[calendar.key or path.stem] = calendar
    return found


def aligned(calendar: Calendar, grain: str) -> bool:
    """Vrai si chaque période commence et finit sur des bornes civiles de ce grain."""
    def starts(day: date) -> bool:
        if grain == "day":
            return True
        if grain == "week":
            return day.weekday() == 0
        if grain == "month":
            return day.day == 1
        if grain == "quarter":
            return day.day == 1 and day.month in (1, 4, 7, 10)
        return day.day == 1 and day.month == 1

    return all(starts(p.start) and starts(date.fromordinal(p.end.toordinal() + 1))
               for p in calendar.periods)
