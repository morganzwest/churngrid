import copy
import json
import pickle  # noqa: TID251
import re

import numpy as np
import polars as pl
import pytest
from churngrid_contract.models import Fact
from conftest import DATASET, quiet
from made_up import history, one_window

from churngrid_engine.facts import RECORD, History
from churngrid_engine.models.bundles import (
    MANIFEST,
    MODEL,
    BundleRefusedError,
    Version,
    fingerprint,
    open_bundle,
    written,
)
from churngrid_engine.models.methods import DEEPEST, METHODS, MOST_TREES
from churngrid_engine.models.training import Trained, train


def opened(files: dict[str, bytes]) -> Version:
    return open_bundle(files, fingerprint(files))


def altered(made: Trained, change, name: str = MODEL) -> dict[str, bytes]:
    """The same files with something else in one of them, and a fingerprint that fits."""
    files = written(made.manifest, made.windows)
    plain = json.loads(files[name])
    change(plain)
    return files | {name: json.dumps(plain).encode()}


@pytest.mark.parametrize("method", METHODS)
def test_comes_back_exactly(past: History, trained: dict[str, Trained], method: str) -> None:
    made, rows = trained[method], past.rows.head(1000)
    files = written(made.manifest, made.windows)
    again = opened(files)
    assert written(again.manifest, again.windows) == files
    for days, learned in made.windows.items():
        before, after = learned.explain(rows), again.windows[days].explain(rows)
        assert np.array_equal(before.chance, after.chance) and np.array_equal(before.points, after.points)


def test_one_altered_byte_is_noticed(trained: dict[str, Trained]) -> None:
    files = written(trained["boosted_trees"].manifest, trained["boosted_trees"].windows)
    right = fingerprint(files)
    for name in files:
        for at in (0, len(files[name]) // 2, len(files[name]) - 1):
            changed = bytearray(files[name])
            changed[at] ^= 1
            with pytest.raises(BundleRefusedError, match="fingerprint"):
                open_bundle(files | {name: bytes(changed)}, right)
    with pytest.raises(BundleRefusedError, match="fingerprint"):
        open_bundle({MANIFEST: files[MODEL], MODEL: files[MANIFEST]}, right)
    with pytest.raises(BundleRefusedError, match="Unexpected"):
        open_bundle(files | {"more.json": b"{}"}, right)


class Planted:
    ran = False

    def __reduce__(self):
        return (setattr, (Planted, "ran", True))


@pytest.mark.parametrize("name", [MANIFEST, MODEL])
def test_a_pickle_is_never_run(trained: dict[str, Trained], name: str) -> None:
    files = written(trained["boosted_trees"].manifest, trained["boosted_trees"].windows)
    with pytest.raises(BundleRefusedError):
        opened(files | {name: pickle.dumps(Planted())})
    assert not Planted.ran


@pytest.mark.parametrize("text", [b"", b"{", b"[]", b"null", b"[" * 100_000, b'{"90":NaN}', b"\xff\xfe"])
@pytest.mark.parametrize("name", [MANIFEST, MODEL])
def test_nonsense_is_refused(trained: dict[str, Trained], name: str, text: bytes) -> None:
    files = written(trained["logistic_regression"].manifest, trained["logistic_regression"].windows)
    with pytest.raises(BundleRefusedError):
        opened(files | {name: text})


def booster(plain: dict) -> dict:
    return plain["90"]["learner"]["gradient_booster"]["model"]


def grow(plain: dict) -> None:
    booster(plain)["trees"] *= MOST_TREES // len(booster(plain)["trees"]) + 1
    booster(plain)["tree_info"] = [0] * len(booster(plain)["trees"])
    booster(plain)["gbtree_model_param"]["num_trees"] = str(len(booster(plain)["trees"]))


def deepen(plain: dict) -> None:
    """One long branch, one level deeper than allowed. Everything else about it is in order."""
    tree, inner = booster(plain)["trees"][0], DEEPEST + 1
    many = 2 * inner + 1
    tree["left_children"] = [n + 1 if n % 2 == 0 and n < many - 1 else -1 for n in range(many)]
    tree["right_children"] = [n + 2 if n % 2 == 0 and n < many - 1 else -1 for n in range(many)]
    tree["parents"] = [2147483647] + [(n - 1) // 2 * 2 for n in range(1, many)]
    tree["split_indices"] = [0] * many
    for name in (
        "base_weights",
        "default_left",
        "loss_changes",
        "split_conditions",
        "split_type",
        "sum_hessian",
    ):
        tree[name] = [0] * many
    tree["tree_param"]["num_nodes"] = str(many)


def first(plain: dict) -> dict:
    return booster(plain)["trees"][0]


def at_node(name: str, value: int, node: int = 0):
    def change(plain: dict) -> None:
        booster(plain)["trees"][0][name][node] = value

    return change


def drop(name: str):
    return lambda plain: booster(plain)["trees"][0][name].pop()


HOSTILE = {
    "too many trees": grow,
    "too deep": deepen,
    "a child far outside": at_node("left_children", 2**31 - 1),
    "a child before the start": at_node("left_children", -2),
    "a path that never ends": at_node("left_children", 0),
    "one child twice": lambda plain: at_node("left_children", first(plain)["right_children"][0])(plain),
    "a wrong parent": at_node("parents", 3, 1),
    "a number that is not there": at_node("split_indices", 10_000),
    "too few conditions": drop("split_conditions"),
    "too few weights": drop("base_weights"),
    "a category": at_node("split_type", 1),
    "another number of nodes": lambda plain: booster(plain)["trees"][0]["tree_param"].update(num_nodes="1"),
    "another kind": lambda plain: plain["90"]["learner"]["gradient_booster"].update(name="gblinear"),
    "another objective": lambda plain: plain["90"]["learner"]["objective"].update(name="rank:pairwise"),
    "more columns": lambda plain: plain["90"]["learner"]["learner_model_param"].update(num_feature="99"),
    "a window too few": lambda plain: plain.pop("90"),
}


@pytest.mark.parametrize("what", HOSTILE)
def test_hostile_trees_are_refused_before_xgboost_sees_them(trained: dict[str, Trained], what: str) -> None:
    with pytest.raises(BundleRefusedError):
        opened(altered(trained["boosted_trees"], HOSTILE[what]))


@pytest.mark.parametrize(
    "change",
    [
        lambda m: m.update(format="churngrid-model/2"),
        lambda m: m.update(code="import os"),
        lambda m: m["known"].pop(),
        lambda m: m["known"][0]["shares"].pop(),
        lambda m: m["parts"]["90"]["calibration"].update(slope=-1.0),
        lambda m: m["parts"]["90"]["columns"][0].update(fact=99),
        lambda m: m["parts"]["90"]["columns"].pop(),
        lambda m: m.update(horizon=45),
        lambda m: m.update(seed="7"),
    ],
)
@pytest.mark.parametrize("method", ["boosted_trees", "logistic_regression"])
def test_a_manifest_that_does_not_fit_is_refused(trained: dict[str, Trained], method: str, change) -> None:
    with pytest.raises(BundleRefusedError):
        opened(altered(trained[method], change, MANIFEST))


def test_holds_no_row_and_no_rare_name() -> None:
    """T-19. Two records have a sector and a fee of their own."""
    made = one_window(history(300))
    odd = pl.col(RECORD).is_in(["DEMO-00001", "DEMO-00002"])
    rows = made.rows.with_columns(
        pl.when(odd).then(pl.lit("Lighthouse keeping")).otherwise("sector").alias("sector"),
        pl.when(odd).then(98765.43).otherwise("fee").alias("fee"),
    )
    for method in METHODS:
        version = train(
            History(facts=made.facts, rows=rows, horizon=90, today=made.today, dated=True),
            [method],
            1,
            DATASET,
            quiet,
        )
        files = written(version.manifest, version.windows)
        whole = b"".join(files.values())
        assert b"Lighthouse" not in whole and b"DEMO-0" not in whole
        numbers = np.array(re.findall(rb"[:,\[](-?[0-9][0-9.eE+-]*)", whole), dtype=np.float64)
        assert len(numbers) > 50 and np.abs(numbers - 98765.43).min() > 1
        assert "Lighthouse" not in json.dumps(version.shown, default=str)


def test_says_which_facts_it_wants(trained: dict[str, Trained]) -> None:
    again = opened(written(trained["random_forest"].manifest, trained["random_forest"].windows))
    assert [fact.key for fact in again.manifest.facts] == ["tickets", "late", "fee", "direct_debit", "sector"]
    assert all(isinstance(fact, Fact) for fact in again.manifest.facts)
    assert copy.deepcopy(again.manifest) == again.manifest
