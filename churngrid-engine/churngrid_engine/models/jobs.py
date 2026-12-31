"""What the app can ask about models. Each job runs in a process of its own. `score_one` does not."""

import json
import tempfile
from collections.abc import Iterable, Iterator
from typing import IO, Any

import polars as pl
import polars.selectors as cs
from churngrid_contract.models import (
    Bundle,
    JobClaims,
    OneRecord,
    ScoreAnswer,
    ScoreManyRequest,
    ScoreManyResult,
    ScoreRequest,
    ScoreSentRequest,
    ScoreSentResult,
    SentLine,
    TrainRequest,
    TrainResult,
    Warning,
)
from churngrid_service.errors import AlteredError, CannotDoError
from churngrid_service.files import fetch, send
from churngrid_service.sealed import DamagedFileError
from pydantic import ValidationError

from churngrid_engine.dataset import load
from churngrid_engine.facts import RECORD
from churngrid_engine.prepare import (
    Asked,
    RecordRefusedError,
    days_of,
    details_of,
    everyone,
    facts_of_one,
    facts_of_some,
    gather,
    prepare,
    records_today,
    rows_today,
)

from .bundles import MANIFEST, MODEL, BundleRefusedError, Version, fingerprint, open_bundle, written
from .keeping import Kept, fetched, saved
from .methods import METHODS
from .scoring import one as score_of
from .scoring import results, unusual
from .training import Say, train


def opened(given: Bundle) -> Version:
    """Nothing altered is ever used. The app raises an alert, and the version before still answers (FR-79)."""
    try:
        return open_bundle(fetched(given), given.fingerprint)
    except (BundleRefusedError, DamagedFileError) as error:
        raise AlteredError(ALTERED) from error


ALTERED = (
    "The files of this version are not the ones that were made, so it was not used. "
    "Train a new version and put it live."
)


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


def score(body: dict[str, Any], report: Say) -> dict[str, Any]:
    return (score_sent if body.get("do") == "sent" else score_everybody)(body, report)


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


# Records that were sent, in memory at once. As objects they take many times the room
TOGETHER = 5_000
BYTES_TOGETHER = 32 * 1024 * 1024
LONG = 400
# What they may take altogether
LARGEST = 512 * 1024 * 1024


def _rounds(file: IO[bytes]) -> Iterator[list[bytes]]:
    some, size = [], 0
    for line in file:
        some.append(line)
        size += len(line)
        if len(some) >= TOGETHER or size >= BYTES_TOGETHER:
            yield some
            some, size = [], 0
    if some:
        yield some


def score_sent(body: dict[str, Any], report: Say) -> dict[str, Any]:
    """Records that are in no source (FR-91). What is wrong with one does not keep the others from a score."""
    asked = ScoreSentRequest.model_validate_json(json.dumps(body))
    version = opened(asked.bundle)
    made, start, scored, rows = [], None, 0, 0
    besides = {row.root: [asked.besides.said] for row in asked.besides.rows} if asked.besides else {}
    # Where each ID was first
    seen: dict[str, int] = {}
    with fetch(asked.records, LARGEST) as file:
        for some in _rounds(file):
            right: list[tuple[int, OneRecord]] = []
            wrong: list[tuple[int, str | None, Iterable[Warning]]] = []
            for line in map(SentLine.model_validate_json, some):
                if line.one is None:
                    wrong.append((line.row, line.id, line.problems or ()))
                elif (first := seen.setdefault(line.one.record_id, line.row)) != line.row:
                    said = Warning(field=None, message=f"This ID was sent before, as number {first}.")
                    wrong.append((line.row, line.id, [said]))
                else:
                    right.append((line.row, line.one))
            facts, taken = facts_of_some(
                asked.map,
                asked.recipe,
                asked.tables,
                [one for _, one in right],
                asked.as_of,
                version.manifest.facts,
                asked.companies or (),
                asked.jev or (),
            )
            for place, errors in taken.refused.items():
                row, one = right[place]
                wrong.append(
                    (row, one.record_id, [Warning(field=f[:300], message=m[:500]) for f, m in errors])
                )
            if facts is not None:
                table, start = results(version, facts, details_of(asked.map, taken.tables[asked.map.main]))
                odd = {
                    record: [Warning.model_validate(said) for said in unusual(version, values)]
                    for record, *values in facts.rows.select(
                        RECORD, *(fact.key for fact in version.manifest.facts)
                    ).iter_rows()
                }
                own = [right[place] for place in taken.right]
                found = pl.DataFrame(
                    {
                        RECORD: [one.record_id for _, one in own],
                        "row": [row for row, _ in own],
                        "warnings": [
                            _said([*warnings, *odd[one.record_id], *besides.get(row, ())])
                            for warnings, (row, one) in zip(taken.warnings, own, strict=True)
                        ],
                    }
                )
                # A name or a value can be as long as somebody likes, and thousands of them are read at once
                table = table.with_columns(cs.string().str.head(LONG))
                made.append(table.join(found, on=RECORD, how="left", maintain_order="left"))
                scored += table.height
            made.append(
                pl.DataFrame(
                    [(row, id_, _said(problems)) for row, id_, problems in wrong],
                    schema={"row": pl.Int64, RECORD: pl.String, "problems": pl.String},
                    orient="row",
                )
            )
            rows += len(some)
            report(min(95, 5 + 90 * file.tell() // max(1, asked.records.size or 1)))
    table = pl.concat(made, how="diagonal").sort("row")
    said = {
        "scored": scored,
        "refused": rows - scored,
        "starting_point": start,
        "facts": [fact.model_dump() for fact in version.manifest.facts],
        "windows": list(version.windows),
        "results": send_table(table, asked.results),
    }
    return json.loads(ScoreSentResult.model_validate(said).to_json())


def _said(warnings: Iterable[Warning]) -> str:
    return json.dumps([warning.model_dump() for warning in warnings], ensure_ascii=False)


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
        score = score_of(version, facts, asked.move)
        score["warnings"] = [warning.model_dump() for warning in warnings] + score["warnings"]
        said = {"score": score}
    return json.loads(ScoreAnswer.model_validate(said).to_json())
