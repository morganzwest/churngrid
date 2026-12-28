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
from churngrid_service.errors import AlteredError, CannotDoError
from churngrid_service.files import send
from churngrid_service.sealed import DamagedFileError
from pydantic import ValidationError

from churngrid_engine.dataset import load
from churngrid_engine.prepare import (
    Asked,
    RecordRefusedError,
    days_of,
    everyone,
    facts_of_one,
    gather,
    prepare,
    records_today,
    rows_today,
)

from .bundles import MANIFEST, MODEL, BundleRefusedError, Version, fingerprint, open_bundle, written
from .keeping import Kept, fetched, saved
from .methods import METHODS
from .scoring import one, results
from .training import Say, train


def opened(given: Bundle) -> Version:
    """Nothing altered is ever used. The app raises an alert, and the version before still answers (FR-79)."""
    try:
        return open_bundle(fetched(given), given.fingerprint)
    except (BundleRefusedError, DamagedFileError) as error:
        raise AlteredError(ALTERED) from error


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
    sizes = {"manifest": len(files[MANIFEST]), "model": len(files[MODEL])}
    said = TrainResult.model_validate(made.shown | {"fingerprint": print_, "sizes": sizes}).to_json()
    saved(files, asked.manifest, asked.model)
    return json.loads(said)


def score_everybody(body: dict[str, Any], report: Say) -> dict[str, Any]:
    asked = ScoreManyRequest.model_validate_json(json.dumps(body))
    version = opened(asked.bundle)
    ready = gather(Asked.of(asked.prepared))
    report(40)
    facts, days = prepare(ready, everyone(ready), now=True), days_of(ready)
    del ready
    report(60, "Working out the scores and their reasons")
    table, start = results(version, facts, records_today(asked.prepared))
    report(75, "Saving the scores")
    saved_as = send_table(table, asked.results)
    report(80)
    into, kept = {given.table: given.file for given in asked.rows}, []
    for own in rows_today(Asked.of(asked.prepared)) if into else ():
        first, until = days.get(own.table, (None, None))
        kept.append(
            {
                "table": own.table,
                "columns": list(own.columns),
                "first": first,
                "until": until,
                "rows": own.rows.height,
                "size": send_table(own.rows, into[own.table])["size"],
            }
        )
        report(min(99, 80 + 20 * len(kept) // len(into)))
    said = {
        "scored": table.height,
        "as_of": asked.prepared.today,
        "starting_point": start,
        "facts": [fact.model_dump() for fact in version.manifest.facts],
        "windows": list(version.windows),
        "results": saved_as,
        "rows": kept,
    }
    return json.loads(ScoreManyResult.model_validate(said).to_json())


def send_table(table: pl.DataFrame, given) -> dict[str, str | int]:
    with tempfile.TemporaryFile() as out:
        # One record is read by reading its group, so a wide table gets smaller ones
        group = min(10_000, max(2_000, 250_000 // table.width))
        table.write_parquet(out, compression="zstd", row_group_size=group)
        out.seek(0)
        return send(given, iter(lambda: out.read(1024 * 1024), b""))


_kept = Kept()
# In one question, over all tables. Many more would keep everybody else waiting (T-20)
MOST_ROWS = 10_000


def score_one(claims: JobClaims, body: dict[str, Any]) -> dict[str, Any]:
    """One record, at once. Everything it needs comes with the question, apart from the version."""
    try:
        asked = ScoreRequest.model_validate_json(json.dumps(body))
    except ValidationError as error:
        raise CannotDoError("The question does not have the right parts.") from error
    if sum(len(related.rows) for related in asked.one.related) > MOST_ROWS:
        raise CannotDoError(f"One record can bring at most {MOST_ROWS:,} rows of other tables.")
    try:
        version = _kept.version(claims.org, asked.bundle)
    except (BundleRefusedError, DamagedFileError) as error:
        raise AlteredError(ALTERED) from error
    try:
        facts, warnings = facts_of_one(
            asked.map, asked.recipe, asked.tables, asked.one, asked.as_of, version.manifest.facts
        )
    except RecordRefusedError as error:
        # A name that nobody knows can be as long as somebody likes, and there can be many
        said = {"refused": [{"field": f[:300], "message": m[:500]} for f, m in error.errors[:1000]]}
    else:
        score = one(version, facts, asked.move)
        score["warnings"] = [warning.model_dump() for warning in warnings] + score["warnings"]
        said = {"score": score}
    return json.loads(ScoreAnswer.model_validate(said).to_json())
