"""A version as two files of plain data (17.6, FR-78, FR-79). Nothing in them can run, whoever wrote them."""

import hashlib
import hmac
import json
from collections.abc import Mapping
from dataclasses import dataclass
from importlib import metadata
from typing import Any, Literal

import numpy as np
import xgboost as xgb
from churngrid_contract.base import Message
from churngrid_contract.models import Fact
from pydantic import ValidationError

from .encoding import Encoded
from .learning import Calibration, Learned
from .methods import ALL, DEEPEST, MOST_TREES, Fitted, Linear, Method, Trees, Weights
from .shapes import Known

MANIFEST, MODEL = "manifest.json", "model.json"
LARGEST = {MANIFEST: 8 * 1024**2, MODEL: 32 * 1024**2}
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
    return {name: metadata.version(name) for name in ("numpy", "polars", "xgboost-cpu")}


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


def open_bundle(files: Mapping[str, bytes], expected: str, threads: int = ALL) -> Version:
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
            # The shortest first. In the file they are in the order of text, where 180 comes before 30
            for days, part in sorted(manifest.parts.items(), key=lambda each: int(each[0]))
        }
    except (
        ValidationError,
        ValueError,
        OverflowError,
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
    """XGBoost trusts what it reads. Whatever is around the trees has to be exactly what this engine writes,
    and every place that a tree points at is checked."""
    booster = plain["learner"]["gradient_booster"]["model"]
    trees, start = booster["trees"], plain["learner"]["learner_model_param"]["base_score"]
    if not 0 < len(trees) <= MOST_TREES:
        raise ValueError("too many trees")
    # A version outlives the library that made it
    if [type(part) for part in plain["version"]] != [int] * 3:
        raise ValueError("version")
    if plain != _around(plain["version"], trees, start, method, columns):
        raise ValueError("not as written")
    if not 0 < float(start.removeprefix("[").removesuffix("]")) < 1:
        raise ValueError("start")
    for place, tree in enumerate(trees):
        _check_tree(tree, place, columns)


def _around(version: Any, trees: list[Any], start: str, method: Method, columns: int) -> dict[str, Any]:
    many, boosted = len(trees), method == "boosted_trees"
    objective: dict[str, Any] = {"name": "reg:squarederror"}
    if boosted:
        objective = {"name": "binary:logistic", "reg_loss_param": {"scale_pos_weight": "1"}}
    return {
        "version": version,
        "learner": {
            "attributes": {},
            "feature_names": [],
            "feature_types": [],
            "learner_model_param": {
                "base_score": start,
                "boost_from_average": "0",
                "num_class": "0",
                "num_feature": str(columns),
                "num_target": "1",
            },
            "objective": objective,
            "gradient_booster": {
                "name": "gbtree",
                "model": {
                    "cats": {"enc": [], "feature_segments": [], "sorted_idx": []},
                    "gbtree_model_param": {
                        "num_parallel_tree": "1" if boosted else str(many),
                        "num_trees": str(many),
                    },
                    # Which trees belong to each round
                    "iteration_indptr": list(range(many + 1)) if boosted else [0, many],
                    "tree_info": [0] * many,
                    "trees": trees,
                },
            },
        },
    }


# For each node, and nothing else
PLACES = ("left_children", "right_children", "parents", "split_indices", "default_left", "split_type")
AMOUNTS = ("base_weights", "loss_changes", "split_conditions", "sum_hessian")
CATEGORIES = ("categories", "categories_nodes", "categories_segments", "categories_sizes")
NOBODY = 2**31 - 1


def _check_tree(tree: Any, place: int, columns: int) -> None:
    many = len(tree["parents"])
    if not 0 < many < 2 ** (DEEPEST + 1) or set(tree) != {"id", "tree_param", *PLACES, *AMOUNTS, *CATEGORIES}:
        raise ValueError("nodes")
    param = {"num_deleted": "0", "num_feature": str(columns), "num_nodes": str(many), "size_leaf_vector": "1"}
    if (tree["id"], tree["tree_param"]) != (place, param) or any(tree[name] for name in CATEGORIES):
        raise ValueError("tree shape")
    if any(len(tree[name]) != many for name in (*PLACES, *AMOUNTS)):
        raise ValueError("nodes")
    if any(type(value) is not int for name in PLACES for value in tree[name]):
        raise ValueError("places")
    left, right, parents, used, default, kind = (np.array(tree[name], dtype=np.int64) for name in PLACES)
    amounts = np.array([tree[name] for name in AMOUNTS], dtype=np.float64)
    # More than this is more than a leaf can ever say, and reasons are divided by the last of them
    if not (np.abs(amounts) < 1e30).all() or not (amounts[-1] > 0).all():
        raise ValueError("amounts")
    if kind.any() or not np.isin(default, (0, 1)).all():
        raise ValueError("kinds")
    here = np.arange(many)
    leaf = left == -1
    if not np.array_equal(leaf, right == -1) or used.min() < 0 or used.max() >= columns:
        raise ValueError("splits")
    # Children come after their parent, so that no path can go round for ever, and nobody has two parents
    inner = here[~leaf]
    children = np.concatenate([left[inner], right[inner]])
    if (children <= np.concatenate([inner, inner])).any() or not np.array_equal(np.sort(children), here[1:]):
        raise ValueError("children")
    if parents[0] != NOBODY or not np.array_equal(parents[children], np.concatenate([inner, inner])):
        raise ValueError("parents")
    depth = np.zeros(many, dtype=np.int64)
    for node in inner:
        depth[left[node]] = depth[right[node]] = depth[node] + 1
    if depth.max() > DEEPEST:
        raise ValueError("too deep")
