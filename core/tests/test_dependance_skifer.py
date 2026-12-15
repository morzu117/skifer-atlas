"""Ce qu'Atlas importe du moteur Skifer (plan 0047, point 1 — Plan 51.0 du moteur).

Atlas n'importe que deux modules du moteur. Les tests ci-dessous le prouvent sur le code
source, puis vérifient que ces deux modules restent importables sans Spark et qu'ils sont
contrôlés par l'autotest du binaire figé : un import ajouté sans y penser casse ici, pas
chez l'utilisateur.
"""

from __future__ import annotations

import ast
import subprocess
import sys
from pathlib import Path

from skifer_atlas.selftest import DYNAMIC_MODULES

SRC = Path(__file__).resolve().parents[1] / "src" / "skifer_atlas"
EXPECTED = {"skifer.core.op_catalog", "skifer.analyzer.frontends"}


def _engine_imports() -> dict[str, list[str]]:
    found: dict[str, list[str]] = {}
    for path in sorted(SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                names = [node.module]
            elif isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            else:
                continue
            for name in names:
                if name == "skifer" or name.startswith("skifer."):
                    found.setdefault(name, []).append(str(path.relative_to(SRC)))
    return found


def test_atlas_imports_exactly_two_engine_modules():
    imports = _engine_imports()
    assert set(imports) == EXPECTED, imports


def test_engine_modules_are_checked_by_the_frozen_binary_selftest():
    assert {name for name in DYNAMIC_MODULES if name.startswith("skifer.")} == EXPECTED


def test_engine_modules_import_without_spark():
    code = (
        "import sys\n"
        + "".join(f"import {name}\n" for name in sorted(EXPECTED))
        + "assert not any(m == 'pyspark' or m.startswith('pyspark.') for m in sys.modules)\n"
    )
    result = subprocess.run([sys.executable, "-c", code], check=False, capture_output=True,
                            text=True)
    assert result.returncode == 0, result.stderr
