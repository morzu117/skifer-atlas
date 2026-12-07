"""Disposition du dépôt d'un espace (plan 0005).

```
atlas.yaml                         # schema_version, id, name, sector, entities[], main_branch
governance.yaml                    # domaines, membres, rôles (plan 0006)
calendars/<key>.yaml               # format calendrier du moteur Skifer
concepts/<id>.yaml
kpis/<id>.yaml
variants/<kpi-id>/<entity>.yaml
implementations/<kpi-id>/<entity>/<platform>.sql
```

Le nom de fichier est l'identifiant : renommer un domaine ne déplace aucun fichier.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..governance.model import Governance, parse_governance
from ..model.nodes import ConditionText
from ..paths import WORKSPACE_ID_PATTERN
from .git import RepoError

META_FILE = "atlas.yaml"
GOVERNANCE_FILE = "governance.yaml"
FOLDERS = {"concept": "concepts", "kpi": "kpis", "variant": "variants"}
SLUG = r"^[a-z0-9][a-z0-9-]{1,63}\Z"


class EntityMeta(BaseModel):
    model_config = ConfigDict(extra="forbid", regex_engine="python-re")

    id: str = Field(pattern=SLUG)
    label: str | None = Field(default=None, min_length=1)
    perimeter: list[ConditionText] | None = None


class WorkspaceMeta(BaseModel):
    """`atlas.yaml` : identité de l'espace."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal[1] = 1
    id: str = Field(pattern=WORKSPACE_ID_PATTERN)
    name: str = Field(min_length=1)
    sector: str = ""
    entities: list[str | EntityMeta] = Field(default_factory=list)
    main_branch: str = Field(default="main", pattern=r"^[A-Za-z0-9._/-]+$")

    @model_validator(mode="after")
    def validate_entities(self):
        import re

        seen = set()
        for entity in self.entity_details:
            if not re.fullmatch(SLUG, entity.id) or entity.id in seen:
                raise ValueError(f"Entité invalide ou dupliquée : « {entity.id } ».")
            seen.add(entity.id)
        return self

    @property
    def entity_details(self) -> list[EntityMeta]:
        return [EntityMeta(id=e) if isinstance(e, str) else e for e in self.entities]

    @property
    def entity_ids(self) -> list[str]:
        return [e.id for e in self.entity_details]


@dataclass(frozen=True)
class DocumentFile:
    kind: str  # concept | kpi | variant, d'après le dossier
    expected_id: str  # identifiant que le chemin impose
    path: str  # relatif à la racine du dépôt, séparateurs « / »


def require_local_repo(root: Path) -> None:
    """Vérifie la copie d'un espace déjà enregistré, sans exposer son chemin."""
    if not root.is_dir() or not (root / META_FILE).is_file():
        raise RepoError(
            "local_repo_missing",
            "Le dossier local de l'espace ou son fichier atlas.yaml est introuvable. "
            "Restaurez-les, puis réessayez.",
        )


def read_meta(root: Path) -> WorkspaceMeta:
    require_local_repo(root)
    try:
        data = _load(root / META_FILE)
        if data.get("entities", []) is None:
            data["entities"] = []
        return WorkspaceMeta.model_validate(data)
    except FileNotFoundError:
        require_local_repo(root)  # disparition entre le contrôle et l'ouverture
        raise
    except (OSError, ValueError) as error:
        raise RepoError("invalid_workspace", "« atlas.yaml » absent ou invalide dans "
                        f"le dépôt de cet espace : {error}") from error


def read_governance(root: Path) -> Governance | None:
    """La gouvernance du dépôt, ou None si elle manque ou n'est pas valide."""
    path = root / GOVERNANCE_FILE
    if not path.exists():
        return None
    return parse_governance(path.read_text(encoding="utf-8"))[0]


def _load(path: Path) -> dict:
    """Mapping YAML du fichier ; `ValueError` si son contenu n'en est pas un."""
    with path.open(encoding="utf-8") as handle:
        try:
            data = yaml.safe_load(handle)
        except yaml.YAMLError as error:
            raise ValueError(f"{path.name} : YAML illisible.") from error
    if not isinstance(data, dict):
        raise ValueError(f"{path.name} doit être un mapping YAML.")  # noqa: TRY004
    return data


def document_files(root: Path) -> list[DocumentFile]:
    """Documents du dépôt, dans un ordre stable. Une variante a pour identifiant
    `<kpi-id>--<entité>`, comme dans les exemples du plan 0001."""
    files = []
    for kind in ("concept", "kpi"):
        for path in sorted((root / FOLDERS[kind]).glob("*.yaml")):
            files.append(DocumentFile(kind, path.stem, path.relative_to(root).as_posix()))
    for path in sorted((root / FOLDERS["variant"]).glob("*/*.yaml")):
        files.append(DocumentFile(
            "variant", f"{path.parent.name}--{path.stem}", path.relative_to(root).as_posix(),
        ))
    return files


def variant_path(kpi_id: str, entity: str) -> str:
    return f"{FOLDERS['variant']}/{kpi_id}/{entity}.yaml"


def document_path(kind: str, document_id: str) -> str:
    return f"{FOLDERS[kind]}/{document_id}.yaml"
