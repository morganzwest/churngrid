import pytest
from made_up import history, one_window

from churngrid_engine.facts import History
from churngrid_engine.models.methods import METHODS
from churngrid_engine.models.training import Trained, train

DATASET = "d" * 64


def quiet(_: int, __: str | None = None) -> None:
    pass


@pytest.fixture(scope="session")
def past() -> History:
    return history(400)


@pytest.fixture(scope="session")
def trained(past: History) -> dict[str, Trained]:
    """One version by each method. Only the quickest learns the other windows too."""
    return {method: train(asked(past, method), [method], 3, DATASET, quiet) for method in METHODS}


def asked(past: History, method: str) -> History:
    return past if method == "logistic_regression" else one_window(past)
