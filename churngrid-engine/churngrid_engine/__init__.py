"""The ChurnGrid engine."""

from churngrid_contract import CONTRACT_VERSION
from churngrid_contract.models import EngineAbout

VERSION = "0.0.1"


def about() -> EngineAbout:
    """What this engine can do. Each ability is added when its task is finished, never before."""
    return EngineAbout(
        contract=CONTRACT_VERSION,
        name="churngrid",
        version=VERSION,
        can=["windows", "forecast", "compare_methods", "impact", "drift"],
    )
