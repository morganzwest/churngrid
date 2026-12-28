"""From a frozen dataset to a version, a run and one score, as the app asks for them."""

import io
import json
import time
from concurrent.futures import ThreadPoolExecutor

import polars as pl
import pytest
from churngrid_contract.models import (
    Bundle,
    JobClaims,
    ScoreAnswer,
    ScoreManyResult,
)
from churngrid_service.errors import CannotDoError
from conftest import Storage
from firm import of_run
from golden import LATE

from churngrid_engine.models import jobs
from churngrid_engine.models.bundles import MANIFEST, MODEL, BundleRefusedError
from churngrid_engine.models.keeping import Kept
from churngrid_engine.prepare import Own

from .made_up import quiet
from .stored import Body, held, version_of


def claims(org: str = "A") -> JobClaims:
    ids = {"job": f"job_{'0' * 26}", "org": f"org_{org * 26}", "workspace": f"ws_{'0' * 26}"}
    return JobClaims.model_validate({"for": "engine", "kind": "score", "expires": 1, **ids})


@pytest.fixture
def made(storage: Storage) -> tuple[Body, Body]:
    data = storage.prepared(LATE)
    return data, version_of(storage, data)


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


def one_of_run(storage: Storage, done: ScoreManyResult, data: Body, version: Body, record: str) -> Body:
    said = json.loads(done.to_json())["rows"]
    kept = [
        Own(own["table"], own["columns"], pl.read_parquet(io.BytesIO(held(storage, own["table"]))))
        for own in said
    ]
    days = {own["table"]: (own["first"], own["until"]) for own in said if own["first"]}
    one = json.loads(of_run(kept, record, days).to_json())
    return {**one_of(data, version, {data["map"]["id"]: record}), "one": one}


def rows_of(case: Body) -> dict[str, Body]:
    (table,) = case["tables"]
    names = [column["name"] for column in table["columns"]]
    return {row[0]: dict(zip(names, row, strict=True)) for row in table["rows"]}


def test_a_run_and_one_record_agree_to_four_places(storage: Storage, made: tuple[Body, Body]) -> None:
    data, version = made
    said: list[tuple[int, str | None]] = []
    asked = {"do": "score", "bundle": version, "prepared": data, "results": storage.given("results")}
    asked["rows"] = [{"table": t["table"], "file": storage.given(t["table"])} for t in data["tables"]]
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
        # And again with nothing but what the run wrote down about it
        again = jobs.score_one(claims(), one_of_run(storage, done, data, version, row["record_id"]))
        assert "refused" not in again
        assert again["score"]["probability"] == score.probability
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
    many = {**row, **{"x" * 400 + str(i): 1 for i in range(1200)}}
    answer = jobs.score_one(claims(), one_of(data, version, many))
    assert ScoreAnswer.model_validate_json(json.dumps(answer)).refused
    with pytest.raises(CannotDoError, match="right parts"):
        jobs.score_one(claims(), {"bundle": version})


def test_one_question_cannot_bring_endless_rows(made: tuple[Body, Body]) -> None:
    asked = one_of(*made, rows_of(LATE)[LATE["now"][0][0]])
    table = asked["map"]["main"]
    asked["one"]["related"] = [{"table": table, "rows": [{}] * 5_001}] * 2
    with pytest.raises(CannotDoError, match="10,000 rows"):
        jobs.score_one(claims(), asked)


def test_nothing_altered_is_used(storage: Storage, made: tuple[Body, Body]) -> None:
    data, version = made
    row = rows_of(LATE)[LATE["now"][0][0]]
    asked = {
        "do": "score",
        "bundle": version,
        "prepared": data,
        "results": storage.given("results"),
        "rows": [],
    }
    model = held(storage, "model")
    # Written with the right key, and still not what was trained
    other = model.replace(b"0", b"1", 1)
    storage.files["/model"] = storage.sealed(other)
    with pytest.raises(CannotDoError, match="not the ones"):
        jobs.score_everybody(asked, quiet)
    with pytest.raises(CannotDoError, match="not the ones") as caught:
        jobs.score_one(claims("B"), one_of(data, version, row))
    # The app is told apart from any other refusal, and raises an alert (FR-79)
    assert caught.value.altered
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


def test_a_version_opened_twice_is_counted_once(storage: Storage, made: tuple[Body, Body]) -> None:
    """While the first try fails, a second waits and a third comes in."""
    files = {MANIFEST: held(storage, "manifest"), MODEL: held(storage, "model")}
    given, tries = Bundle.model_validate(made[1]), []

    def get(_: Bundle) -> dict[str, bytes]:
        tries.append(1)
        if len(tries) == 1:
            time.sleep(0.3)
            raise OSError
        time.sleep(0.5)
        return files

    kept = Kept(most=2 * sum(map(len, files.values())), get=get)
    with ThreadPoolExecutor(2) as many:
        first = many.submit(kept.version, "A", given)
        time.sleep(0.1)
        second = many.submit(kept.version, "A", given)
        with pytest.raises(OSError):
            first.result()
        kept.version("A", given)
        second.result()
    assert len(tries) == 3
    kept.version("B", given)
    kept.version("A", given)
    # Both still fit
    assert len(tries) == 4


def test_one_opens_a_version_while_the_others_wait(storage: Storage, made: tuple[Body, Body]) -> None:
    files = {MANIFEST: held(storage, "manifest"), MODEL: held(storage, "model")}
    asked: list[int] = []

    def get(_: Bundle) -> dict[str, bytes]:
        asked.append(1)
        time.sleep(0.2)
        return files

    kept, given = Kept(get=get), Bundle.model_validate(made[1])
    with ThreadPoolExecutor(8) as many:
        found = list(many.map(lambda _: kept.version("A", given), range(8)))
    assert len(asked) == 1 and all(version is found[0] for version in found)


def test_records_that_are_sent_together_get_what_each_gets_alone(
    storage: Storage, made: tuple[Body, Body], monkeypatch: pytest.MonkeyPatch
) -> None:
    data, version = made
    # In several rounds
    monkeypatch.setattr(jobs, "TOGETHER", 4)
    asked = one_of(data, version, next(iter(rows_of(LATE).values())))
    number = next(c["name"] for c in data["tables"][0]["columns"] if c["type"] == "number")
    ones = [one_of(data, version, row)["one"] for row in rows_of(LATE).values()][:9]
    ones[2] = {**ones[2], "record": {**ones[2]["record"], number: "many"}}
    ones[4] = {**ones[4], "record": {**ones[4]["record"], number: 1e6}}
    ones[7] = ones[0]
    lines = [{"row": n + 1, "id": one["record_id"], "one": one} for n, one in enumerate(ones)]
    lines.append({"row": 10, "id": None, "problems": [{"field": None, "message": "Not a record."}]})
    contents = b"".join(json.dumps(line).encode() + b"\n" for line in lines)
    storage.files["/sent"] = storage.sealed(contents)
    body = {key: asked[key] for key in ("bundle", "map", "recipe", "tables", "as_of")}
    body |= {"do": "sent", "records": storage.given("sent", len(contents)), "results": storage.given("got")}
    besides = {"field": None, "message": "Nobody has answered about this one."}
    body["besides"] = {"said": besides, "rows": [3, 6]}
    said: list[int] = []
    done = jobs.score(body, lambda percent, doing=None: said.append(percent))
    assert (done["scored"], done["refused"]) == (7, 3)
    assert said == sorted(said)
    table = pl.read_parquet(io.BytesIO(held(storage, "got")))
    assert table["row"].to_list() == list(range(1, 11))
    problems = {row: json.loads(p) for row, p in table.select("row", "problems").iter_rows() if p}
    assert problems == {
        3: [{"field": number, "message": "Enter a number."}],
        8: [{"field": None, "message": "This ID was sent before, as number 1."}],
        10: [{"field": None, "message": "Not a record."}],
    }
    for row in table.filter(pl.col("probability").is_not_null()).iter_rows(named=True):
        own = jobs.score_one(claims(), {**asked, "one": ones[row["row"] - 1]})["score"]
        assert row["probability"] == pytest.approx(own["probability"], abs=1e-9)
        more = [besides] if row["row"] == 6 else []
        assert json.loads(row["warnings"]) == own["warnings"] + more
        points = {reason["fact"]: reason["points"] for reason in own["reasons"]}
        assert points == pytest.approx(
            {f["key"]: row[f"points_{i}"] for i, f in enumerate(done["facts"])}, abs=1e-6
        )


def test_large_records_come_in_smaller_rounds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(jobs, "TOGETHER", 3)
    monkeypatch.setattr(jobs, "BYTES_TOGETHER", 10)
    lines = [b"1\n", b"2\n", b"3\n", b"4 is long\n", b"5\n"]
    assert list(jobs._rounds(io.BytesIO(b"".join(lines)))) == [lines[:3], lines[3:4], lines[4:]]


def test_nobody_right_among_those_sent(storage: Storage, made: tuple[Body, Body]) -> None:
    data, version = made
    asked = one_of(data, version, next(iter(rows_of(LATE).values())))
    contents = b'{"row": 1, "id": "", "problems": [{"field": "ID", "message": "Enter an ID."}]}\n'
    storage.files["/sent"] = storage.sealed(contents)
    body = {key: asked[key] for key in ("bundle", "map", "recipe", "tables", "as_of")}
    body |= {"do": "sent", "records": storage.given("sent", len(contents)), "results": storage.given("got")}
    done = jobs.score(body, quiet)
    assert (done["scored"], done["refused"], done["starting_point"]) == (0, 1, None)
    assert pl.read_parquet(io.BytesIO(held(storage, "got")))["row"].to_list() == [1]
