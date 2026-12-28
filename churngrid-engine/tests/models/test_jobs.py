"""From a frozen dataset to a version, a run and one score, as the app asks for them."""

import io
import json
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import (
    Bundle,
    DatasetResult,
    JobClaims,
    ScoreAnswer,
    ScoreManyResult,
    TrainResult,
)
from churngrid_service.errors import CannotDoError
from churngrid_service.sealed import decrypt
from conftest import KEY, Storage
from golden import LATE

from churngrid_engine.models import jobs
from churngrid_engine.models.bundles import MANIFEST, MODEL, BundleRefusedError, fingerprint
from churngrid_engine.models.keeping import Kept
from churngrid_engine.prepare.jobs import run

from .made_up import quiet

type Body = dict[str, Any]


def claims(org: str = "A") -> JobClaims:
    ids = {"job": f"job_{'0' * 26}", "org": f"org_{org * 26}", "workspace": f"ws_{'0' * 26}"}
    return JobClaims.model_validate({"for": "engine", "kind": "score", "expires": 1, **ids})


def held(storage: Storage, name: str) -> bytes:
    return b"".join(decrypt([storage.files[f"/{name}"]], KEY))


def bundle(storage: Storage, print_: str, sizes: dict[str, int]) -> Body:
    files = {name: storage.given(name, sizes[name]) for name in ("manifest", "model")}
    return {"fingerprint": print_, **files}


@pytest.fixture
def made(storage: Storage) -> tuple[Body, Body]:
    """What a workspace has once it has trained: its data, and the version's files."""
    data = storage.prepared(LATE)
    dataset = DatasetResult.model_validate_json(
        json.dumps(run({"do": "dataset", "data": data, "into": storage.given("set")}, quiet))
    ).dataset
    asked = {
        "do": "train",
        "dataset": {"file": storage.given("set", dataset.size), "fingerprint": dataset.fingerprint},
        "methods": ["logistic_regression", "boosted_trees"],
        "seed": 5,
        "manifest": storage.given("manifest"),
        "model": storage.given("model"),
    }
    shown = TrainResult.model_validate_json(json.dumps(jobs.train_version(asked, quiet)))
    # In the order they rank, whatever order was asked for
    assert {each.method for each in shown.methods} == {"boosted_trees", "logistic_regression"}
    files = {MANIFEST: held(storage, "manifest"), MODEL: held(storage, "model")}
    assert fingerprint(files) == shown.fingerprint
    assert shown.records == 450
    return data, bundle(storage, shown.fingerprint, shown.sizes.model_dump())


def one_of(data: Body, version: Body, row: Body, move: list[Body] | None = None) -> Body:
    shapes = [{key: table[key] for key in ("table", "name", "columns")} for table in data["tables"]]
    record = {key: value for key, value in row.items() if value is not None}
    return {
        "bundle": version,
        "map": data["map"],
        "recipe": data["recipe"],
        "tables": shapes,
        "as_of": data["today"],
        "one": {"record_id": row[data["map"]["id"]], "record": record, "related": []},
        "move": move or [],
    }


def rows_of(case: Body) -> dict[str, Body]:
    (table,) = case["tables"]
    names = [column["name"] for column in table["columns"]]
    return {row[0]: dict(zip(names, row, strict=True)) for row in table["rows"]}


def test_a_run_and_one_record_agree_to_four_places(storage: Storage, made: tuple[Body, Body]) -> None:
    data, version = made
    said: list[tuple[int, str | None]] = []
    asked = {"do": "score", "bundle": version, "prepared": data, "results": storage.given("results")}
    done = ScoreManyResult.model_validate_json(
        json.dumps(jobs.score_everybody(asked, lambda percent, doing=None: said.append((percent, doing))))
    )
    table = pl.read_parquet(io.BytesIO(held(storage, "results")))
    assert done.scored == table.height == len(LATE["now"]) and done.results.size == len(
        held(storage, "results")
    )
    assert [percent for percent, _ in said] == sorted(percent for percent, _ in said)
    rows = rows_of(LATE)
    for row in table.iter_rows(named=True):
        answer = jobs.score_one(claims(), one_of(data, version, rows[row["record_id"]]))
        score = ScoreAnswer.model_validate_json(json.dumps(answer)).score
        assert round(score.probability, 4) == round(row["probability"], 4)
        points = {reason.fact: reason.points for reason in score.reasons}
        assert points == pytest.approx(
            {f.key: row[f"points_{i}"] for i, f in enumerate(done.facts)}, abs=1e-4
        )


def test_a_record_that_makes_no_sense_gets_an_answer(made: tuple[Body, Body]) -> None:
    data, version = made
    row = rows_of(LATE)[LATE["now"][0][0]]
    number = next(c["name"] for c in LATE["tables"][0]["columns"] if c["type"] == "number")
    answer = jobs.score_one(claims(), one_of(data, version, {**row, number: "many"}))
    assert "score" not in answer
    assert [refused["field"] for refused in answer["refused"]] == [number]


def test_nothing_altered_is_used(storage: Storage, made: tuple[Body, Body]) -> None:
    data, version = made
    row = rows_of(LATE)[LATE["now"][0][0]]
    asked = {"do": "score", "bundle": version, "prepared": data, "results": storage.given("results")}
    model = held(storage, "model")
    # Written with the right key, and still not what was trained
    other = model.replace(b"0", b"1", 1)
    storage.files["/model"] = storage.sealed(other)
    with pytest.raises(CannotDoError, match="not the ones"):
        jobs.score_everybody(asked, quiet)
    with pytest.raises(CannotDoError, match="not the ones"):
        jobs.score_one(claims("B"), one_of(data, version, row))
    # Without the right key
    storage.files["/model"] = storage.sealed(model)[:-1] + b"\0"
    with pytest.raises(CannotDoError, match="not the ones"):
        jobs.score_everybody(asked, quiet)
    assert "/results" not in storage.files


def test_versions_in_memory_belong_to_one_organisation(storage: Storage, made: tuple[Body, Body]) -> None:
    _, version = made
    files = {MANIFEST: held(storage, "manifest"), MODEL: held(storage, "model")}
    asked: list[str] = []

    def get(given: Bundle) -> dict[str, bytes]:
        asked.append(given.fingerprint)
        return files

    given, size = Bundle.model_validate(version), sum(map(len, files.values()))
    kept = Kept(most=2 * size, get=get)
    first = kept.version("A", given)
    assert kept.version("A", given) is first and len(asked) == 1
    # The same fingerprint from somebody else has to be read with their own pass
    assert kept.version("B", given) is not first and len(asked) == 2
    # The one unused for longest goes first
    kept.version("A", given)
    kept.version("C", given)
    kept.version("A", given)
    assert len(asked) == 3
    kept.version("B", given)
    assert len(asked) == 4
    with pytest.raises(BundleRefusedError):
        kept.version("A", given.model_copy(update={"fingerprint": "0" * 64}))
