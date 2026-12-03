"""Contenu et écriture des fichiers initiaux d'un espace."""

from pathlib import Path

import yaml

from ..governance.model import dump_governance, initial_governance
from .git import RepoError
from .layout import GOVERNANCE_FILE, META_FILE, WorkspaceMeta


def workspace_contents(meta: WorkspaceMeta, account: str, member_name: str) -> tuple[str, str]:
    """Produit les deux fichiers avec le compte indiqué comme seul référent."""
    return (yaml.safe_dump(meta.model_dump(), allow_unicode=True, sort_keys=False, width=100),
            dump_governance(initial_governance(account, member_name)))


def write_workspace(root: Path, meta: WorkspaceMeta, account: str, member_name: str) -> None:
    """Écrit les deux fichiers sans remplacer un fichier existant."""
    if not root.is_dir():
        raise RepoError("invalid_folder", f"Dossier introuvable : {root}.")
    paths = [root / META_FILE, root / GOVERNANCE_FILE]
    for path in paths:
        if path.exists() or path.is_symlink():
            raise RepoError("workspace_file_exists", f"Le fichier {path} existe déjà.")
    contents = workspace_contents(meta, account, member_name)
    created = []
    try:
        for path, content in zip(paths, contents, strict=True):
            with path.open("x", encoding="utf-8", newline="\n") as handle:
                created.append(path)
                handle.write(content)
    except BaseException:
        for path in reversed(created):
            path.unlink(missing_ok=True)
        raise
