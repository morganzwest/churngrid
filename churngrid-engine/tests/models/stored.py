"""A version as a workspace has it once it has trained: files in storage."""

import json
from typing import Any

from churngrid_contract.models import DatasetResult, TrainResult
from churngrid_service.sealed import decrypt
from conftest import KEY, Storage

from churngrid_engine.models.bundles import MANIFEST, MODEL, fingerprint
from churngrid_engine.models.jobs import train_version
from churngrid_engine.prepare.jobs import run

from .made_up import quiet

type Body = dict[str, Any]


def held(storage: Storage, name: str) -> bytes:
    return b"".join(decrypt([storage.files[f"/{name}"]], KEY))


def bundle(storage: Storage, print_: str, sizes: dict[str, int]) -> Body:
    files = {name: storage.given(name, sizes[name]) for name in ("manifest", "model")}
    return {"fingerprint": print_, **files}


def version_of(storage: Storage, data: Body) -> Body:
    dataset = DatasetResult.model_validate_json(
        json.dumps(run({"do": "dataset", "data": data, "into": storage.given("set"), "contacts": []}, quiet))
    ).dataset
    asked = {
        "do": "train",
        "dataset": {"file": storage.given("set", dataset.size), "fingerprint": dataset.fingerprint},
        "methods": ["logistic_regression", "boosted_trees"],
        "seed": 5,
        "manifest": storage.given("manifest"),
        "model": storage.given("model"),
    }
    shown = TrainResult.model_validate_json(json.dumps(train_version(asked, quiet)))
    # In the order they rank, whatever order was asked for
    assert {each.method for each in shown.methods} == {"boosted_trees", "logistic_regression"}
    files = {MANIFEST: held(storage, "manifest"), MODEL: held(storage, "model")}
    assert fingerprint(files) == shown.fingerprint
    return bundle(storage, shown.fingerprint, shown.sizes.model_dump())
