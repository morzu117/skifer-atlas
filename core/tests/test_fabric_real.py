"""Recette Fabric hors CI : lecture seule, fixtures en sous-requêtes inline."""

import datetime
import os
import sys
from dataclasses import replace
from decimal import Decimal
from pathlib import Path

import pytest
import sqlglot
from skifer.semantic import compile_export
from sqlglot import exp

from skifer_atlas.compare.compilers import _query_local, execute
from skifer_atlas.compile import compile_document
from skifer_atlas.connectors.access_points import AccessPoint
from skifer_atlas.connectors.base import AuthRejected
from skifer_atlas.connectors.fabric import FabricConnector
from skifer_atlas.export import write_export
from skifer_atlas.repo.git import RepoError
from skifer_atlas.run import open_database

sys.path.insert(0, str(Path(__file__).parent / 'compile'))
from compile_support import FIXTURES, load, nordis_revenue, rows, run

HOST = os.getenv('ATLAS_FABRIC_HOST')
DATABASE = os.getenv('ATLAS_FABRIC_DATABASE')
TOKEN = os.getenv('ATLAS_FABRIC_TOKEN')
pytestmark = [
    pytest.mark.fabric,
    pytest.mark.skipif(not all((HOST, DATABASE, TOKEN)),
                       reason='ATLAS_FABRIC_HOST, ATLAS_FABRIC_DATABASE et ATLAS_FABRIC_TOKEN sont requis'),
]
GUID = '00000000-0000-0000-0000-000000000000'


def connector(database=DATABASE, token=TOKEN):
    point = AccessPoint(id='recette', platform='fabric', host=HOST, database=database,
                        owner='recette', tenant_id=GUID, oauth_client_id=GUID)
    return FabricConnector(point, token)


@pytest.mark.parametrize(('sql', 'kind', 'value'), [
    ('CAST(1 AS INT)', 'int', 1), ('CAST(NULL AS INT)', 'int', None),
    ('CAST(1 AS BIGINT)', 'bigint', 1),
    ('CAST(1 AS SMALLINT)', 'smallint', 1), ('CAST(12.50 AS DECIMAL(10,2))', 'decimal', Decimal('12.50')),
    # Fabric renvoie decimal, float et nvarchar dans les métadonnées TDS.
    ('CAST(12.50 AS NUMERIC(10,2))', 'decimal', Decimal('12.50')),
    ('CAST(1.5 AS FLOAT)', 'float', 1.5), ('CAST(1.5 AS REAL)', 'float', 1.5),
    ('CAST(1 AS BIT)', 'bit', True),
    ("CAST('2026-11-26' AS DATE)", 'date', datetime.date(2026, 11, 26)),
    ("CAST('2026-11-26T10:11:12' AS DATETIME2)", 'datetime2', datetime.datetime(2026, 11, 26, 10, 11, 12)),
    ("CAST('hello' AS VARCHAR(20))", 'nvarchar', 'hello'),
])
def test_types(sql, kind, value):
    result = connector().run_aggregate(f'SELECT {sql} AS valeur')
    assert result.types == [kind]
    assert result.rows == [(value,)]
    assert type(result.rows[0][0]) is type(value)


def test_connexion():
    connector().test()


def test_jeton_refuse():
    with pytest.raises(AuthRejected):
        connector(token='jeton-invalide').test()


def test_base_absente():
    with pytest.raises(RepoError) as err:
        connector(database='atlas_base_absente_348a3a').test()
    assert err.value.code == 'platform_not_found'


def test_max_rows():
    with pytest.raises(RepoError) as err:
        connector().run_aggregate('SELECT v FROM (VALUES (1),(2)) AS t(v)', max_rows=1)
    assert err.value.code == 'result_too_large'


def _literal(value):
    if value is None:
        return 'NULL'
    if isinstance(value, bool):
        return '1' if value else '0'
    if isinstance(value, (int, float, Decimal)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def inline(compiled, folder, *, check=False):
    """Même lecture DuckDB que databricks_recette, sans créer de table Fabric."""
    sources = {}
    with open_database(compiled.sources, folder) as db:
        for source in compiled.sources:
            name = '.'.join('"' + p.replace('"', '""') + '"' for p in source.table.split('.'))
            cursor = db.execute(f'SELECT * FROM {name}')
            columns = cursor.description
            values = cursor.fetchall()
            selects = []
            for row in values:
                fields = []
                for col, value in zip(columns, row, strict=True):
                    kind = exp.DataType.build(str(col[1]), dialect='duckdb').sql(dialect='fabric')
                    fields.append(f'CAST({_literal(value)} AS {kind}) AS [{col[0].replace("]", "]]")}]')
                selects.append('SELECT ' + ', '.join(fields))
            assert selects, source.table
            sources[source.table] = ' UNION ALL '.join(selects)
    tree = sqlglot.parse_one(compiled.sql, read='fabric')
    assert isinstance(tree, exp.Query)
    ctes = {cte.alias_or_name for cte in tree.find_all(exp.CTE)}
    seen = set()
    for table in list(tree.find_all(exp.Table)):
        name = '.'.join(part.name for part in table.parts)
        if name in sources:
            subquery = sqlglot.parse_one(sources[name], read='fabric').subquery(table.alias_or_name)
            table.replace(subquery)
            seen.add(name)
        else:
            assert name in ctes, f"Relation absente des fixtures : {name}"
    assert seen
    if not check:
        assert seen == set(sources)
    return tree.sql(dialect='fabric')


def test_fixtures_revenu_net():
    document, calendars = nordis_revenue()
    folder = FIXTURES / 'revenu-net'
    compiled = compile_document(document, 'fabric', calendars=calendars)
    result = connector().run_aggregate(inline(compiled, folder))
    assert rows(result.columns, result.rows) == run(document, folder, calendars=calendars)


@pytest.mark.parametrize('name', ['ratio-de-sommes', 'moyenne-de-ratios'])
def test_fixtures_ratios(name):
    folder = FIXTURES / 'ratios'
    document = load(folder / f'{name}.yaml')
    compiled = compile_document(document, 'fabric')
    result = connector().run_aggregate(inline(compiled, folder))
    assert rows(result.columns, result.rows) == run(document, folder)


def test_fixtures_nulls():
    folder = FIXTURES / 'nulls'
    document = load(folder / 'kpi.yaml')
    compiled = compile_document(document, 'fabric')
    result = connector().run_aggregate(inline(compiled, folder))
    assert rows(result.columns, result.rows) == run(document, folder)


def test_pipeline_revenu_net_moteur(compiler_space, tmp_path):
    root, data = compiler_space("duckdb")
    out = tmp_path / "pipeline"
    context = write_export(root, "revenu-net", "duckdb", out, "main", None, None, "pipeline")
    compiled = compile_export(out, "fabric")
    model, = compiled.models
    assert model.join_checks
    reader = connector()

    def query(sql):
        statement = inline(replace(context.reference, sql=sql), data, check=sql in model.join_checks)
        return reader.run_aggregate(statement)

    observed = execute(compiled, context, query, 0)
    with open_database(context.reference.sources, data) as db:
        expected = execute(compile_export(out, "duckdb"), context, lambda sql: _query_local(db, sql), 0)
    assert len(expected["cells"]) == 5
    assert all(c["within_tolerance"] for c in expected["cells"])
    assert observed["cells"] == [{k: c[k] for k in ("dims", "metric", "skifer_value")} for c in expected["cells"]]
