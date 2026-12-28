"""What the app can ask about models. Each job runs in a process of its own. `score_one` does not."""

import json
import tempfile
from typing import Any

import polars as pl
from churngrid_contract.models import (
    Bundle,
    JobClaims,
    ScoreAnswer,
    ScoreManyRequest,
    ScoreManyResult,
    ScoreRequest,
    TrainRequest,
    TrainResult,
)
from churngrid_service.errors import CannotDoError
from churngrid_service.files import send
from churngrid_service.sealed import DamagedFileError

from churngrid_engine.dataset import load
from churngrid_engine.prepare import RecordRefusedError, facts_of_one, facts_today, records_today

from .bundles import BundleRefusedError, Version, fingerprint, open_bundle, written
from .keeping import Kept, fetched, saved
from .methods import METHODS
from .scoring import one, results
from .training import Say, train


def opened(given: Bundle) -> Version:
    """Nothing altered is ever used. The app raises an alert, and the version before still answers (FR-79)."""
    try:
        return open_bundle(fetched(given), given.fingerprint)
    except (BundleRefusedError, DamagedFileError) as error:
        raise CannotDoError(ALTERED) from error


ALTERED = "The files of this version are not the ones that were made, so it was not used."


def train_version(body: dict[str, Any], report: Say) -> dict[str, Any]:
    asked = TrainRequest.model_validate_json(json.dumps(body))
    history = load(asked.dataset.file, asked.dataset.fingerprint)
    methods = [method for method in METHODS if method in asked.methods]
    made = train(history, methods, asked.seed, asked.dataset.fingerprint, report)
    files = written(made.manifest, made.windows)
    print_ = fingerprint(files)
    # A version that could not be opened again is no use to anybody
    open_bundle(files, print_)
    said = made.shown | {"fingerprint": print_, "sizes": saved(files, asked.manifest, asked.model)}
    return json.loads(TrainResult.model_validate(said).to_json())


def score_everybody(body: dict[str, Any], report: Say) -> dict[str, Any]:
    asked = ScoreManyRequest.model_validate_json(json.dumps(body))
    version = opened(asked.bundle)
    facts = facts_today(asked.prepared, lambda percent, doing=None: report(percent * 6 // 10, doing))
    report(60, "Working out the scores and their reasons")
    table, average = results(version, facts, records_today(asked.prepared))
    report(90, "Saving the scores")
    said = {
        "scored": table.height,
        "as_of": asked.prepared.today,
        "average": average,
        "facts": [fact.model_dump() for fact in version.manifest.facts],
        "windows": list(version.windows),
        "results": send_table(table, asked.results),
    }
    return json.loads(ScoreManyResult.model_validate(said).to_json())


def send_table(table: pl.DataFrame, given) -> dict[str, str | int]:
    with tempfile.TemporaryFile() as out:
        table.write_parquet(out, compression="zstd", row_group_size=10_000)
        out.seek(0)
        return send(given, iter(lambda: out.read(1024 * 1024), b""))


_kept = Kept()


def score_one(claims: JobClaims, body: dict[str, Any]) -> dict[str, Any]:
    """One record, at once. Everything it needs comes with the question, apart from the version."""
    asked = ScoreRequest.model_validate_json(json.dumps(body))
    try:
        version = _kept.version(claims.org, asked.bundle)
    except (BundleRefusedError, DamagedFileError) as error:
        raise CannotDoError(ALTERED) from error
    try:
        facts, warnings = facts_of_one(asked.map, asked.recipe, asked.tables, asked.one, asked.as_of)
    except RecordRefusedError as error:
        said = {"refused": [{"field": field, "message": message} for field, message in error.errors]}
    else:
        score = one(version, facts, asked.move)
        score["warnings"] = [warning.model_dump() for warning in warnings] + score["warnings"]
        said = {"score": score}
    return json.loads(ScoreAnswer.model_validate(said).to_json())
