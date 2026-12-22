"""Diagnostic du binaire figé (plan 0019) : `GET /api/_selftest`.

PyInstaller ne voit que les imports écrits en tête de module. Ce qui se charge à la
demande (dialectes SQLGlot, connecteur Snowflake, backend du trousseau selon le système,
boucle et protocole d'uvicorn, fuseaux horaires) ne casse qu'au premier usage, chez
l'utilisateur. Ce module l'importe d'avance, puis extrait, compile et exécute une petite
requête de bout en bout : si le binaire passe ici, rien ne manque. Aucun appel réseau
par défaut ; la sonde HTTPS est activée explicitement par ATLAS_SELFTEST_HTTPS=1.
"""

from __future__ import annotations

import datetime
import importlib
import os
import shutil
import ssl
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from . import __version__
from .repo.git import RepoError

# Modules chargés à la demande, recensés par les plans 0001 à 0018. Une entrée ajoutée ici
# doit l'être aussi dans `skifer-atlas-server.spec` si PyInstaller ne la trouve pas seul.
DYNAMIC_MODULES = (
    "sqlglot.dialects.databricks",  # SQLGlot charge ses dialectes par leur nom
    "sqlglot.dialects.spark",
    "sqlglot.dialects.snowflake",
    "sqlglot.dialects.bigquery",
    "sqlglot.dialects.fabric",
    "sqlglot.dialects.tsql",
    "sqlglot.dialects.duckdb",
    "truststore",
    "duckdb",
    "skifer_atlas.compare.rest_runner",
    "mesure_gabarit",  # Sélection du chemin d’export (0053).
    "skifer_atlas.connectors.bigquery",
    "skifer_atlas.connectors.fabric",
    "OpenSSL.SSL",
    "pytds.tls",
    "snowflake.connector",  # importé à la première connexion (plan 0018)
    "snowflake.connector.constants",
    "cryptography.hazmat.primitives.serialization",
    "skifer.core.schema_loader",  # Chargement strict du YAML avec ses calendriers (0053).
    "skifer.core.ir",
    "skifer.core.sql_compiler",  # Capacités du pipeline réellement livré (0053).
    "skifer.semantic.json_schema",  # Schéma publié du modèle livré par Atlas.
    "skifer.semantic.validator",  # Cohérence des dimensions et des métriques du modèle.
    "skifer.observability",
    "skifer.observability.certification",
    "skifer.semantic",  # API publique compile_export (0054).
    "skifer.semantic.atlas_manifest",
    "skifer.semantic.atlas_export",  # Vérification du manifeste avant publication locale.
    "skifer.core.op_catalog",
    "skifer.analyzer.frontends",
    "uvicorn.loops.asyncio",  # choisis explicitement dans server.py
    "uvicorn.protocols.http.h11_impl",
)

# Backend du trousseau, choisi selon le système (vault/keyring_vault.py).
KEYRING_BACKENDS = {"darwin": "keyring.backends.macOS", "win32": "keyring.backends.Windows"}

FIXTURE_SQL = """SELECT entite, SUM(montant_ht) AS revenu
FROM gold.finance.factures
WHERE statut = 'VALIDEE'
GROUP BY entite
"""
FIXTURE_ROWS = (("nordis-fr", 120.5, "VALIDEE"), ("nordis-fr", 30, "BROUILLON"),
                ("nordis-de", 80, "VALIDEE"))
EXPECTED = [("nordis-de", 80), ("nordis-fr", 120.5)]


def _modules() -> dict[str, str]:
    from .connectors.snowflake import prepare_environment

    prepare_environment()  # comme avant chaque import du connecteur
    names = [*DYNAMIC_MODULES,
             KEYRING_BACKENDS.get(sys.platform, "keyring.backends.SecretService")]
    found = {}
    for name in names:
        try:
            importlib.import_module(name)
            found[name] = "ok"
        except Exception as error:  # noqa: BLE001 — on rapporte tout, sans s'arrêter
            found[name] = f"{type(error).__name__}: {error}"
    return found


def _pipeline() -> dict[str, Any]:
    """Extraction depuis chaque dialecte source, compilation vers chaque dialecte cible,
    exécution du SQL DuckDB sur trois lignes."""
    import duckdb

    from .compile import compile_document
    from .compile.dialects import DIALECTS
    from .extract import extract_file

    found: dict[str, Any] = {}
    with tempfile.TemporaryDirectory(prefix="atlas-selftest-") as folder:
        path = Path(folder) / "revenu.sql"
        path.write_text(FIXTURE_SQL, encoding="utf-8")
        for source in ("databricks", "snowflake"):
            draft = extract_file(path, source).extractions[0].draft
            if draft.document is None:
                found[f"extract.{source}"] = f"brouillon {draft.status}"
                continue
            found[f"extract.{source}"] = "ok"
            for dialect in DIALECTS:
                compile_document(draft.document, dialect)
            found[f"compile.{source}"] = "ok"
        document = extract_file(path, "databricks").extractions[0].draft.document
    if document is None:
        return found
    connection = duckdb.connect()
    try:
        connection.execute("ATTACH ':memory:' AS gold")
        connection.execute("CREATE SCHEMA gold.finance")
        connection.execute("CREATE TABLE gold.finance.factures "
                           "(entite VARCHAR, montant_ht DECIMAL(18, 2), statut VARCHAR)")
        connection.executemany("INSERT INTO gold.finance.factures VALUES (?, ?, ?)",
                               FIXTURE_ROWS)
        rows = connection.execute(compile_document(document, "duckdb").sql).fetchall()
    finally:
        connection.close()
    rows = sorted((entity, float(total)) for entity, total in rows)
    found["run.duckdb"] = "ok" if rows == EXPECTED else f"résultat inattendu : {rows}"
    return found


def _fabric_tls() -> str:
    """Exerce la chaîne TLS Fabric et la validation du nom, sans réseau."""
    try:
        import certifi
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.x509.oid import NameOID
        from OpenSSL import SSL, crypto
        from pytds import tls

        from .connectors.fabric import _validate_host

        if not tls.OPENSSL_AVAILABLE:
            return "pytds : pyOpenSSL indisponible"
        ca_file = certifi.where()
        with open(ca_file, "rb") as bundle:
            bundle.read(1)
        context = SSL.Context(SSL.TLS_METHOD)
        context.load_verify_locations(ca_file)
        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "selftest")])
        now = datetime.datetime.now(datetime.UTC)
        certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                       .public_key(key.public_key()).serial_number(x509.random_serial_number())
                       .not_valid_before(now).not_valid_after(now + datetime.timedelta(days=1))
                       .add_extension(x509.SubjectAlternativeName([
                           x509.DNSName("*.datawarehouse.fabric.microsoft.com")]), critical=False)
                       .sign(key, hashes.SHA256()))
        certificate = crypto.X509.from_cryptography(certificate)
        if not _validate_host(certificate, b"test.datawarehouse.fabric.microsoft.com"):
            return "certificat Fabric valide refusé"
        if _validate_host(certificate, b"test.example.com"):
            return "certificat Fabric accepté pour un hôte incorrect"
        return "ok"
    except Exception as error:  # noqa: BLE001 — diagnostic sans interrompre les autres contrôles
        return f"{type(error).__name__}: {error}"


def run() -> dict[str, Any]:
    checks: dict[str, str] = {}
    modules = _modules()
    checks["fabric.tls"] = _fabric_tls()
    try:
        checks.update(_pipeline())
    except Exception as error:  # noqa: BLE001
        checks["pipeline"] = f"{type(error).__name__}: {error}"
    try:
        ZoneInfo("Europe/Paris")  # sous Windows, la base vient du paquet tzdata
        checks["zoneinfo"] = "ok"
    except Exception as error:  # noqa: BLE001
        checks["zoneinfo"] = f"{type(error).__name__}: {error}"
    import truststore

    stores = {"darwin": "trousseau macOS", "win32": "magasin Windows"}
    tls = {"platform": sys.platform,
           "store": stores.get(sys.platform, "magasin OpenSSL du système"),
           "injected": ssl.SSLContext is truststore.SSLContext}
    checks["tls"] = "ok" if tls["injected"] else "truststore non injecté"
    if os.environ.get("ATLAS_SELFTEST_HTTPS") == "1":
        try:
            from .githost.device import _open

            _open(urllib.request.Request("https://api.github.com/",
                                        headers={"User-Agent": "skifer-atlas"}),
                  require_success=True)
            checks["tls_https"] = "ok"
        except RepoError as error:
            # Une réponse HTTP, même un refus (limite de débit d'une IP partagée de la CI),
            # prouve que la poignée de main TLS a abouti : c'est ce que la sonde vérifie.
            checks["tls_https"] = "ok" if error.code == "host_failed" else f"{error.code}: {error.message}"
        except Exception as error:  # noqa: BLE001 — diagnostic
            checks["tls_https"] = f"{type(error).__name__}: {error}"
    # Git n'est pas embarqué : c'est un prérequis du poste (README, ADR 0023).
    checks["git"] = "ok" if shutil.which("git") else "absent du poste"
    ok = all(v == "ok" for v in modules.values()) and all(
        v == "ok" for k, v in checks.items() if k != "git")
    return {"ok": ok, "version": __version__, "frozen": bool(getattr(sys, "frozen", False)),
            "platform": sys.platform, "tls": tls, "modules": modules, "checks": checks}
