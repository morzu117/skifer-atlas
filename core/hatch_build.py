"""Empaquette la mesure autonome 0052 depuis le checkout ou son sdist."""
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class GabaritHook(BuildHookInterface):
    def initialize(self, version, build_data):
        root = Path(self.root)
        source = root / "mesure_gabarit.py"
        if not source.is_file():
            source = root.parent / "scripts/mesure_gabarit.py"
        build_data["force_include"][str(source)] = "mesure_gabarit.py"
