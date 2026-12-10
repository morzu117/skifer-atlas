"""Connecteur TDS Fabric et adaptations isolées de python-tds 1.17.1."""

from __future__ import annotations

import builtins
import datetime
import socket
import threading
import time
from decimal import Decimal
from importlib.metadata import version
from types import FunctionType, MethodType, SimpleNamespace
from urllib.parse import urlparse

import certifi
import pytds
import sqlglot
from cryptography import x509
from cryptography.x509.oid import NameOID
from pytds import tds_base, tds_session, tds_socket, tls, utils
from sqlglot import exp

from ..masking import mask_secrets
from ..repo.git import RepoError
from .access_points import AccessPoint
from .base import MAX_ROWS, QUERY_TIMEOUT, AuthRejected, QueryResult


def _dns_match(pattern: str, host: str) -> bool:
    pattern, host = pattern.lower().rstrip('.'), host.lower().rstrip('.')
    if '*' not in pattern:
        return pattern == host
    parts, labels = pattern.split('.'), host.split('.')
    return (len(parts) >= 3 and parts[0] == '*' and len(parts) == len(labels)
            and bool(labels[0]) and parts[1:] == labels[1:])


def _validate_host(cert, name: bytes) -> bool:
    try:
        host = name.decode('ascii').split('\\', 1)[0]
        certificate = cert.to_cryptography()
        try:
            san = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        except x509.ExtensionNotFound:
            names = [x.value for x in certificate.subject.get_attributes_for_oid(NameOID.COMMON_NAME)]
        else:
            names = san.get_values_for_type(x509.DNSName)
        return any(_dns_match(item, host) for item in names)
    except (ValueError, UnicodeError):
        return False


def _clone(function, **overrides):
    namespace = dict(function.__globals__)
    namespace.update(overrides)
    cloned = FunctionType(function.__code__, namespace, function.__name__, function.__defaults__,
                          function.__closure__)
    cloned.__kwdefaults__ = function.__kwdefaults__
    return cloned


# Ces adaptations utilisent des méthodes privées de python-tds et sa structure 1.17.1.
if version('python-tds') != '1.17.1':
    raise RuntimeError('Le connecteur Fabric exige python-tds 1.17.1.')

# Des espaces de noms privés conservent les fonctions et modules partagés intacts.
_tls_establish = _clone(tls.establish_channel, validate_host=_validate_host)


def _establish_channel(session):
    login = session.conn._login
    full_name = login.server_name
    login.server_name = full_name.split('\\', 1)[0]
    try:
        return _tls_establish(session)
    finally:
        login.server_name = full_name


_fabric_tls = SimpleNamespace(establish_channel=_establish_channel)


def _prelogin_import(name, globals=None, locals=None, fromlist=(), level=0):
    # parse_prelogin fait « from . import tls » à l'intérieur de la fonction.
    if name == '' and level == 1 and fromlist == ('tls',):
        return SimpleNamespace(tls=_fabric_tls)
    return builtins.__import__(name, globals, locals, fromlist, level)


_prelogin_builtins = vars(builtins).copy()
_prelogin_builtins['__import__'] = _prelogin_import
_parse_prelogin = _clone(tds_session._TdsSession.parse_prelogin,
                         __builtins__=_prelogin_builtins, tls=_fabric_tls)


class _FabricSocket(tds_socket._TdsSocket):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._main_session.parse_prelogin = MethodType(_parse_prelogin, self._main_session)
        self._main_session.log_response_message = lambda msg: None


class _SocketAdapter:
    def __getattr__(self, name):
        return getattr(socket, name)

    def create_connection(self, address, timeout):
        host, port = address
        return socket.create_connection((host.split('\\', 1)[0], port), timeout)


_connect_local = _clone(pytds._connect, socket=_SocketAdapter(), _TdsSocket=_FabricSocket)


def _route_connect(**kwargs):
    # Garder hôte\\instance intact : python-tds le copie dans LOGIN7.
    return _connect_local(**kwargs)


_connect_local.__globals__['_connect'] = _route_connect


class _UtilsAdapter:
    def __getattr__(self, name):
        return getattr(utils, name)

    @staticmethod
    def exponential_backoff(*, work, ex_handler, max_time_sec, first_attempt_time_sec):
        # Un seul essai : python-tds journalise sinon l'exception brute, qui peut
        # contenir un jeton recopié par le serveur, et masque les erreurs de base.
        return work(first_attempt_time_sec)


_connect = _clone(pytds.connect, _connect=_route_connect, utils=_UtilsAdapter())

_TYPES = {
    tds_base.SYBINT2: 'smallint', tds_base.SYBINT4: 'int', tds_base.SYBINT8: 'bigint',
    tds_base.SYBINT1: 'tinyint', tds_base.SYBDECIMAL: 'decimal', tds_base.SYBNUMERIC: 'numeric',
    tds_base.SYBREAL: 'real', tds_base.SYBFLT8: 'float', tds_base.SYBBIT: 'bit',
    tds_base.SYBMSDATE: 'date', tds_base.SYBMSDATETIME2: 'datetime2',
    tds_base.XSYBVARCHAR: 'varchar', tds_base.XSYBNVARCHAR: 'nvarchar',
    tds_base.XSYBCHAR: 'char', tds_base.XSYBNCHAR: 'nchar',
    # NVarCharMaxSerializer.get_typeid() renvoie SYBNTEXT dans python-tds 1.17.1.
    tds_base.SYBNTEXT: 'nvarchar', tds_base.SYBTEXT: 'varchar',
    tds_base.SYBDATETIME: 'datetime', tds_base.SYBDATETIME4: 'datetime',
    tds_base.SYBMONEY: 'money', tds_base.SYBMONEY4: 'money',
    tds_base.SYBBITN: 'bit',
}


def _column_type(col):
    code = col[1]
    size = col[3] if len(col) > 3 else None
    # Normalement pytds renvoie le code du sous-type, mais accepter également les
    # codes nullables avec une taille connue, sans deviner une taille absente.
    sized = {
        tds_base.SYBINTN: {1: 'tinyint', 2: 'smallint', 4: 'int', 8: 'bigint'},
        tds_base.SYBFLTN: {4: 'real', 8: 'float'},
        tds_base.SYBDATETIMN: {4: 'datetime', 8: 'datetime'},
        tds_base.SYBMONEYN: {4: 'money', 8: 'money'},
    }
    if code in sized:
        return sized[code].get(size)
    return _TYPES.get(code)


def _value(value, kind):
    if value is None:
        return None
    try:
        if kind in ('smallint', 'int', 'bigint', 'tinyint'):
            return int(value)
        if kind in ('decimal', 'numeric', 'money'):
            return Decimal(value)
        if kind in ('float', 'real'):
            return float(value)
        if kind == 'bit':
            return bool(value)
        if kind == 'date' and isinstance(value, datetime.date):
            return value
        if kind in ('datetime', 'datetime2') and isinstance(value, datetime.datetime):
            return value
        if kind in ('varchar', 'nvarchar', 'char', 'nchar') and isinstance(value, str):
            return value
    except (ValueError, TypeError, ArithmeticError):
        pass
    raise RepoError('query_failed', f'Valeur Fabric invalide pour le type {kind}.')


class FabricConnector:
    def __init__(self, point: AccessPoint, token: str):
        if point.platform != 'fabric':
            raise RepoError('invalid_access_point', "Un point d'accès Fabric est requis.")
        self.point = point
        self._token = token

    def test(self):
        self.run_aggregate('SELECT 1 AS ok', max_rows=1, timeout=60)

    def _error(self, error):
        masked = mask_secrets(str(error), self._token)
        detail = masked[:500]
        lower = masked.lower()
        number = getattr(error, 'number', 0) or getattr(error, 'msg_no', 0)
        diagnostic = f"SQL {number} : {detail}" if number else detail
        if number == 18456:
            if 'authentication was successful' in lower:
                message = (f"Base {self.point.database} introuvable sur {self.point.host}, "
                           "ou droits insuffisants pour s'y connecter (rôle Viewer au minimum).")
                return RepoError('platform_not_found', mask_secrets(message, self._token))
            return AuthRejected(f'Connexion Fabric refusée : {diagnostic}')
        base_absente = (number in (4060, 911)
                        or any(s in lower for s in ('cannot open database',
                                                    'database does not exist',
                                                    'failed to open the explicitly specified database')))
        if base_absente:
            message = (f'Base {self.point.database} introuvable ou inaccessible sur '
                       f'{self.point.host} : {diagnostic}')
            return RepoError('platform_not_found', mask_secrets(message, self._token))
        if number == 208 or 'invalid object name' in lower:
            return RepoError('platform_not_found', f'Objet Fabric introuvable : {diagnostic}')
        if number == 18456 or isinstance(error, pytds.LoginError) or any(s in lower for s in ('login failed', 'authentication failed', 'invalid token')):
            return AuthRejected(f'Connexion Fabric refusée : {diagnostic}')
        if number in (229, 916) or any(s in lower for s in ('permission', 'denied', 'not authorized')):
            return RepoError('platform_forbidden', f'Accès Fabric refusé : {diagnostic}')
        if isinstance(error, (OSError, pytds.ClosedConnectionError)):
            return RepoError('platform_unreachable', f'Serveur Fabric inaccessible sur le port 1433 ; consultez docs/guides/fabric-mode-operatoire.md. {diagnostic}')
        return RepoError('query_failed', f'Requête Fabric en échec : {diagnostic}')

    def run_aggregate(self, sql: str, max_rows: int = MAX_ROWS, timeout: float = QUERY_TIMEOUT,
                      cancel: threading.Event | None = None) -> QueryResult:
        try:
            tree = sqlglot.parse_one(sql, read='fabric')
            for table in tree.find_all(exp.Table):
                if table.catalog and table.catalog.casefold() != self.point.database.casefold():
                    message = f'Fabric : la table {table.sql(dialect="fabric")} désigne une autre base que {self.point.database} ; déclarez la source en deux parties (<schéma>.<table>) dans la déclinaison.'
                    raise RepoError('table_outside_database', mask_secrets(message, self._token))
            # Le compilateur produit un SELECT ; l'AST permet d'ajouter TOP sans sous-requête.
            limit = tree.args.get('limit')
            if limit is None or not limit.expression.is_int or int(limit.expression.this) > max_rows + 1:
                tree = tree.limit(max_rows + 1)
            sql = tree.sql(dialect='fabric')
        except RepoError:
            raise
        except Exception as error:  # noqa: BLE001 — erreur de parsing traduite sans fuite
            raise RepoError('query_failed', f'SQL Fabric invalide : {mask_secrets(str(error), self._token)[:500]}') from None
        if cancel is not None and cancel.is_set():
            raise RepoError('query_canceled', 'Requête annulée.')
        if timeout <= 0:
            raise RepoError('query_timeout', f'Requête interrompue après {timeout:g} s.')
        done = threading.Event()
        state = {}
        lock = threading.Lock()

        def work():
            conn = None
            try:
                url = urlparse(self.point.host if '://' in self.point.host else 'https://' + self.point.host)
                conn = _connect(dsn=url.hostname, port=url.port or 1433, database=self.point.database,
                                access_token_callable=lambda: self._token, cafile=certifi.where(),
                                validate_host=True, autocommit=True, login_timeout=30,
                                timeout=max(1, timeout), disable_connect_retry=True)
                with lock:
                    state['connection'] = conn
                    stopped = state.get('stopped', False)
                if stopped:
                    return
                cursor = conn.cursor()
                cursor.execute(sql)
                columns = [c[0] for c in cursor.description]
                kinds = []
                for col in cursor.description:
                    kind = _column_type(col)
                    if not kind:
                        detail = f'Colonne {col[0]} : type TDS {col[1]} non agrégeable ou non pris en charge.'
                        raise RepoError('query_failed', mask_secrets(detail, self._token))
                    kinds.append(kind)
                raw = cursor.fetchmany(max_rows + 1)
                if len(raw) > max_rows:
                    raise RepoError('result_too_large', f'Le résultat dépasse {max_rows} lignes.')
                state['result'] = QueryResult(columns, kinds, [tuple(_value(v, k) for v, k in zip(row, kinds, strict=True)) for row in raw])
            except Exception as error:  # noqa: BLE001 — transporter les erreurs du thread
                state['error'] = error
            finally:
                try:
                    if conn is not None:
                        conn.close()
                finally:
                    done.set()

        threading.Thread(target=work, daemon=True).start()
        deadline = time.monotonic() + timeout
        while not done.wait(min(0.05, max(0, deadline - time.monotonic()))):
            code = 'query_canceled' if cancel is not None and cancel.is_set() else 'query_timeout' if time.monotonic() >= deadline else None
            if code:
                with lock:
                    state['stopped'] = True
                    conn = state.get('connection')
                if conn is not None:
                    threading.Thread(target=conn.close, daemon=True).start()
                raise RepoError(code, 'Requête annulée.' if code == 'query_canceled' else f'Requête interrompue après {timeout:g} s.')
        if error := state.get('error'):
            if isinstance(error, RepoError):
                raise error from None
            raise self._error(error) from None
        return state['result']
