import numpy as np
import polars as pl
import pytest
import shap
from hypothesis import given, settings
from hypothesis import strategies as st

from churngrid_engine.facts import History
from churngrid_engine.models.methods import METHODS
from churngrid_engine.models.training import Trained

from .made_up import FACTS, SECTORS, history

type Versions = dict[str, Trained]


@pytest.mark.parametrize("method", METHODS)
def test_parts_add_up_on_ten_thousand_rows(trained: Versions, method: str) -> None:
    rows = history(1200, 0.02, 9).rows.head(10_000)
    assert rows.height == 10_000
    learned = trained[method].windows[90]
    said = learned.explain(rows)
    assert np.abs(said.starting_point + said.points.sum(axis=1) / 100 - said.chance).max() < 1e-6
    # The same with or without the reasons, to the four places that people see
    assert np.abs(learned.chances(rows) - said.chance).max() < 1e-5


@pytest.mark.parametrize("method", ["boosted_trees", "random_forest"])
def test_trees_agree_with_the_reference_library(past: History, trained: Versions, method: str) -> None:
    main, rows = trained[method].windows[90], past.rows.head(300)
    x = main._numbers(rows)
    other = shap.TreeExplainer(main.fitted.booster, feature_perturbation="tree_path_dependent")
    ours, start = main.fitted.pushes(x)
    assert np.abs(ours - other.shap_values(x)).max() < 1e-4
    assert start == pytest.approx(float(np.ravel(other.expected_value)[0]), abs=1e-4)


def test_weights_agree_with_the_reference_library(past: History, trained: Versions) -> None:
    main = trained["logistic_regression"].windows[90]
    x = main._numbers(past.rows)
    each = main.fitted.fitted.weights
    unknown = np.isnan(x)
    z = np.clip((x - [w.mean for w in each]) / [w.deviation for w in each], -4, 4)
    seen = np.hstack([np.where(unknown, 0, z), unknown])
    push = np.array([*(w.push for w in each), *(w.unknown for w in each)])
    other = shap.LinearExplainer((push, main.fitted.fitted.start), shap.maskers.Independent(seen, len(seen)))
    halves = np.split(other.shap_values(seen), 2, axis=1)
    ours, start = main.fitted.pushes(x)
    assert np.abs(ours - (halves[0] + halves[1])).max() < 1e-6
    assert start == pytest.approx(float(other.expected_value), abs=1e-6)


number = st.one_of(st.none(), st.floats(-1e6, 1e6, width=32))


@settings(max_examples=60, deadline=None)
@given(
    row=st.tuples(
        number, number, number, st.sampled_from([None, 0.0, 1.0]), st.sampled_from([*SECTORS, "New", None])
    ),
    method=st.sampled_from(list(METHODS)),
)
def test_any_record_gets_a_chance_and_parts_that_add_up(trained: Versions, row: tuple, method: str) -> None:
    kinds = {f.key: pl.String if f.kind == "category" else pl.Float64 for f in FACTS}
    rows = pl.DataFrame([row], schema=kinds, orient="row")
    said = trained[method].windows[90].explain(rows)
    assert 0 <= said.chance[0] <= 1
    assert abs(said.starting_point + said.points.sum() / 100 - said.chance[0]) < 1e-6


def test_a_value_of_a_category_counts_for_the_whole_fact(past: History, trained: Versions) -> None:
    for made in trained.values():
        main = made.windows[90]
        rows = past.rows.head(1500)
        said = main.explain(rows)
        assert said.points.shape == (rows.height, len(past.facts)) and len(main.columns) == 4 + len(SECTORS)
        retail = (rows["sector"] == "Retail").to_numpy()
        assert said.points[retail, 4].mean() > 0 > said.points[~retail, 4].mean()
