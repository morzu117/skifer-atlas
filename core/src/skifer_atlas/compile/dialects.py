"""Ce qui change d'un dialecte à l'autre (plan 0007, ADR 0004).

SQLGlot traduit l'AST ; ce module dit seulement où sa traduction ne serait pas fidèle
(`NotCompilable`) et fournit les quelques expressions qu'on écrit à la main : agrégats,
tri explicite des nulls, échec volontaire d'une requête, division et début de semaine
identiques d'un moteur à l'autre (plan 0021, ADR 0025), horodatages lus sans dépendre de
la session (plan 0030, ADR 0034).
"""

from __future__ import annotations

from sqlglot import exp

from ..model.functions import infer_type
from .errors import NotCompilable

DIALECTS = ("databricks", "snowflake", "bigquery", "fabric", "duckdb")
DISTINCT_FUNCTIONS = frozenset({"count_distinct", "sum_distinct"})
# Horodatage sans fuseau (heure murale) : TIMESTAMP_NTZ en Databricks, TIMESTAMPNTZ en
# Snowflake, DATETIME en BigQuery, TIMESTAMP en DuckDB. `TIMESTAMP` seul suit en Databricks
# le fuseau de session, en Snowflake `TIMESTAMP_TYPE_MAPPING`.
WALL_CLOCK = "timestampntz"


def aggregate(function: str, source: str, dialect: str = "duckdb",
              source_type: str | None = None) -> exp.Expression:
    """Fonction d'agrégation du catalogue Skifer. Écart-type et variance sont ceux de
    l'échantillon, écrits explicitement : les défauts varient d'un moteur à l'autre."""
    if source == "*":
        return exp.Count(this=exp.Star())
    column = exp.column(source)
    if dialect == "fabric":
        # Un type inconnu pourrait être entier : éviter la troncature par prudence.
        if function == "avg" and source_type in (None, "integer", "boolean"):
            return exp.Avg(this=exp.cast(column, "double"))
        if function in ("stddev", "approx_count_distinct"):
            name = {"stddev": "STDEV", "approx_count_distinct": "APPROX_COUNT_DISTINCT"}[function]
            return exp.Anonymous(this=name, expressions=[column])
    if function == "count_distinct":
        return exp.Count(this=exp.Distinct(expressions=[column]))
    if function == "sum_distinct":
        return exp.Sum(this=exp.Distinct(expressions=[column]))
    builders = {
        "sum": exp.Sum, "avg": exp.Avg, "min": exp.Min, "max": exp.Max, "count": exp.Count,
        "approx_count_distinct": exp.ApproxDistinct, "stddev": exp.StddevSamp,
        "variance": exp.Variance,
    }
    return builders[function](this=column)


def wall_clock(column: exp.Expression, zone: str, dialect: str) -> exp.Expression:
    """Colonne `timestamp` d'une source, lue en heure murale de son fuseau déclaré.

    Un instant est ramené au fuseau déclaré sans passer par le fuseau de session ; pour
    Databricks et Snowflake, une heure murale reste telle quelle.
    - Databricks (plan 0030) : un instant (`TIMESTAMP`, type par défaut) passe par ses
      microsecondes depuis l'époque, puis par l'heure UTC, puis par le fuseau déclaré.
    - Snowflake (plan 0031) : un `TIMESTAMP_LTZ` ou `TIMESTAMP_TZ` passe en `TIMESTAMP_TZ`
      (même instant), puis dans le fuseau déclaré, et perd son décalage.
    - BigQuery (plan 0037) : seul un TIMESTAMP physique est accepté par cette forme à deux
      arguments ; une colonne DATETIME ou texte produit une erreur de type (ADR 0076).
    DuckDB lit la colonne telle quelle."""
    if dialect == "bigquery":
        # DATETIME(instant, fuseau) ne distingue pas une colonne DATETIME ou texte.
        return exp.Anonymous(this="DATETIME", expressions=[column.copy(),
                                                           exp.Literal.string(zone)])
    if dialect == "snowflake":
        # Les deux branches du CASE sont typées avant l'exécution : le cast explicite garde
        # `CONVERT_TIMEZONE` valide pour une colonne sans fuseau ou texte.
        local = exp.ConvertTimezone(target_tz=exp.Literal.string(zone),
                                    timestamp=exp.cast(column.copy(), "timestamptz"))
        is_instant = exp.In(this=exp.Typeof(this=exp.cast(column.copy(), "variant")),
                            expressions=[exp.Literal.string("TIMESTAMP_LTZ"),
                                         exp.Literal.string("TIMESTAMP_TZ")])
        return exp.Case(ifs=[exp.If(this=is_instant, true=exp.cast(local, WALL_CLOCK))],
                        default=exp.cast(column.copy(), WALL_CLOCK))
    if dialect != "databricks":
        return column
    epoch = exp.cast(exp.Literal.string("1970-01-01 00:00:00"), WALL_CLOCK)
    # Les deux branches du CASE sont typées avant l'exécution : le cast explicite garde
    # `UNIX_MICROS` valide pour une colonne sans fuseau ou texte, sans rien changer à un
    # instant.
    utc: exp.Expression = exp.TimestampAdd(this=epoch, expression=exp.UnixMicros(
        this=exp.cast(column.copy(), "timestamp")), unit=exp.var("MICROSECOND"))
    if zone != "UTC":
        utc = exp.ConvertTimezone(source_tz=exp.Literal.string("UTC"),
                                  target_tz=exp.Literal.string(zone), timestamp=utc)
    is_instant = exp.EQ(this=exp.Typeof(this=column.copy()),
                        expression=exp.Literal.string("timestamp"))
    return exp.Case(ifs=[exp.If(this=is_instant, true=utc)],
                    default=exp.cast(column.copy(), WALL_CLOCK))


def ordered(column: str, direction: str) -> exp.Ordered:
    """Tri à l'ordre des nulls explicite (nulls en dernier en croissant, en premier en
    décroissant), pour que Databricks, Snowflake et DuckDB rangent pareil."""
    descending = direction == "desc"
    return exp.Ordered(this=exp.column(column), desc=descending, nulls_first=descending)


def fail(dialect: str, message: exp.Expression) -> exp.Expression:
    """Expression qui fait échouer la requête avec ce message (table de `cardinality.py`)."""
    if dialect == "databricks":
        return exp.Anonymous(this="RAISE_ERROR", expressions=[message])
    if dialect == "duckdb":
        return exp.Anonymous(this="error", expressions=[message])
    if dialect == "bigquery":
        return exp.Anonymous(this="ERROR", expressions=[message])
    # Snowflake n'a pas de fonction d'erreur en SQL : un cast de texte en nombre échoue
    # en citant le texte. Le message dépend des données, il n'est pas plié à la compilation.
    return exp.Cast(this=message, to=exp.DataType.build("int"))


def _zero(node: exp.Expression) -> bool:
    return isinstance(node, exp.Literal) and not node.is_string and float(node.this) == 0


def _nonzero(divisor: exp.Expression) -> exp.Expression:
    """Diviseur nul → NULL. Un littéral non nul, ou un `NULLIF(x, 0)` déjà écrit par
    l'auteur, reste tel quel."""
    if isinstance(divisor, exp.Literal) and not divisor.is_string and not _zero(divisor):
        return divisor
    if isinstance(divisor, exp.Nullif) and _zero(divisor.expression):
        return divisor
    return exp.Nullif(this=divisor, expression=exp.Literal.number(0))


def safe_division(tree: exp.Expression, types: dict[str, str | None]) -> exp.Expression:
    """Division identique dans les trois moteurs : en DOUBLE, et NULL sur un diviseur nul.

    Sans cela, `1 / 3` rend 0,333333 en Snowflake (NUMBER à 6 décimales) et
    0,3333333333333333 ailleurs ; un diviseur nul fait échouer Databricks (ANSI) et
    Snowflake, et rend `inf` en DuckDB. Le numérateur passe en DOUBLE, sauf si un opérande
    l'est déjà. `DIV` et `%` gardent leur type : seul leur diviseur passe par `NULLIF`."""
    # Les divisions les plus profondes d'abord (ordre préfixe inversé) : `a / b / c` ne
    # recaste pas `a / b`, déjà en DOUBLE. L'arbre est modifié sur place.
    for node in reversed(list(tree.find_all(exp.Div, exp.IntDiv, exp.Mod))):
        numerator, divisor = node.this, node.expression
        if isinstance(node, exp.Div) and "double" not in (infer_type(numerator, types),
                                                          infer_type(divisor, types)):
            node.set("this", exp.cast(numerator, "double"))
        node.set("expression", _nonzero(divisor.copy()))
    return tree


def week_start(day: exp.Expression, dialect: str) -> exp.Expression:
    """Lundi de la semaine d'une date. `DATE_TRUNC('WEEK', …)` suit en Snowflake le
    paramètre de session `WEEK_START` ; `DAYOFWEEKISO` (lundi = 1) n'en dépend pas, ni de
    `WEEK_OF_YEAR_POLICY`. Databricks et DuckDB commencent toujours au lundi. Le cast en
    DATE, superflu en Snowflake, garde le type si le SQL est traduit ailleurs."""
    if dialect == "fabric":
        return exp.cast(exp.Anonymous(this="DATETRUNC", expressions=[exp.var("ISO_WEEK"), day]), "date")
    if dialect == "bigquery":
        return exp.cast(exp.Anonymous(this="DATE_TRUNC", expressions=[day, exp.Anonymous(
            this="WEEK", expressions=[exp.var("MONDAY")])]), "date")
    if dialect == "snowflake":
        return exp.cast(exp.DateAdd(this=day, expression=exp.Sub(
            this=exp.Literal.number(1), expression=exp.DayOfWeekIso(this=day.copy())),
            unit=exp.var("DAY")), "date")
    return exp.cast(exp.TimestampTrunc(this=day, unit=exp.var("WEEK")), "date")


def check_window(function: str, node_id: str, dialect: str) -> None:
    if function in DISTINCT_FUNCTIONS and dialect == "fabric":
        raise NotCompilable(dialect, node_id, f"« {function} » est interdit en fenêtre Fabric.")
    if function == "approx_count_distinct" and dialect == "fabric":
        raise NotCompilable(dialect, node_id, "APPROX_COUNT_DISTINCT est interdit en fenêtre Fabric.")
    if function in DISTINCT_FUNCTIONS and dialect == "databricks":
        raise NotCompilable(dialect, node_id, f"« {function} » n'est pas admis en fenêtre "
                            "par Databricks.")
    if function in DISTINCT_FUNCTIONS and dialect == "snowflake":
        raise NotCompilable(dialect, node_id, f"« {function} » n'est admis en fenêtre par "
                            "Snowflake que sans ORDER BY ; une fenêtre temporelle est ordonnée.")
    if function in DISTINCT_FUNCTIONS and dialect == "bigquery":
        raise NotCompilable(dialect, node_id, f"« {function} » n'est admis en fenêtre par "
                            "BigQuery que sans ORDER BY ni cadre ; une fenêtre temporelle "
                            "est ordonnée.")


def check_expression(tree: exp.Expression, types: dict[str, str | None], node_id: str,
                     dialect: str) -> exp.Expression:
    """Fonctions dont la traduction ne serait pas fidèle dans ce dialecte."""
    if dialect == "fabric":
        for node in tree.walk():
            if isinstance(node, (exp.ILike, exp.DayOfWeek, exp.DayOfWeekIso, exp.WeekOfYear, exp.Week, exp.IntDiv)):
                raise NotCompilable(dialect, node_id, f"« {node.sql()} » ne se traduit pas fidèlement en Fabric.")
    for cast in reversed(list(tree.find_all(exp.Cast, exp.TryCast))):
        target = cast.to
        if target.is_type("decimal") and not target.expressions:
            raise NotCompilable(dialect, node_id, "DECIMAL sans précision : chaque moteur "
                                "applique sa propre échelle (Snowflake arrondit à l'entier). "
                                "Écrire DECIMAL(p, s).")
        if dialect == "bigquery" and target.is_type("decimal") and target.expressions:
            params = [int(p.this.this) for p in target.expressions]
            precision, scale = params[0], params[1] if len(params) > 1 else 0
            if scale > 38 or precision - scale > 38:
                raise NotCompilable(dialect, node_id, "DECIMAL(p, s) dépasse la précision "
                                    "ou l'échelle de BIGNUMERIC en BigQuery.")
            if scale > 9 or precision - scale > 29:
                cast.set("to", exp.DataType.build("bigdecimal"))
            else:
                # SQLGlot conserve sinon les paramètres dans SAFE_CAST, contrairement à
                # CAST ; les types paramétrés ne sont pas des types d'expression GoogleSQL.
                cast.set("to", exp.DataType.build("decimal"))
            rounded = exp.Round(this=cast.copy(), decimals=exp.Literal.number(scale))
            if cast is tree:
                tree = rounded
            else:
                cast.replace(rounded)
    if dialect != "snowflake":
        return tree
    for cast in tree.find_all(exp.TryCast):
        argument = cast.this
        known = types.get(argument.name) if isinstance(argument, exp.Column) else None
        if not (isinstance(argument, exp.Literal) and argument.is_string) and known != "string":
            raise NotCompilable(dialect, node_id, "TRY_CAST n'accepte en Snowflake qu'une "
                                "chaîne : l'argument n'en est pas une.")
    return tree


def mark_strings(tree: exp.Expression, types: dict[str, str | None]) -> exp.Expression:
    """Annote les colonnes texte des TRY_CAST : SQLGlot garde alors TRY_CAST en Snowflake."""
    for cast in tree.find_all(exp.TryCast):
        if isinstance(cast.this, exp.Column) and types.get(cast.this.name) == "string":
            cast.this.type = exp.DataType.build("text")
    return tree
