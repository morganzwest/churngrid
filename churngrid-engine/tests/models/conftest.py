import pytest

from churngrid_engine.facts import History
from churngrid_engine.models.methods import METHODS
from churngrid_engine.models.training import Trained, train

from .made_up import DATASET, asked, history, quiet


@pytest.fixture(scope="session")
def past() -> History:
    return history(400)


@pytest.fixture(scope="session")
def trained(past: History) -> dict[str, Trained]:
    return {method: train(asked(past, method), [method], 3, DATASET, quiet) for method in METHODS}
