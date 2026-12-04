"""Certificats du système et diagnostic des erreurs de vérification TLS."""

import ssl
import urllib.error

import truststore

_injected = False
TLS_MESSAGE = "Le certificat du service n'a pas pu être vérifié avec le magasin de certificats du système."


def inject() -> None:
    global _injected
    if not _injected:
        try:
            truststore.inject_into_ssl()
        except Exception as error:
            raise RuntimeError("Le magasin de certificats du système est indisponible.") from error
        _injected = True


def verification_failed(error: BaseException) -> bool:
    while isinstance(error, urllib.error.URLError) and isinstance(error.reason, BaseException):
        error = error.reason
    return isinstance(error, ssl.SSLCertVerificationError)
