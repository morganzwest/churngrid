"""A version as two files of plain data (17.6, FR-78, FR-79). Nothing in them can run, whoever wrote them."""

import hashlib
import hmac
import json
from collections.abc import Mapping
from dataclasses import dataclass
from importlib.metadata import version
from typing import Any, Literal

import numpy as np
import xgboost as xgb
from churngrid_contract.base import Message
from churngrid_contract.models import Fact
from pydantic import ValidationError

from .encoding import Encoded
from .learning import Calibration, Learned
from .methods import DEEPEST, MOST_TREES, THREADS, Fitted, Linear, Method, Trees, Weights
from .shapes import Known

MANIFEST, MODEL = "manifest.json", "model.json"
LARGEST = {MANIFEST: 8 * 1024**2, MODEL: 128 * 1024**2}
WINDOWS = (30, 60, 90, 180)


class BundleRefusedError(Exception):
    """This is not a version that ChurnGrid wrote, or it was changed since. Never opened, and never mended."""


class Part(Message):
    """One window of a version."""

    columns: list[Encoded]
    calibration: Calibration


class Manifest(Message):
    format: Literal["churngrid-model/1"]
    engine: str
    prepare: int
    libraries: dict[str, str]
    # What it learned from
    dataset: str
    method: Method
    seed: int
    # The question's own window, which gives the main score
    horizon: Literal[30, 60, 90, 180]
    facts: list[Fact]
    known: list[Known]
    # By window
    parts: dict[Literal["30", "60", "90", "180"], Part]


@dataclass(frozen=True)
class Version:
    manifest: Manifest
    windows: Mapping[int, Learned]

    @property
    def main(self) -> Learned:
        return self.windows[self.manifest.horizon]


def libraries() -> dict[str, str]:
    return {name: version(name) for name in ("numpy", "polars", "xgboost-cpu")}


def _text(data: Any) -> bytes:
    return json.dumps(
        data, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode()


def written(manifest: Manifest, windows: Mapping[int, Learned]) -> dict[str, bytes]:
    models = {str(days): learned.fitted.plain() for days, learned in windows.items()}
    return {MANIFEST: _text(manifest.model_dump(by_alias=True, mode="json")), MODEL: _text(models)}


def fingerprint(files: Mapping[str, bytes]) -> str:
    whole = hashlib.sha256()
    for name in sorted(files):
        whole.update(name.encode() + b"\0" + hashlib.sha256(files[name]).digest())
    return whole.hexdigest()


def open_bundle(files: Mapping[str, bytes], expected: str, threads: int = THREADS) -> Version:
    if set(files) != {MANIFEST, MODEL}:
        raise BundleRefusedError("Unexpected files")
    if any(len(files[name]) > most for name, most in LARGEST.items()):
        raise BundleRefusedError("Too large")
    if not hmac.compare_digest(fingerprint(files), expected):
        raise BundleRefusedError("The fingerprint does not match")
    try:
        manifest = Manifest.model_validate_json(files[MANIFEST])
        models = json.loads(files[MODEL])
        _check_manifest(manifest, models)
        windows = {
            int(days): Learned(
                tuple(manifest.facts),
                tuple(part.columns),
                _fitted(manifest.method, models[days], len(part.columns), threads),
                part.calibration,
            )
            for days, part in manifest.parts.items()
        }
    except (
        ValidationError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        IndexError,
        RecursionError,
    ) as error:
        raise BundleRefusedError("Not a version that this engine can read") from error
    except xgb.core.XGBoostError as error:
        raise BundleRefusedError("The trees could not be read") from error
    return Version(manifest, windows)


def _check_manifest(manifest: Manifest, models: Any) -> None:
    facts = manifest.facts
    if len(manifest.known) != len(facts) or not 0 < len(facts) <= 1000:
        raise ValueError("facts")
    if set(models) != set(manifest.parts) or str(manifest.horizon) not in models:
        raise ValueError("windows")
    for part in manifest.parts.values():
        if part.calibration.slope <= 0 or not part.columns:
            raise ValueError("part")
        if any(not 0 <= column.fact < len(facts) for column in part.columns):
            raise ValueError("columns")
    for fact, known in zip(facts, manifest.known, strict=True):
        groups = len(known.values) + 1 if fact.kind == "category" else len(known.cuts) + 1
        if len(known.shares) != groups + 1 or known.cuts != sorted(known.cuts):
            raise ValueError("known")


def _fitted(method: Method, plain: Any, columns: int, threads: int) -> Fitted:
    if method == "logistic_regression":
        weights = Weights.model_validate(plain)
        if len(weights.weights) != columns or any(weight.deviation <= 0 for weight in weights.weights):
            raise ValueError("weights")
        return Linear(weights)
    check_trees(plain, method, columns)
    booster = xgb.Booster({"nthread": threads})
    # Starts with a brace, so XGBoost reads it as JSON: data, and never code
    booster.load_model(bytearray(_text(plain)))
    return Trees(booster)


def check_trees(plain: Any, method: Method, columns: int) -> None:
    """XGBoost trusts what it reads, so every place that a tree points at is checked first."""
    learner = plain["learner"]
    shape, booster = learner["learner_model_param"], learner["gradient_booster"]
    objective = {"boosted_trees": "binary:logistic", "random_forest": "reg:squarederror"}[method]
    if (learner["objective"]["name"], booster["name"]) != (objective, "gbtree"):
        raise ValueError("kind")
    if (int(shape["num_feature"]), int(shape["num_class"]), int(shape["num_target"])) != (columns, 0, 1):
        raise ValueError("shape")
    trees = booster["model"]["trees"]
    if not 0 < len(trees) <= MOST_TREES:
        raise ValueError("too many trees")
    if int(booster["model"]["gbtree_model_param"]["num_trees"]) != len(trees):
        raise ValueError("number of trees")
    if booster["model"]["tree_info"] != [0] * len(trees):
        raise ValueError("tree groups")
    for tree in trees:
        _check_tree(tree, columns)


def _check_tree(tree: Any, columns: int) -> None:
    left, right, parents, used = (
        np.array(tree[name], dtype=np.int64)
        for name in ("left_children", "right_children", "parents", "split_indices")
    )
    many = int(tree["tree_param"]["num_nodes"])
    each = ("base_weights", "default_left", "loss_changes", "split_conditions", "split_type", "sum_hessian")
    if not 0 < many < 2 ** (DEEPEST + 1) or any(len(tree[name]) != many for name in each):
        raise ValueError("nodes")
    if any(len(nodes) != many for nodes in (left, right, parents, used)):
        raise ValueError("nodes")
    if (int(tree["tree_param"]["num_feature"]), int(tree["tree_param"]["size_leaf_vector"])) != (columns, 1):
        raise ValueError("tree shape")
    if tree["categories"] or tree["categories_nodes"] or any(tree["split_type"]):
        raise ValueError("categories")
    here = np.arange(many)
    leaf = left == -1
    if not np.array_equal(leaf, right == -1) or used.min() < 0 or used.max() >= columns:
        raise ValueError("splits")
    # Children come after their parent, so that no path can go round for ever, and nobody has two parents
    inner = here[~leaf]
    children = np.concatenate([left[inner], right[inner]])
    if (children <= np.concatenate([inner, inner])).any() or not np.array_equal(np.sort(children), here[1:]):
        raise ValueError("children")
    if not np.array_equal(parents[children], np.concatenate([inner, inner])):
        raise ValueError("parents")
    depth = np.zeros(many, dtype=np.int64)
    for node in inner:
        depth[left[node]] = depth[right[node]] = depth[node] + 1
    if depth.max() > DEEPEST:
        raise ValueError("too deep")
