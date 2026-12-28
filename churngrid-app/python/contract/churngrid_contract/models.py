# Generated from packages/contract. Do not edit: run `pnpm contract:generate`.

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, Literal, Optional, Union

from churngrid_contract.base import Message
from pydantic import AnyUrl, ConfigDict, Field, RootModel
from typing_extensions import TypeAliasType


class ChurngridContract(RootModel[Any]):
    root: Annotated[Any, Field(title="ChurnGrid contract")]


class FieldSchema0(
    RootModel[
        Optional[
            Union[
                str,
                float,
                bool,
                list[Optional["FieldSchema0"]],
                dict[str, Optional["FieldSchema0"]],
            ]
        ]
    ]
):
    root: Optional[
        Union[
            str,
            float,
            bool,
            list[Optional["FieldSchema0"]],
            dict[str, Optional["FieldSchema0"]],
        ]
    ]


class Chances(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    field_30: Annotated[float | None, Field(alias="30", ge=0.0, le=1.0)] = None
    field_60: Annotated[float | None, Field(alias="60", ge=0.0, le=1.0)] = None
    field_90: Annotated[float | None, Field(alias="90", ge=0.0, le=1.0)] = None
    field_180: Annotated[float | None, Field(alias="180", ge=0.0, le=1.0)] = None


class MisfitExample(RootModel[str]):
    root: Annotated[str, Field(max_length=80)]


class Example(RootModel[str]):
    root: Annotated[str, Field(max_length=80)]


class Low(RootModel[str]):
    root: Annotated[str, Field(max_length=80)]


class High(RootModel[str]):
    root: Annotated[str, Field(max_length=80)]


class ColumnStats(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=80, min_length=1)]
    blank: Annotated[int, Field(ge=0, le=9007199254740991)]
    distinct: Annotated[int, Field(ge=0, le=9007199254740991)]
    more: bool


class Table(RootModel[str]):
    root: Annotated[str, Field(max_length=200)]


class Key(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class Fit(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    filled: Annotated[int, Field(ge=0, le=9007199254740991)]
    misfits: Annotated[int, Field(ge=0, le=9007199254740991)]


class Match(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    missing: Annotated[str, Field(max_length=80, min_length=1)]
    added: Annotated[str, Field(max_length=80, min_length=1)]
    share: Annotated[int, Field(ge=0, le=100)]


class Misfit(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    count: Annotated[int, Field(ge=1, le=9007199254740991)]


class Size(RootModel[int]):
    root: Annotated[int, Field(ge=0, le=9007199254740991)]


class CopiedPart(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    size: Size | None


class Authority(RootModel[str]):
    root: Annotated[str, Field(max_length=20000)]


class DatabasePass(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal["postgres"]
    host: Annotated[str, Field(max_length=253, min_length=1)]
    port: Annotated[int, Field(ge=1, le=65535)]
    database: Annotated[str, Field(max_length=128, min_length=1)]
    user: Annotated[str, Field(max_length=128, min_length=1)]
    password: Annotated[str, Field(max_length=1000, min_length=1)]
    authority: Authority | None
    guard: AnyUrl
    token: Annotated[str, Field(max_length=4000)]


class EngineAbout(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    contract: Annotated[int, Field(ge=1, le=9007199254740991)]
    name: Annotated[str, Field(max_length=60, min_length=1)]
    version: Annotated[str, Field(max_length=60, min_length=1)]
    can: list[Literal["windows", "forecast", "compare_methods", "impact", "drift"]]


class FileChoices(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    separator: Literal[",", ";", "\t", "|"] | None = None
    encoding: Literal["utf-8", "utf-16-le", "utf-16-be", "windows-1252"] | None = None
    heading_row: Annotated[int | None, Field(ge=1, le=1000)] = None


class FilePass(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    url: AnyUrl
    key: Annotated[
        str,
        Field(
            json_schema_extra={"contentEncoding": "base64"},
            max_length=44,
            min_length=44,
            pattern="^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$",
        ),
    ]
    size: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None
    start: Annotated[
        str | None,
        Field(
            json_schema_extra={"contentEncoding": "base64"},
            max_length=56,
            min_length=56,
            pattern="^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$",
        ),
    ] = None
    headers: dict[str, str]


class LeftOutItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=200)]
    why: Annotated[str, Field(max_length=200)]


class JobClaims(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    for_: Annotated[Literal["engine", "reader"], Field(alias="for")]
    job: Annotated[str, Field(pattern="^job_[0-9A-HJKMNP-TV-Z]{26}$")]
    org: Annotated[str, Field(pattern="^org_[0-9A-HJKMNP-TV-Z]{26}$")]
    workspace: Annotated[str, Field(pattern="^ws_[0-9A-HJKMNP-TV-Z]{26}$")]
    kind: Literal["read", "train", "score", "drift"]
    expires: Annotated[int, Field(gt=0, le=9007199254740991)]


class JobEvent(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["alive", "progress", "done", "failed"]
    percent: Annotated[int | None, Field(ge=0, le=100)] = None
    result: FieldSchema0 | None = None
    problem: Annotated[str | None, Field(max_length=500, min_length=1)] = None
    again: bool | None = None


class LookRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["look"]
    file: FilePass
    choices: FileChoices


class Mark(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=128)]
    until: Annotated[str, Field(max_length=80)]


class Org(RootModel[str]):
    root: Annotated[str, Field(pattern="^org_[0-9A-HJKMNP-TV-Z]{26}$")]


class Job(RootModel[str]):
    root: Annotated[str, Field(pattern="^job_[0-9A-HJKMNP-TV-Z]{26}$")]


class PassageClaims(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    for_: Annotated[Literal["guard"], Field(alias="for")]
    org: Org | None
    job: Job | None
    use: Literal["web", "database", "storage", "mail"]
    host: Annotated[str, Field(max_length=253, min_length=1)]
    port: Annotated[int, Field(ge=1, le=65535)]
    expires: Annotated[int, Field(gt=0, le=9007199254740991)]


class Error(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    field: str
    message: Annotated[str, Field(min_length=1)]


class Problem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: AnyUrl
    title: Annotated[str, Field(min_length=1)]
    status: Annotated[int, Field(ge=400, le=599)]
    detail: Annotated[str, Field(min_length=1)]
    errors: list[Error] | None = None


class Reason(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Annotated[str, Field(max_length=200, min_length=1)]
    label: Annotated[str, Field(max_length=200, min_length=1)]
    value: float | str | bool | None
    points: Annotated[float, Field(ge=-100.0, le=100.0)]


class Refusal(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    title: Annotated[str, Field(max_length=120, min_length=1)]
    text: Annotated[str, Field(max_length=400, min_length=1)]


class Bundle(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    key: Annotated[str, Field(max_length=500, min_length=1)]
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


RelatedAdditionalProperty = TypeAliasType(
    "RelatedAdditionalProperty",
    Annotated[list[dict[str, float | str | bool | None]], Field(max_length=10000)],
)


class ScoreRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    bundle: Bundle
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    as_of: date
    record: dict[str, float | str | bool | None]
    related: dict[str, RelatedAdditionalProperty]


class MissingItem(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class Since(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    mark: Mark
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=1)]


class LastItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class Name(RootModel[str]):
    root: Annotated[str, Field(max_length=200, min_length=1)]


class HeadingRow(RootModel[int]):
    root: Annotated[int, Field(ge=1, le=9007199254740991)]


class SkippedRow(RootModel[int]):
    root: Annotated[int, Field(ge=1, le=9007199254740991)]


class FirstRow1(RootModel[str]):
    root: Annotated[str, Field(max_length=200)]


class FirstRow(RootModel[list[FirstRow1 | None]]):
    root: Annotated[list[FirstRow1 | None], Field(max_length=200)]


class Warning(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    field: str | None
    message: Annotated[str, Field(max_length=500, min_length=1)]


class Writing(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    day_first: bool | None = None
    comma_decimal: bool | None = None
    serial: bool | None = None


class ColumnPlan(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=80, min_length=1)]
    called: Annotated[str | None, Field(max_length=80, min_length=1)] = None
    type: Literal["number", "date", "yes_no", "category", "id", "text", "long_text", "empty"]
    writing: Writing
    keep: bool


class ColumnProfile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=80, min_length=1)]
    type: Literal["number", "date", "yes_no", "category", "id", "text", "long_text", "empty"]
    writing: Writing
    assumed: bool
    blank: Annotated[int, Field(ge=0, le=9007199254740991)]
    distinct: Annotated[int, Field(ge=0, le=9007199254740991)]
    more: bool
    unique: bool
    misfits: Annotated[int, Field(ge=0, le=9007199254740991)]
    misfit_examples: Annotated[list[MisfitExample], Field(max_length=3)]
    examples: Annotated[list[Example], Field(max_length=3)]
    low: Low | None
    high: High | None
    flag: Literal["email", "phone", "person", "address", "birth", "card", "national_insurance"] | None


class CompareRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["compare"]
    file: FilePass
    choices: FileChoices
    table: Table | None
    plan: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Key | None
    last: Annotated[list[FilePass], Field(max_length=16)]


class Comparison(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    compared: Annotated[int, Field(ge=0, le=9007199254740991)]
    fits: Annotated[list[Fit], Field(max_length=200)]
    columns: Annotated[list[ColumnProfile], Field(max_length=200)]
    matches: Annotated[list[Match], Field(max_length=200)]


class ConnectRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["connect"]
    database: DatabasePass


class Copied(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    columns: Annotated[list[ColumnStats], Field(max_length=200)]
    no_key: Annotated[int, Field(ge=0, le=9007199254740991)]
    skipped: Annotated[int, Field(ge=0, le=9007199254740991)]
    shortened: Annotated[int, Field(ge=0, le=9007199254740991)]
    misfits: Annotated[list[Misfit], Field(max_length=200)]
    parts: Annotated[list[CopiedPart], Field(max_length=256, min_length=1)]


class ScoreResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    probability: Annotated[float, Field(ge=0.0, le=1.0)]
    average: Annotated[float, Field(ge=0.0, le=1.0)]
    chances: Chances | None = None
    reasons: Annotated[list[Reason], Field(max_length=2000)]
    warnings: Annotated[list[Warning], Field(max_length=200)]


class Shape(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    missing: Annotated[list[MissingItem], Field(max_length=200)]
    added: Annotated[list[ColumnProfile], Field(max_length=200)]


class TableCompareRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["compare-table"]
    database: DatabasePass
    table: Annotated[str, Field(max_length=200, min_length=1)]
    plan: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Key | None
    last: Annotated[list[FilePass], Field(max_length=16)]


class TableCompareResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    found: Comparison | None = None
    refused: Refusal | None = None
    failed: (
        Literal[
            "name-not-found",
            "address-refused",
            "no-answer",
            "not-encrypted",
            "certificate-refused",
            "sign-in-refused",
            "no-such-database",
            "too-many-connections",
            "nothing-readable",
            "broken-off",
        ]
        | None
    ) = None


class TableCopyResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    copied: Copied | None = None
    shape: Shape | None = None
    refused: Refusal | None = None
    failed: (
        Literal[
            "name-not-found",
            "address-refused",
            "no-answer",
            "not-encrypted",
            "certificate-refused",
            "sign-in-refused",
            "no-such-database",
            "too-many-connections",
            "nothing-readable",
            "broken-off",
        ]
        | None
    ) = None
    mark: Mark | None = None
    whole: bool | None = None
    asked: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None


class TablePlan(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    columns: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Key | None
    last: Annotated[list[LastItem], Field(max_length=256)]
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=256)]


class TableProfile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Name | None
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    about: bool | None = None
    looked_at: Annotated[int, Field(ge=0, le=9007199254740991)]
    heading_row: HeadingRow | None
    skipped: Annotated[int, Field(ge=0, le=9007199254740991)]
    skipped_rows: Annotated[list[SkippedRow], Field(max_length=20)]
    shortened: Annotated[int, Field(ge=0, le=9007199254740991)]
    columns: Annotated[list[ColumnProfile], Field(max_length=200, min_length=1)]
    first_rows: Annotated[list[FirstRow], Field(max_length=10)]


class CompareResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    found: Comparison | None = None
    refused: Refusal | None = None


class CopyRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["copy"]
    file: FilePass
    choices: FileChoices
    table: Table | None
    plan: TablePlan


class CopyResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    copied: Copied | None = None
    shape: Shape | None = None
    refused: Refusal | None = None


class FileProfile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal["csv", "json", "xlsx", "parquet", "postgres"]
    separator: Literal[",", ";", "\t", "|"] | None
    encoding: Literal["utf-8", "utf-16-le", "utf-16-be", "windows-1252"] | None
    unread: Annotated[int, Field(ge=0, le=9007199254740991)]
    tables: Annotated[list[TableProfile], Field(max_length=200, min_length=1)]
    left_out: Annotated[list[LeftOutItem], Field(max_length=200)]
    can_write: bool | None = None


class LookResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    found: FileProfile | None = None
    refused: Refusal | None = None


class TableCopyRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["copy-table"]
    database: DatabasePass
    table: Annotated[str, Field(max_length=200, min_length=1)]
    plan: TablePlan
    since: Since | None


class ConnectResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    found: FileProfile | None = None
    failed: (
        Literal[
            "name-not-found",
            "address-refused",
            "no-answer",
            "not-encrypted",
            "certificate-refused",
            "sign-in-refused",
            "no-such-database",
            "too-many-connections",
            "nothing-readable",
            "broken-off",
        ]
        | None
    ) = None


FieldSchema0.model_rebuild()
