"""Contrat Fabric sans réseau, y compris les adaptations de python-tds."""

import datetime
import threading
import time
from decimal import Decimal
from types import SimpleNamespace

import pytest
from cryptography import x509
from cryptography.x509.oid import NameOID
from pytds import tds_base
from test_fabric_access_points import point

from skifer_atlas.connectors import fabric
from skifer_atlas.connectors.base import AuthRejected
from skifer_atlas.repo.git import RepoError


class Cert:
    def __init__(self, cn, names=None):
        builder = x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)]))
        if names is not None:
            builder = builder.add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in names]), False)
        self.subject = builder._subject_name
        self.extensions = x509.Extensions([x509.Extension(x509.ExtensionOID.SUBJECT_ALTERNATIVE_NAME, False,
                                          x509.SubjectAlternativeName([x509.DNSName(n) for n in names]))] if names is not None else [])

    def to_cryptography(self):
        return self


@pytest.mark.parametrize(('cn', 'names', 'host', 'expected'), [
    ('wrong', ['*.example.com'], b'a.example.com\\INSTANCE', True),
    ('wrong', ['*.example.com'], b'a.b.example.com', False),
    ('wrong', ['f*.example.com'], b'foo.example.com', False),
    ('example.com', None, b'example.com', True),
    ('example.com', ['other.com'], b'example.com', False),
    ('wrong', ['example.com'], b'evil.com', False),
])
def test_tls(cn, names, host, expected):
    assert fabric._validate_host(Cert(cn, names), host) is expected


def test_redirection_nom_login_et_socket(monkeypatch):
    seen = []

    class Sock:
        def setsockopt(self, *args): pass
        def settimeout(self, *args): pass
        def close(self): pass

    class Tds:
        def __init__(self, **kw):
            self.login_info = kw['login']
            self.mars_enabled = False

        def login(self):
            seen.append(self.login_info.server_name)
            if len(seen) == 1:
                return {'server': 'redirect.example\\INSTANCE', 'port': 1433}
            return None

    addresses = []
    monkeypatch.setattr(fabric.socket, 'create_connection', lambda address, timeout: addresses.append(address) or Sock())
    monkeypatch.setitem(fabric._connect_local.__globals__, '_TdsSocket', Tds)
    monkeypatch.setitem(fabric._connect_local.__globals__, 'NonMarsConnection', lambda **kw: kw)
    login = SimpleNamespace(access_token_callable=None, auth=None, query_timeout=30)
    fabric._route_connect(login=login, host='initial.example', port=1433, instance='', timeout=30,
                          pooling=False, key=None, autocommit=True, isolation_level=0,
                          tzinfo_factory=None, sock=None, use_tz=None, row_strategy=None)
    assert seen == ['initial.example', 'redirect.example\\INSTANCE']
    assert addresses == [('initial.example', 1433), ('redirect.example', 1433)]


class Connection:
    def __init__(self, rows=None, error=None, wait=None):
        self.rows = rows if rows is not None else [(1,)]
        self.error, self.wait, self.closed = error, wait, False
        self.description = [('n', tds_base.SYBINT4)]

    def cursor(self): return self

    def execute(self, sql):
        self.sql = sql
        if self.wait: self.wait.wait(1)
        if self.error: raise self.error

    def fetchmany(self, n): return self.rows[:n]
    def close(self): self.closed = True


def test_query(monkeypatch):
    conn = Connection()
    options = {}

    def connect(**kw):
        options.update(kw)
        return conn
    monkeypatch.setattr(fabric, '_connect', connect)
    result = fabric.FabricConnector(point(), 'secret').run_aggregate('SELECT 1 AS n', max_rows=2)
    assert result.rows == [(1,)] and result.types == ['int']
    assert 'TOP 3' in conn.sql and options['database'] == 'lakehouse'
    assert options['validate_host'] and options['login_timeout'] == 30
    assert conn.closed


def test_limit(monkeypatch):
    monkeypatch.setattr(fabric, '_connect', lambda **kw: Connection(rows=[(1,), (2,)]))
    with pytest.raises(RepoError) as err:
        fabric.FabricConnector(point(), 'secret').run_aggregate('SELECT 1', max_rows=1)
    assert err.value.code == 'result_too_large'


def test_cross_database():
    with pytest.raises(RepoError, match='désigne une autre base') as err:
        fabric.FabricConnector(point(), 'secret').run_aggregate('SELECT * FROM other.finance.t')
    assert err.value.code == 'table_outside_database'
    assert 'other.finance.t' in err.value.message and 'lakehouse' in err.value.message


@pytest.mark.parametrize(('error', 'code'), [(Exception('login failed'), 'auth'),
    (Exception('Invalid object name secret'), 'platform_not_found'),
    (Exception('permission denied secret'), 'platform_forbidden'),
    (OSError('unreachable'), 'platform_unreachable'), (Exception('secret'), 'query_failed')])
def test_errors(monkeypatch, error, code):
    def connect(**kw): raise error
    monkeypatch.setattr(fabric, '_connect', connect)
    with pytest.raises((RepoError, AuthRejected)) as err:
        fabric.FabricConnector(point(), 'secret').test()
    assert ('auth' if isinstance(err.value, AuthRejected) else err.value.code) == code
    assert 'secret' not in str(err.value)


@pytest.mark.parametrize('cancel', [True, False])
def test_interruption(monkeypatch, cancel):
    wait = threading.Event()
    conn = Connection(wait=wait)
    monkeypatch.setattr(fabric, '_connect', lambda **kw: conn)
    event = threading.Event()
    if cancel:
        threading.Timer(.02, event.set).start()
    with pytest.raises(RepoError) as err:
        fabric.FabricConnector(point(), 'secret').run_aggregate('SELECT 1', timeout=.1, cancel=event)
    assert err.value.code == ('query_canceled' if cancel else 'query_timeout')
    wait.set()
    time.sleep(.02)
    assert conn.closed


def test_values():
    assert fabric._value('12.50', 'decimal') == Decimal('12.50')
    assert fabric._value(1, 'bit') is True
    assert fabric._value(datetime.date(2026, 1, 1), 'date') == datetime.date(2026, 1, 1)


def test_tls_et_login_separent_le_nom(monkeypatch):
    login = SimpleNamespace(server_name='redirect.example\\INSTANCE')
    session = SimpleNamespace(conn=SimpleNamespace(_login=login))
    names = []
    monkeypatch.setattr(fabric, '_tls_establish', lambda session: names.append(login.server_name))
    fabric._establish_channel(session)
    assert names == ['redirect.example']
    assert login.server_name == 'redirect.example\\INSTANCE'


def test_configuration_pytds(monkeypatch):
    seen = {}

    def fake_connect(**kwargs):
        seen.update(kwargs)
        return 'connexion'
    monkeypatch.setitem(fabric._connect.__globals__, '_connect', fake_connect)
    result = fabric._connect(dsn='server.example', port=1433, database='ma_base',
                             access_token_callable=lambda: 'secret', cafile=fabric.certifi.where(),
                             validate_host=True, autocommit=True, login_timeout=30,
                             timeout=60, disable_connect_retry=True)
    assert result == 'connexion'
    assert seen['login'].database == 'ma_base'
    assert seen['autocommit'] is True
    assert seen['timeout'] == 30


@pytest.mark.parametrize(('kind', 'value', 'expected'), [
    ('smallint', 2, 2), ('bigint', 9007199254740993, 9007199254740993),
    ('numeric', '12.30', Decimal('12.30')), ('real', 1.5, 1.5),
    ('float', 1.5, 1.5), ('varchar', 'été', 'été'),
    ('datetime2', datetime.datetime(2026, 1, 2, 3, 4), datetime.datetime(2026, 1, 2, 3, 4)),
])
def test_conversions(kind, value, expected):
    result = fabric._value(value, kind)
    assert type(result) is type(expected)
    assert result == expected


def test_type_non_agregeable(monkeypatch):
    conn = Connection()
    conn.description = [('v', tds_base.SYBMSXML)]
    monkeypatch.setattr(fabric, '_connect', lambda **kw: conn)
    with pytest.raises(RepoError) as err:
        fabric.FabricConnector(point(), 'secret').test()
    assert err.value.code == 'query_failed'


def test_top_existant_est_borne(monkeypatch):
    conn = Connection()
    monkeypatch.setattr(fabric, '_connect', lambda **kw: conn)
    fabric.FabricConnector(point(), 'secret').run_aggregate('SELECT TOP 100 1 AS n', max_rows=2)
    assert 'TOP 3' in conn.sql


def test_adaptations_sont_locales():
    from pytds import tls

    assert fabric._tls_establish.__globals__['validate_host'] is fabric._validate_host
    assert tls.validate_host is not fabric._validate_host
    assert fabric._parse_prelogin.__globals__['tls'].establish_channel is fabric._establish_channel


def test_test_connecteur(monkeypatch):
    conn = Connection()
    monkeypatch.setattr(fabric, '_connect', lambda **kw: conn)
    fabric.FabricConnector(point(), 'secret').test()
    assert 'TOP 2' in conn.sql


def test_pytds_ne_journalise_pas_exception_avec_jeton(monkeypatch, caplog):
    def failure(**kwargs):
        raise RuntimeError('secret')

    monkeypatch.setitem(fabric._connect.__globals__, '_connect', failure)
    caplog.set_level('INFO')
    with pytest.raises(RuntimeError):
        fabric._connect(dsn='server.example', database='base', cafile=fabric.certifi.where(),
                        access_token_callable=lambda: 'secret', login_timeout=30,
                        disable_connect_retry=True)
    assert 'secret' not in caplog.text


@pytest.mark.parametrize(('server_enc', 'client_enc'), [
    (tds_base.PreLoginEnc.ENCRYPT_REQ, tds_base.PreLoginEnc.ENCRYPT_ON),
    (tds_base.PreLoginEnc.ENCRYPT_ON, tds_base.PreLoginEnc.ENCRYPT_ON),
    (tds_base.PreLoginEnc.ENCRYPT_OFF, tds_base.PreLoginEnc.ENCRYPT_OFF),
])
def test_parse_prelogin_pytds_utilise_tls_fabric(monkeypatch, server_enc, client_enc):
    """Traverser le vrai parseur PRELOGIN et interdire le chemin TLS global."""
    from pytds import tls

    def original_interdit(*args, **kwargs):
        pytest.fail('parse_prelogin a appelé le TLS original')

    monkeypatch.setattr(tls, 'establish_channel', original_interdit)
    calls = []
    monkeypatch.setattr(fabric, '_tls_establish', lambda session: calls.append(session))
    login = tds_base._TdsLogin()
    login.enc_flag = client_enc
    login.server_name = 'redirect.example\\INSTANCE'
    connection = fabric._FabricSocket(sock=SimpleNamespace(), login=login)
    # ENCRYPTION : décalage 6, longueur 1 ; terminateur puis valeur.
    packet = bytes([tds_base.PreLoginToken.ENCRYPTION, 0, 6, 0, 1,
                    tds_base.PreLoginToken.TERMINATOR, server_enc])
    connection._main_session.parse_prelogin(octets=packet, login=login)
    assert calls == [connection._main_session]
    assert login.server_name == 'redirect.example\\INSTANCE'


def test_pytds_garde_derive():
    from importlib.metadata import version

    from pytds import tds_session, tls

    assert version('python-tds') == '1.17.1'
    assert callable(tds_session._TdsSession.parse_prelogin)
    assert callable(tds_session._TdsSession.process_prelogin)
    assert callable(tls.establish_channel) and callable(tls.validate_host)
    assert fabric._parse_prelogin.__code__ is tds_session._TdsSession.parse_prelogin.__code__
    assert fabric._tls_establish.__code__ is tls.establish_channel.__code__


@pytest.mark.parametrize('server_enc', [tds_base.PreLoginEnc.ENCRYPT_OFF,
                                        tds_base.PreLoginEnc.ENCRYPT_NOT_SUP])
def test_prelogin_refuse_abaissement_tls(server_enc):
    login = tds_base._TdsLogin()
    login.enc_flag = tds_base.PreLoginEnc.ENCRYPT_ON
    connection = fabric._FabricSocket(sock=SimpleNamespace(close=lambda: None), login=login)
    packet = bytes([tds_base.PreLoginToken.ENCRYPTION, 0, 6, 0, 1,
                    tds_base.PreLoginToken.TERMINATOR, server_enc])
    with pytest.raises(tds_base.Error):
        connection._main_session.parse_prelogin(octets=packet, login=login)


@pytest.mark.parametrize(('code', 'size', 'kind', 'raw', 'value'), [
    (tds_base.SYBINTN, 2, 'smallint', 12, 12),
    (tds_base.SYBINTN, 4, 'int', 12, 12),
    (tds_base.SYBINTN, 8, 'bigint', 12, 12),
    (tds_base.SYBFLTN, 4, 'real', 1.5, 1.5),
    (tds_base.SYBFLTN, 8, 'float', 1.5, 1.5),
    (tds_base.SYBBITN, 1, 'bit', 1, True),
    (tds_base.SYBDECIMAL, 9, 'decimal', Decimal('12.50'), Decimal('12.50')),
    (tds_base.SYBNUMERIC, 9, 'numeric', Decimal('12.50'), Decimal('12.50')),
    (tds_base.SYBDATETIMN, 8, 'datetime', datetime.datetime(2026, 1, 1), datetime.datetime(2026, 1, 1)),
    (tds_base.SYBMONEYN, 8, 'money', Decimal('1.25'), Decimal('1.25')),
    (tds_base.SYBNTEXT, -1, 'nvarchar', 'été', 'été'),
])
def test_metadonnees_nullables(monkeypatch, code, size, kind, raw, value):
    conn = Connection(rows=[(raw,), (None,)])
    conn.description = [('valeur', code, None, size, None, None, True)]
    monkeypatch.setattr(fabric, '_connect', lambda **kw: conn)
    result = fabric.FabricConnector(point(), 'secret').run_aggregate('SELECT 1')
    assert result.types == [kind]
    assert result.rows == [(value,), (None,)]
    assert type(result.rows[0][0]) is type(value)


def test_codes_description_pytds():
    from pytds import tds_types

    assert tds_types.IntNSerializer(tds_types.IntType()).get_typeid() == tds_base.SYBINT4
    assert tds_types.FloatNSerializer(4).get_typeid() == tds_base.SYBREAL
    assert tds_types.FloatNSerializer(8).get_typeid() == tds_base.SYBFLT8
    assert tds_types.BitNSerializer(tds_types.BitType()).get_typeid() == tds_base.SYBBIT
    assert tds_types.DateTimeNSerializer(8).get_typeid() == tds_base.SYBDATETIME
    assert tds_types.MoneyNSerializer(8).get_typeid() == tds_base.SYBMONEY
    assert tds_types.MsDecimalSerializer().get_typeid() == tds_base.SYBDECIMAL
    assert tds_types.VarCharMaxSerializer().get_typeid() == tds_base.XSYBVARCHAR
    assert tds_types.NVarCharMaxSerializer().get_typeid() == tds_base.SYBNTEXT
    assert tds_types.XmlSerializer().get_typeid() == tds_base.SYBMSXML


@pytest.mark.parametrize(('number', 'state', 'text', 'code'), [
    (4060, 0, 'Cannot open database secret', 'platform_not_found'),
    (18456, 1, "Cannot open database 'lakehouse'. Login failed for user secret", 'auth'),
    (18456, 38, 'Login failed for user secret', 'auth'),
    (18456, 46, 'Login failed for user secret', 'auth'),
    (18456, 1, 'Login failed for user secret', 'auth'),
])
def test_erreurs_connexion_sql(monkeypatch, number, state, text, code):
    error = fabric.pytds.OperationalError(text)
    error.number, error.state = number, state

    def connect(**kw):
        raise error
    monkeypatch.setattr(fabric, '_connect', connect)
    with pytest.raises((RepoError, AuthRejected)) as err:
        fabric.FabricConnector(point(), 'secret').test()
    assert ('auth' if isinstance(err.value, AuthRejected) else err.value.code) == code
    assert str(number) in str(err.value)
    assert 'secret' not in str(err.value)
    if code == 'platform_not_found':
        assert 'lakehouse' in str(err.value) and 'datawarehouse.fabric.microsoft.com' in str(err.value)


def test_type_inconnu_diagnostic_masque(monkeypatch):
    conn = Connection()
    conn.description = [('secret', 241, None, -1, None, None, True)]
    monkeypatch.setattr(fabric, '_connect', lambda **kw: conn)
    with pytest.raises(RepoError) as err:
        fabric.FabricConnector(point(), 'secret').test()
    assert err.value.code == 'query_failed'
    assert '241' in str(err.value) and '***' in str(err.value)
    assert 'secret' not in str(err.value)


@pytest.mark.parametrize("uppercase", [False, True])
def test_18456_authentification_reussie_base_absente(monkeypatch, uppercase):
    message = ("Login failed for user '<token-identified principal>'.Reason: Authentication "
               "was successful, but the database was not found or you have insufficient "
               "permissions to connect to it.")
    error = fabric.pytds.OperationalError(message.upper() if uppercase else message)
    error.number = 18456

    def connect(**kwargs):
        raise error

    monkeypatch.setattr(fabric, '_connect', connect)
    with pytest.raises(RepoError) as err:
        fabric.FabricConnector(point(), 'secret').test()
    assert err.value.code == 'platform_not_found'
    assert err.value.message == (
        "Base lakehouse introuvable sur x.datawarehouse.fabric.microsoft.com, "
        "ou droits insuffisants pour s'y connecter (rôle Viewer au minimum).")


def test_18456_generique_jeton_refuse(monkeypatch):
    error = fabric.pytds.OperationalError('Login failed for user secret')
    error.number = 18456

    def connect(**kwargs):
        raise error

    monkeypatch.setattr(fabric, '_connect', connect)
    with pytest.raises(AuthRejected) as err:
        fabric.FabricConnector(point(), 'secret').test()
    assert 'secret' not in str(err.value)


def test_pipeline_revenu_net_fabric(compiler_space, tmp_path, monkeypatch):
    from skifer_atlas import connections
    from skifer_atlas.compare import compilers

    root, _ = compiler_space("fabric")
    check = Connection([(0,)])
    kpi = Connection([(datetime.date(2025, 10, 1), "FR", Decimal(100))])
    kpi.description = [("mois_fiscal", tds_base.SYBMSDATE), ("entite", tds_base.XSYBNVARCHAR),
                       ("revenu_net", tds_base.SYBDECIMAL)]
    replies = iter([check, kpi])
    monkeypatch.setattr(fabric, "_connect", lambda **kw: next(replies))
    reader = fabric.FabricConnector(point(), "secret")
    monkeypatch.setattr(connections, "access_point", lambda *_: point())
    monkeypatch.setattr(connections, "ensure_usable", lambda *_: None)
    monkeypatch.setattr(connections, "_with_connector", lambda ws, ap, vault, action: action(reader))
    result = compilers.compare(root, tmp_path / "atlas.db", compilers.CompilerRequest(kpi_id="revenu-net",
                               point=point().id), "nordis", None)
    assert "COUNT" in check.sql and "GROUP BY" in check.sql
    assert "_atlas_bridge" in kpi.sql and "TOP 50001" in kpi.sql
    assert result["mode"] == "skifer"
    assert result["cells"] == [{"dims": {"mois_fiscal": "2025-10-01", "entite": "FR"},
                                "metric": "revenu_net", "skifer_value": "100"}]
