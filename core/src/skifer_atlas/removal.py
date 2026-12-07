"""Aperçu et retrait local d'un espace (plan 0039)."""

from __future__ import annotations

import json
import time
from contextlib import ExitStack
from pathlib import Path

from . import connections, sheet
from .compare import orchestrate
from .connectors import drafts, known_connections, logins, oauth, snowflake
from .filelock import file_lock, file_lock_if_free
from .files import remove_tree
from .githost import device
from .paths import workspace_dir
from .repo.git import RepoError, clone_lock, mask_remote_url, run_git
from .repo.layout import read_meta
from .repo.sync import retirement_marker, sync_marker
from .vault import Vault
from .vault.keyring_vault import GITHUB_ENTRY
from .workspaces import (
    get_workspace,
    index_path,
    load_registry,
    registry_lock,
    repo_dir,
    save_registry,
)

REMOVAL_CLONE_WAIT_SECONDS = 15.0
REMOVAL_CLONE_POLL_SECONDS = 0.1


def _workspace(ws: str):
    found = get_workspace(ws)
    if found is None:
        raise RepoError("not_found", "Espace inconnu.")
    return found


def _busy(ws: str) -> bool:
    db = index_path(ws)
    with orchestrate._jobs_lock:
        if any(job.db == db for job in orchestrate._jobs.values()):
            return True
    locks = workspace_dir(ws).parent / ".locks"
    # Deux sondes concurrentes ne doivent pas se prendre l'une l'autre pour une opération.
    with file_lock(locks / f"{ws}.busy-check.lock", 10):
        with file_lock_if_free(sync_marker(ws)) as free:
            if not free:
                return True
        for path in locks.glob(f"{ws}.comparison-*.lock"):
            with file_lock_if_free(path) as free:
                if not free:
                    return True
    return False


def _drafts(folder: Path) -> list[dict]:
    paths = sorted((folder / ".atlas" / "drafts").glob("*.json"))
    paths += sorted((folder / ".atlas" / "proposal-drafts").glob("*/.atlas/drafts/*.json"))
    result = []
    for path in paths:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            document = raw.get("document", {}) if isinstance(raw, dict) else {}
            label = document.get("label") if isinstance(document, dict) else None
        except (OSError, ValueError):
            label = None
        result.append({"id": path.stem, "label": label if isinstance(label, str) and label else path.stem})
    return result


def _credentials(ws: str, vault: Vault) -> tuple[list, list[str]]:
    points = connections.registry(ws).access_points
    ids = {point.id for point in points} | set(drafts.list_for(ws)) | set(logins.list_for(ws)) | set(known_connections.list_for(ws)) | {GITHUB_ENTRY}
    present = sorted(entry for entry in ids if vault._read(f"{ws}/{entry}") is not None)
    return points, present


def _preview(ws: str) -> dict:
    workspace = _workspace(ws)
    repo = repo_dir(ws)
    count = 0
    if repo.is_dir() and (repo / "atlas.yaml").is_file():
        args = ["rev-list", "--count"]
        args += (["--branches", "--not", "--remotes"] if workspace.git_remote
                 else [read_meta(repo).main_branch])
        count = int(run_git(args, repo).strip())
    editor_drafts = _drafts(workspace_dir(ws))
    points, credentials = _credentials(ws, Vault())
    attached = bool(workspace.git_remote)
    return {"name": workspace.name, "git_remote": mask_remote_url(workspace.git_remote) if attached else None,
            "attached": attached, "unpushed_commits": count, "drafts": editor_drafts,
            "credentials": credentials,
            "credential_platforms": {point.id: point.platform for point in points
                                     if point.id in credentials},
            "losses": bool(count or editor_drafts or not attached),
            "busy": _busy(ws)}


def preview(ws: str) -> dict:
    # Lecture seule : une lecture des propositions qui tient le clone ne rend pas l'espace occupé.
    return _preview(ws)


def remove(ws: str, confirm_name: str | None = None) -> dict:
    _workspace(ws)
    if _busy(ws):
        raise RepoError("workspace_busy", "Cet espace est en cours d'utilisation.")
    with ExitStack() as stack:
        deadline = time.monotonic() + REMOVAL_CLONE_WAIT_SECONDS
        while True:
            try:
                timeout = max(0.0, min(REMOVAL_CLONE_POLL_SECONDS, deadline - time.monotonic()))
                stack.enter_context(clone_lock(repo_dir(ws), timeout=timeout))
                break
            except RepoError as error:
                if error.code != "clone_busy":
                    raise
                if _busy(ws) or time.monotonic() >= deadline:
                    raise RepoError("workspace_busy", "Cet espace est en cours d'utilisation.") from None
        info = _preview(ws)
        if info["busy"]:
            raise RepoError("workspace_busy", "Cet espace est en cours d'utilisation.")
        with registry_lock():
            current = _workspace(ws)
            info["name"] = current.name
            if info["losses"] and confirm_name != info["name"]:
                raise RepoError("confirmation_required", "Tapez le nom exact de l'espace pour confirmer.")
        with connections._draft_lock:
            connections._retiring.add(ws)
            connections._generations[ws] = connections._generations.get(ws, 0) + 1
        try:
            return _finish_removal(ws, info)
        finally:
            with connections._draft_lock:
                connections._retiring.discard(ws)


def _finish_removal(ws: str, info: dict) -> dict:
    vault = Vault()
    points, credentials = _credentials(ws, vault)
    revoked, failed = [], []
    for point in points:
        credential = vault.get(ws, point.id)
        if credential is None:
            continue
        try:
            result = connections.revoke(ws, point.id, vault)
            if credential.kind in ("oauth", "sso"):
                (revoked if result["remote_revoked"] else failed).append(point.id)
        except Exception:  # noqa: BLE001 — aucun détail de plateforme dans la réponse ou les logs
            failed.append(point.id)
    oauth.FLOWS.forget_workspace(ws)
    snowflake.SSO_FLOWS.forget_workspace(ws)
    device.forget_flows(ws)
    with connections._draft_lock:
        for key in [key for key in connections._draft_attempts if key[0] == ws]:
            connections._draft_attempts.pop(key, None)
    for key in [key for key in snowflake.LIVE if key[0] == ws]:
        snowflake.close_quietly(snowflake.LIVE.pop(key))
    _, credentials = _credentials(ws, vault)
    for entry in credentials:
        vault.delete(ws, entry)
    logins.delete_workspace(ws)
    drafts.delete_workspace(ws)
    known_connections.delete_workspace(ws)
    # Les connexions DuckDB sont ouvertes à la demande et fermées par leurs appelants.
    from .api.routes import editor, workspaces

    with editor._guard:
        editor._cache.pop(repo_dir(ws), None)
    sheet._cached_analysis.cache_clear()
    key = str(repo_dir(ws).resolve())
    with workspaces._auto_lock:
        workspaces._auto_attempts.pop(key, None)
        workspaces._auto_locks.pop(key, None)
    with registry_lock():
        registry = load_registry()
        registry.workspaces = [item for item in registry.workspaces if item.id != ws]
        save_registry(registry)
    folder = workspace_dir(ws)
    retired = folder.with_name(f".retire-{ws}-{time.time_ns()}")
    folder_left = False
    if folder.exists():
        try:
            folder.rename(retired)
        except OSError:
            try:
                remove_tree(folder)
            except OSError:
                retirement_marker(ws).touch()
                folder_left = True
        else:
            try:
                remove_tree(retired)
            except OSError:
                folder_left = True
    return {"removed": True, "git_remote": info["git_remote"], "revoked": revoked,
            "revocation_failed": failed, "folder_left": folder_left}
