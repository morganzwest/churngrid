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
requests = st.builds(
    lambda as_of, record, related: {
        "bundle": {"key": "org/a/models/b", "fingerprint": "0" * 64},
        "record_id": "C-1",
        "as_of": as_of.isoformat(),
        "record": record,
        "related": related,
    },
    st.dates(min_value=date(1900, 1, 1), max_value=date(2100, 1, 1)),
    row,
    st.dictionaries(st.text(), st.lists(row, max_size=3), max_size=3),
)


@given(requests)
def test_every_value_survives(message: dict) -> None:
    again = json.loads(ScoreRequest.model_validate_json(json.dumps(message)).to_json())
    assert again == message
    for name, before in message["record"].items():
        assert isinstance(again["record"][name], bool) == isinstance(before, bool)


def test_missing_and_null_stay_different() -> None:
    body = {"record_id": "C-1", "probability": 0.2, "average": 0.1, "reasons": [], "warnings": []}
    assert "chances" not in ScoreResult.model_validate(body).to_json()
    with_window = ScoreResult.model_validate({**body, "chances": {"30": 0.1}})
    assert json.loads(with_window.to_json())["chances"] == {"30": 0.1}


@pytest.mark.parametrize("points", ["1", None, float("nan"), 101])
def test_refuses_bad_numbers(points: object) -> None:
    with pytest.raises(ValidationError):
        Reason.model_validate({"fact": "a", "label": "A", "value": None, "points": points})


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
