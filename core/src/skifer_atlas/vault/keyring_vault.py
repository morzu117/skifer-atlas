"""Coffre personnel : le trousseau de l'OS, rangé par espace (plan 0008, ADR 0001).

Service `skifer-atlas`, compte `<espace>/<point d'accès>`, et `<espace>/@github` pour le
jeton GitHub de l'espace (plan 0025) : `@` n'entre dans aucun identifiant de point
d'accès, les deux ne peuvent pas se confondre. Le backend est choisi
explicitement selon le système, jamais par la découverte de `keyring` : pas de repli
silencieux sur un fichier en clair. Sans trousseau utilisable, `vault_unavailable`.
Les grandes valeurs JSON sont découpées sous `<compte>:<indice>` sur tous les systèmes ;
l’en-tête principal et son empreinte garantissent une lecture complète (ADR 0080).

`ATLAS_VAULT=memory` remplace le trousseau par un coffre en mémoire du processus, pour
les tests et les démonstrations : rien n'est écrit sur disque.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import threading

from keyring.backend import KeyringBackend
from keyring.errors import PasswordDeleteError

from ..paths import is_workspace_id
from ..repo.git import RepoError
from .model import Credential

SERVICE = "skifer-atlas"
GITHUB_ENTRY = "@github"
# Windows : 2 560 octets en UTF-16 ; 1 000 caractères ASCII gardent une marge.
CHUNK_SIZE = 1000
_HEADER = "skifer-atlas:chunks:1:"
_lock = threading.RLock()


class MemoryKeyring(KeyringBackend):
    """Trousseau en mémoire : tests et démonstrations seulement."""

    priority = 0  # jamais choisi par découverte

    def __init__(self) -> None:
        super().__init__()
        self._items: dict[tuple[str, str], str] = {}
        self._lock = threading.Lock()

    def get_password(self, service: str, username: str) -> str | None:
        with self._lock:
            return self._items.get((service, username))

    def set_password(self, service: str, username: str, password: str) -> None:
        with self._lock:
            self._items[(service, username)] = password

    def delete_password(self, service: str, username: str) -> None:
        with self._lock:
            if self._items.pop((service, username), None) is None:
                raise PasswordDeleteError("absent")

    def usernames(self, service: str) -> list[str]:
        with self._lock:
            return sorted(u for s, u in self._items if s == service and ":" not in u)


_memory = MemoryKeyring()


def _unavailable(reason: str) -> RepoError:
    return RepoError("vault_unavailable", f"Trousseau du système indisponible ({reason}) : "
                     "Atlas ne range aucun identifiant ailleurs.")


def system_keyring() -> KeyringBackend:
    """Le trousseau de l'OS, ou `vault_unavailable`."""
    if os.environ.get("ATLAS_VAULT") == "memory":
        return _memory
    try:
        if sys.platform == "darwin":
            from keyring.backends import macOS

            backend: KeyringBackend = macOS.Keyring()
        elif sys.platform == "win32":
            from keyring.backends import Windows

            backend = Windows.WinVaultKeyring()
        else:
            from keyring.backends import SecretService

            backend = SecretService.Keyring()
        backend.priority  # noqa: B018 — lève si le backend n'est pas utilisable ici
    except Exception as error:  # noqa: BLE001 — chaque backend a ses propres erreurs
        raise _unavailable(type(error).__name__) from None
    return backend


def _account(workspace_id: str, access_point_id: str) -> str:
    entry_ok = access_point_id == GITHUB_ENTRY or is_workspace_id(access_point_id)
    if not is_workspace_id(workspace_id) or not entry_ok:
        raise RepoError("not_found", "Espace ou point d'accès invalide.")
    return f"{workspace_id}/{access_point_id}"


class Vault:
    def __init__(self, backend: KeyringBackend | None = None):
        self.backend = backend or system_keyring()

    def _read(self, account: str) -> str | None:
        try:
            return self.backend.get_password(SERVICE, account)
        except Exception:  # noqa: BLE001 — les exceptions dépendent du backend
            raise _unavailable("lecture impossible") from None

    def _write(self, account: str, value: str) -> None:
        try:
            self.backend.set_password(SERVICE, account, value)
        except Exception:  # noqa: BLE001
            raise _unavailable("écriture impossible, éventuellement à cause de la taille") from None

    def _delete(self, account: str) -> bool:
        if self._read(account) is None:
            return False
        try:
            self.backend.delete_password(SERVICE, account)
        except Exception:  # noqa: BLE001
            raise _unavailable("suppression impossible") from None
        return True

    @staticmethod
    def _header(text: str | None) -> dict | None:
        if text is None or not text.startswith(_HEADER):
            return None
        try:
            header = json.loads(text[len(_HEADER):])
            if (not isinstance(header, dict) or type(header.get("count")) is not int
                    or not 0 <= header["count"] <= 100000):
                return None
            return header
        except ValueError:
            return None

    @staticmethod
    def _chunk(account: str, index: int) -> str:
        return f"{account}:{index}"

    def get(self, workspace_id: str, access_point_id: str) -> Credential | None:
        account = _account(workspace_id, access_point_id)
        with _lock:
            text = self._read(account)
            if text is None:
                return None
            if text.startswith(_HEADER):
                header = self._header(text)
                if not header or header.get("state") != "ready" or not header["count"]:
                    return None
                parts = [self._read(self._chunk(account, i)) for i in range(header["count"])]
                if any(part is None for part in parts):
                    return None
                text = "".join(parts)
                if hashlib.sha256(text.encode()).hexdigest() != header.get("sha256"):
                    return None
            try:
                return Credential.from_json(text)
            except (ValueError, TypeError):
                return None  # entrée illisible : traitée comme absente

    def put(self, workspace_id: str, access_point_id: str, credential: Credential) -> None:
        account = _account(workspace_id, access_point_id)
        text = credential.to_json()  # JSON ASCII : un caractère vaut une unité UTF-16
        parts = ([text[i:i + CHUNK_SIZE] for i in range(0, len(text), CHUNK_SIZE)]
                 if len(text) > CHUNK_SIZE else [])
        with _lock:
            old = self._header(self._read(account))
            count = max(old["count"] if old else 0, len(parts))
            if count:
                # L'en-tête provisoire invalide l'ancienne valeur et conserve l'index à nettoyer.
                self._write(account, _HEADER + json.dumps({"state": "pending", "count": count}))
                for i, part in enumerate(parts):
                    self._write(self._chunk(account, i), part)
                for i in range(len(parts), count):
                    self._delete(self._chunk(account, i))
            if parts:
                text = _HEADER + json.dumps({"state": "ready", "count": len(parts),
                                             "sha256": hashlib.sha256(text.encode()).hexdigest()})
            self._write(account, text)
            if access_point_id != GITHUB_ENTRY and credential.kind != "apikey":
                from ..connectors import known_connections

                known_connections.put(workspace_id, access_point_id, "")

    def delete(self, workspace_id: str, access_point_id: str) -> bool:
        account = _account(workspace_id, access_point_id)
        with _lock:
            text = self._read(account)
            if text is None:
                return False
            header = self._header(text)
            if header:
                self._write(account, _HEADER + json.dumps({"state": "pending",
                                                          "count": header["count"]}))
                for i in range(header["count"]):
                    self._delete(self._chunk(account, i))
            return self._delete(account)

    def list_my_connections(self, workspace_id: str,
                            access_point_ids: list[str]) -> dict[str, Credential]:
        """Les entrées de cet espace seulement. Un trousseau ne s'énumère pas : on
        interroge les points d'accès déclarés par l'espace."""
        found = {}
        for access_point_id in access_point_ids:
            credential = self.get(workspace_id, access_point_id)
            if credential is not None:
                found[access_point_id] = credential
        return found
