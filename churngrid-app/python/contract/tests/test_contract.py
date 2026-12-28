"""The Python side of the contract keeps every value, and refuses what it should."""

import json
from datetime import date
from pathlib import Path

import pytest
from hypothesis import given
from hypothesis import strategies as st
from pydantic import ValidationError

from churngrid_contract.models import JobClaims, Reason, ScoreRequest, ScoreResult

value = st.one_of(st.none(), st.booleans(), st.floats(allow_nan=False, allow_infinity=False), st.text())
row = st.dictionaries(st.text(), value, max_size=6)
FILE = {"url": "https://storage.example/a", "key": "A" * 43 + "=", "size": 1, "headers": {}}
TABLE = "tbl_" + "0" * 26
requests = st.builds(
    lambda as_of, record, related, value: {
        "bundle": {"manifest": FILE, "model": FILE, "fingerprint": "0" * 64},
        "map": {
            "main": TABLE,
            "id": "client_id",
            "name": None,
            "owner": None,
            "start": None,
            "term": None,
            "money": None,
            "outcome": {"kind": "date", "column": "left_on", "at": None},
            "columns": [{"name": "left_on", "use": "role"}],
            "joins": [],
        },
        "recipe": {"steps": []},
        "tables": [{"table": TABLE, "name": "Clients", "columns": [{"name": "left_on", "type": "date"}]}],
        "as_of": as_of.isoformat(),
        "one": {"record_id": "C-1", "record": record, "related": [{"table": TABLE, "rows": related}]},
        "move": [{"fact": "fee", "value": value}],
    },
    st.dates(min_value=date(1900, 1, 1), max_value=date(2100, 1, 1)),
    row,
    st.lists(row, max_size=3),
    value,
)


@given(requests)
def test_every_value_survives(message: dict) -> None:
    again = json.loads(ScoreRequest.model_validate_json(json.dumps(message)).to_json())
    assert again == message
    for name, before in message["one"]["record"].items():
        assert isinstance(again["one"]["record"][name], bool) == isinstance(before, bool)


def test_missing_and_null_stay_different() -> None:
    body = {"record_id": "C-1", "probability": 0.2, "starting_point": 0.1, "reasons": [], "warnings": []}
    assert "chances" not in ScoreResult.model_validate(body).to_json()
    with_window = ScoreResult.model_validate({**body, "chances": {"30": 0.1}})
    assert json.loads(with_window.to_json())["chances"] == {"30": 0.1}


@pytest.mark.parametrize("points", ["1", None, float("nan"), float("inf")])
def test_refuses_bad_numbers(points: object) -> None:
    with pytest.raises(ValidationError):
        Reason.model_validate({"fact": "a", "label": "A", "value": None, "points": points, "raw": 0.0})


def test_refuses_unknown_fields_and_wrong_ids() -> None:
    good = {
        "for": "engine",
        "job": "job_" + "0" * 26,
        "org": "org_" + "0" * 26,
        "workspace": "ws_" + "0" * 26,
        "kind": "score",
        "expires": 1,
    }
    assert JobClaims.model_validate(good).kind == "score"
    for bad in ({**good, "role": "admin"}, {**good, "org": good["workspace"]}, {**good, "kind": "delete"}):
        with pytest.raises(ValidationError):
            JobClaims.model_validate(bad)


def test_schema_file_names_every_class() -> None:
    schema = json.loads(
        (Path(__file__).parents[3] / "packages/contract/generated/contract.schema.json").read_text("utf-8")
    )
    assert {"EngineAbout", "JobClaims", "Problem", "ScoreRequest", "ScoreResult"} <= set(schema["$defs"])
