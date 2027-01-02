# Generated from packages/contract. Do not edit: run `pnpm contract:generate`.

from datetime import date as date_aliased
from typing import Annotated, Any, Literal, Optional, Union

from churngrid_contract.base import Message
from pydantic import AnyUrl, ConfigDict, Field, RootModel, StringConstraints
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


class AlikeId(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=4000, min_length=1)]
    name: str | None
    first: Annotated[int, Field(ge=0, le=9007199254740991)]
    last: Annotated[int, Field(ge=0, le=9007199254740991)]


class AlikeResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    found: Annotated[list[AlikeId], Field(max_length=20000)]


class ExactItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class TidyItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class NearItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class AllowedItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class BlockedColumn(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    exact: Annotated[list[ExactItem], Field(max_length=100000)]
    tidy: Annotated[list[TidyItem], Field(max_length=100000)]
    near: Annotated[list[NearItem], Field(max_length=100000)]
    allowed: Annotated[list[AllowedItem], Field(max_length=100000)]


class Chances(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    field_30: Annotated[float | None, Field(alias="30", ge=0.0, le=1.0)] = None
    field_60: Annotated[float | None, Field(alias="60", ge=0.0, le=1.0)] = None
    field_90: Annotated[float | None, Field(alias="90", ge=0.0, le=1.0)] = None
    field_180: Annotated[float | None, Field(alias="180", ge=0.0, le=1.0)] = None


class Change(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    was: Annotated[str, Field(max_length=200)]
    becomes: Annotated[str, Field(max_length=200)]
    rows: Annotated[int, Field(ge=1, le=9007199254740991)]


class Check1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["records", "outcomes"]
    level: Literal["ok", "warn", "stop"]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    needed: Annotated[int, Field(ge=0, le=9007199254740991)]


class Check2(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["dated"]
    level: Literal["ok", "warn"]


class Check3(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["balance"]
    level: Literal["ok", "warn"]
    share: Annotated[float, Field(ge=0.0, le=1.0)]


class Check4(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["others"]
    level: Literal["stop"]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    needed: Annotated[int, Field(ge=0, le=9007199254740991)]


class Check5(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["no_day", "gone", "no_start"]
    level: Literal["warn"]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]


class Check6(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["nobody"]
    level: Literal["warn"]


class Check8(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["no_leak"]
    level: Literal["ok"]


class MisfitExample(RootModel[str]):
    root: Annotated[str, Field(max_length=80)]


class Example(RootModel[str]):
    root: Annotated[str, Field(max_length=80)]


class ColumnStats(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=80, min_length=1)]
    blank: Annotated[int, Field(ge=0, le=9007199254740991)]
    distinct: Annotated[int, Field(ge=0, le=9007199254740991)]
    more: bool
    last: date_aliased | None = None


class ColumnType(
    RootModel[Literal["number", "date", "yes_no", "category", "id", "text", "long_text", "empty"]]
):
    root: Literal["number", "date", "yes_no", "category", "id", "text", "long_text", "empty"]


class LateItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    from_: Annotated[date_aliased, Field(alias="from")]
    until: date_aliased | None


class CompanyAnswer(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    number: Annotated[str, Field(max_length=40, min_length=1)]
    created: date_aliased | None
    closed: date_aliased | None
    from_: Annotated[date_aliased | None, Field(alias="from")]
    until: date_aliased | None
    late: Annotated[list[LateItem], Field(max_length=50)]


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


class CopiedPart(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    size: Annotated[int | None, Field(ge=0, le=9007199254740991)]


class Bucket(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    region: Annotated[str, Field(max_length=40, min_length=1)]
    folder: Annotated[str, Field(max_length=500)]
    session: Annotated[str | None, Field(max_length=4000)]


class DatabasePass(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal["postgres", "mysql", "sqlserver", "s3", "hubspot"]
    host: Annotated[str, Field(max_length=253, min_length=1)]
    port: Annotated[int, Field(ge=1, le=65535)]
    database: Annotated[str, Field(max_length=128, min_length=1)]
    user: Annotated[str, Field(max_length=128, min_length=1)]
    password: Annotated[str, Field(max_length=4000, min_length=1)]
    bucket: Bucket | None = None
    authority: Annotated[str | None, Field(max_length=20000)]
    guard: AnyUrl
    token: Annotated[str, Field(max_length=4000)]


class Column(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=80, min_length=1)]
    use: Literal["use", "show", "after", "overwritten", "role"]


class Id(RootModel[str]):
    root: Annotated[str, Field(max_length=4000, min_length=1)]


class DatasetEraseResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    erased: Annotated[int, Field(ge=0, le=9007199254740991)]
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    size: Annotated[int, Field(ge=0, le=9007199254740991)]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    outcomes: Annotated[int, Field(ge=0, le=9007199254740991)]


class Contact(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    at: date_aliased


class Effect(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    contacts: Annotated[int, Field(ge=0, le=9007199254740991)]
    left: Annotated[int, Field(ge=0, le=9007199254740991)]
    contacted: Annotated[float | None, Field(ge=0.0, le=1.0)]
    similar: Annotated[float | None, Field(ge=0.0, le=1.0)]
    before: Annotated[float | None, Field(ge=0.0, le=1.0)]
    similar_before: Annotated[float | None, Field(ge=0.0, le=1.0)]
    difference: float | None
    low: float | None
    high: float | None
    answer: Literal["more_staying", "more_leaving", "no_clear_difference", "too_early"]


class EffectOfKind(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: str
    contacts: Annotated[int, Field(ge=0, le=9007199254740991)]
    left: Annotated[int, Field(ge=0, le=9007199254740991)]
    contacted: Annotated[float | None, Field(ge=0.0, le=1.0)]
    similar: Annotated[float | None, Field(ge=0.0, le=1.0)]
    before: Annotated[float | None, Field(ge=0.0, le=1.0)]
    similar_before: Annotated[float | None, Field(ge=0.0, le=1.0)]
    difference: float | None
    low: float | None
    high: float | None
    answer: Literal["more_staying", "more_leaving", "no_clear_difference", "too_early"]


class EngineAbout(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    contract: Annotated[int, Field(ge=1, le=9007199254740991)]
    name: Annotated[str, Field(max_length=60, min_length=1)]
    version: Annotated[str, Field(max_length=60, min_length=1)]
    can: list[Literal["windows", "forecast", "compare_methods", "impact", "drift"]]


class TellItem(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class Note(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class Note1(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{16}$")]


class Fact(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    key: Annotated[str, Field(max_length=200, min_length=1)]
    label: Annotated[str, Field(max_length=200, min_length=1)]
    kind: Literal["number", "yes_no", "category"]
    unit: Literal["none", "count", "days", "months", "years", "hours", "money", "share"]
    table: Annotated[str | None, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    column: Annotated[str | None, Field(max_length=80, min_length=1)]
    step: Annotated[str | None, Field(max_length=40, min_length=1)]
    known_from: date_aliased | None


class FactChange(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Annotated[str, Field(max_length=200, min_length=1)]
    label: Annotated[str, Field(max_length=200, min_length=1)]
    change: Annotated[float, Field(ge=0.0)]
    state: Literal["steady", "shifting", "changed"]


class Value(RootModel[str]):
    root: Annotated[str, Field(max_length=200)]


class FactRange(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Fact
    low: float | None
    high: float | None
    values: Annotated[list[Value], Field(max_length=40)]


class Fact1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Fact
    known: Annotated[int, Field(ge=0, le=9007199254740991)]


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


class Month(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    month: Annotated[int, Field(ge=0, le=9007199254740991)]
    expected: Annotated[float, Field(ge=0.0)]
    low: Annotated[float, Field(ge=0.0)]
    high: Annotated[float, Field(ge=0.0)]
    lost: Annotated[float, Field(ge=0.0)]
    leaving: Annotated[float, Field(ge=0.0)]


class Others(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    expected: Annotated[float, Field(ge=0.0)]
    low: Annotated[float, Field(ge=0.0)]
    high: Annotated[float, Field(ge=0.0)]


class Large(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: str
    money: Annotated[float, Field(ge=0.0)]
    chance: Annotated[float, Field(ge=0.0, le=1.0)]
    others: Others
    second: str | None


class Mover(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: str
    money: Annotated[float, Field(ge=0.0)]
    chance: Annotated[float, Field(ge=0.0, le=1.0)]
    loss: Annotated[float, Field(ge=0.0)]


class Owner(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    owner: str | None
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    money: Annotated[float, Field(ge=0.0)]
    loss: Annotated[float, Field(ge=0.0)]


class ForecastResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    missing: Literal["dates", "money", "windows", "records"] | None
    total: Annotated[float, Field(ge=0.0)]
    months: Annotated[list[Month], Field(max_length=7)]
    miss: Annotated[float, Field(ge=0.0)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    no_money: Annotated[int, Field(ge=0, le=9007199254740991)]
    large: Large | None
    movers: Annotated[list[Mover], Field(max_length=100)]
    owners: Annotated[list[Owner], Field(max_length=200)]


class GroupTested(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Annotated[str, Field(max_length=200, min_length=1)]
    label: Annotated[str, Field(max_length=200, min_length=1)]
    unit: Literal["none", "count", "days", "months", "years", "hours", "money", "share"]
    value: Annotated[str | None, Field(max_length=200)]
    low: float | None
    high: float | None
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    yes: Annotated[int, Field(ge=0, le=9007199254740991)]
    yes_records: Annotated[int, Field(ge=0, le=9007199254740991)]
    expected: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    ranking: Annotated[float | None, Field(ge=0.0, le=1.0)]
    others: Annotated[float | None, Field(ge=0.0, le=1.0)]
    enough: bool
    findings: Annotated[list[Literal["harder_to_tell", "more_left", "fewer_left"]], Field(max_length=2)]
    place: Annotated[int | None, Field(ge=1, le=9007199254740991)]


class HowMany(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    money: Annotated[float | None, Field(ge=0.0)]


class IdMatch(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    main: Annotated[str, Field(max_length=80, min_length=1)]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    single: bool
    tidied: Annotated[int, Field(ge=0, le=9007199254740991)]
    shared: Annotated[int, Field(ge=0, le=9007199254740991)]
    clash: Annotated[int, Field(ge=0, le=9007199254740991)]


class Contact1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=60, min_length=1)]
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    at: date_aliased
    kind: Annotated[str, Field(max_length=60, min_length=1)]


class NotUsed(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    early: Annotated[int, Field(ge=0, le=9007199254740991)]
    repeated: Annotated[int, Field(ge=0, le=9007199254740991)]
    not_scored: Annotated[int, Field(ge=0, le=9007199254740991)]
    already_left: Annotated[int, Field(ge=0, le=9007199254740991)]
    leaving: Annotated[int, Field(ge=0, le=9007199254740991)]
    no_copy: Annotated[int, Field(ge=0, le=9007199254740991)]
    gone_from_data: Annotated[int, Field(ge=0, le=9007199254740991)]
    alone: Annotated[int, Field(ge=0, le=9007199254740991)]


class ComparedItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: str
    chance: Annotated[float, Field(ge=0.0, le=1.0)]
    left: bool
    similar: Annotated[int, Field(ge=1, le=9007199254740991)]
    similar_left: Annotated[int, Field(ge=0, le=9007199254740991)]


class ImpactResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    all: Effect
    kinds: Annotated[list[EffectOfKind], Field(max_length=100)]
    money: Annotated[float | None, Field(ge=0.0)]
    not_used: NotUsed
    compared: Annotated[list[ComparedItem], Field(max_length=20000)]


AnswersAdditionalProperty = TypeAliasType("AnswersAdditionalProperty", Annotated[int, Field(ge=0, le=9)])


class JevAnswers(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    step: Annotated[str, Field(max_length=40, min_length=1)]
    answers: dict[
        Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{16}$")],
        AnswersAdditionalProperty,
    ]


class JobClaims(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    for_: Annotated[Literal["engine", "reader"], Field(alias="for")]
    job: Annotated[str, Field(pattern="^job_[0-9A-HJKMNP-TV-Z]{26}$")]
    org: Annotated[str, Field(pattern="^org_[0-9A-HJKMNP-TV-Z]{26}$")]
    workspace: Annotated[str, Field(pattern="^ws_[0-9A-HJKMNP-TV-Z]{26}$")]
    kind: Literal["read", "prepare", "train", "score", "watch"]
    expires: Annotated[int, Field(gt=0, le=9007199254740991)]


class JobEvent(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["alive", "progress", "done", "failed"]
    percent: Annotated[int | None, Field(ge=0, le=100)] = None
    doing: Annotated[str | None, Field(max_length=200, min_length=1)] = None
    result: FieldSchema0 | None = None
    problem: Annotated[str | None, Field(max_length=500, min_length=1)] = None
    again: bool | None = None
    altered: bool | None = None


class Join(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    by: Literal["id", "name"]
    column: Annotated[str, Field(max_length=80, min_length=1)]
    main: Annotated[str, Field(max_length=80, min_length=1)]
    date: Annotated[str | None, Field(max_length=80, min_length=1)]
    single: bool
    on: bool


class Row(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record: Annotated[str, Field(max_length=200, min_length=1)]
    values: dict[str, float | str | bool | None]


class Later(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    key: Annotated[str, Field(max_length=80, min_length=1)]
    rows: Annotated[list[Row], Field(max_length=5000)]


class LeaveOut(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal["column", "table", "step"]
    id: Annotated[str, Field(max_length=80, min_length=1)]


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


class Key(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class MatchMain(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=1)]
    id: Annotated[str, Field(max_length=80, min_length=1)]
    name: Annotated[str | None, Field(max_length=80, min_length=1)]
    keys: Annotated[list[Key], Field(max_length=200, min_length=1)]
    outcome: Annotated[str | None, Field(max_length=80, min_length=1)]


class Main(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    happened: Annotated[int | None, Field(ge=0, le=9007199254740991)]


class Id1(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class Name(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class MatchTable(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=1)]
    ids: Annotated[list[Id1], Field(max_length=200)]
    names: Annotated[list[Name], Field(max_length=200)]
    guesses: FilePass | None


class ExactItem1(RootModel[str]):
    root: Annotated[str, Field(max_length=4000, min_length=1)]


class TidyItem1(RootModel[str]):
    root: Annotated[str, Field(max_length=4000, min_length=1)]


class Meant(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    exact: Annotated[list[ExactItem1], Field(max_length=20000)]
    tidy: Annotated[list[TidyItem1], Field(max_length=20000)]


class WhoItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: str
    name: str | None
    day: date_aliased
    money: Annotated[float | None, Field(ge=0.0)]
    joined: bool


class MonthResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    before: HowMany
    after: HowMany
    joined: HowMany | None
    left: HowMany
    who: Annotated[list[WhoItem], Field(max_length=5000)]


class MonthTested(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    as_of: date_aliased
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    expected: Annotated[float, Field(ge=0.0)]
    left: Annotated[int, Field(ge=0, le=9007199254740991)]


class Record(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=200, min_length=1)]
    name: Annotated[str, Field(max_length=300)]
    alike: Annotated[int, Field(ge=0, le=100)]


class NameGuess(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=300, min_length=1)]
    rows: Annotated[int, Field(ge=1, le=9007199254740991)]
    close: Literal["same", "close", "possible", "several", "none"]
    records: Annotated[list[Record], Field(max_length=5)]


class Link(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=300)]
    record: Annotated[str | None, Field(max_length=200)]


class NameLinks(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    links: Annotated[list[Link], Field(max_length=200000)]


class NameMatch(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    main: Annotated[str, Field(max_length=80, min_length=1)]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    single: bool
    names: Annotated[int, Field(ge=0, le=9007199254740991)]


class RelatedItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    rows: Annotated[list[dict[str, float | str | bool | None]], Field(max_length=10000)]
    first: date_aliased | None = None
    until: date_aliased | None = None


class UnmatchedItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]


class OneRecord(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    record: dict[str, float | str | bool | None]
    related: Annotated[list[RelatedItem], Field(max_length=50)]
    unmatched: Annotated[list[UnmatchedItem] | None, Field(max_length=50)] = None
    companies: Annotated[list[CompanyAnswer] | None, Field(max_length=1)] = None
    jev: Annotated[list[JevAnswers] | None, Field(max_length=300)] = None
    stored: bool | None = None


class Outcome(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal["date", "yes_no"]
    column: Annotated[str, Field(max_length=80, min_length=1)]
    at: Annotated[str | None, Field(max_length=80, min_length=1)]


class PassageClaims(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    for_: Annotated[Literal["guard"], Field(alias="for")]
    org: Annotated[str | None, Field(pattern="^org_[0-9A-HJKMNP-TV-Z]{26}$")]
    job: Annotated[str | None, Field(pattern="^job_[0-9A-HJKMNP-TV-Z]{26}$")]
    use: Literal["web", "database", "storage", "mail", "names"]
    host: Annotated[str, Field(max_length=253, min_length=1)]
    port: Annotated[int, Field(ge=1, le=65535)]
    expires: Annotated[int, Field(gt=0, le=9007199254740991)]


class PastRun(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=60, min_length=1)]
    version: Annotated[str, Field(max_length=60, min_length=1)]
    as_of: date_aliased
    horizon: Literal[30, 60, 90, 180]
    high: Annotated[float, Field(ge=0.0, le=1.0)]
    results: FilePass


class PreparedRow(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    name: Annotated[str | None, Field(max_length=300)]
    values: Annotated[list[float | str | bool | None], Field(max_length=700)]


class Record1(RootModel[str]):
    root: Annotated[str, Field(max_length=200, min_length=1)]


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
    points: float
    raw: float


class UnmatchedItem1(RootModel[str]):
    root: Annotated[str, Field(max_length=60)]


class SkippedRow(RootModel[int]):
    root: Annotated[int, Field(ge=0, le=9007199254740991)]


class Found(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    skipped: Annotated[int, Field(ge=0, le=9007199254740991)]
    skipped_rows: Annotated[list[SkippedRow], Field(max_length=20)]


class Refusal(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    title: Annotated[str, Field(max_length=120, min_length=1)]
    text: Annotated[str, Field(max_length=400, min_length=1)]


class RowsFile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    file: FilePass


class Column1(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class RowsKept(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    columns: Annotated[list[Column1], Field(max_length=200, min_length=1)]
    first: date_aliased | None
    until: date_aliased | None
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    size: Annotated[int, Field(ge=0, le=9007199254740991)]


class RunChecked(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: str
    scored: Annotated[int, Field(ge=0, le=9007199254740991)]
    expected: Annotated[float, Field(ge=0.0)]
    left: Annotated[int, Field(ge=0, le=9007199254740991)]
    high: Annotated[int, Field(ge=0, le=9007199254740991)]
    high_left: Annotated[int, Field(ge=0, le=9007199254740991)]
    gone_from_data: Annotated[int, Field(ge=0, le=9007199254740991)]


class Results(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    size: Annotated[int, Field(ge=0, le=9007199254740991)]


class ScoreManyResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    scored: Annotated[int, Field(ge=0, le=9007199254740991)]
    as_of: date_aliased
    starting_point: Annotated[float, Field(ge=0.0, le=1.0)]
    facts: Annotated[list[Fact], Field(max_length=1000)]
    windows: Annotated[list[Literal[30, 60, 90, 180]], Field(max_length=4)]
    results: Results
    rows: Annotated[list[RowsKept], Field(max_length=51)]


class MoveItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Annotated[str, Field(max_length=200, min_length=1)]
    value: float | str | bool | None


class Row1(RootModel[int]):
    root: Annotated[int, Field(ge=1, le=9007199254740991)]


class ScoreSentResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    scored: Annotated[int, Field(ge=0, le=9007199254740991)]
    refused: Annotated[int, Field(ge=0, le=9007199254740991)]
    starting_point: Annotated[float | None, Field(ge=0.0, le=1.0)]
    facts: Annotated[list[Fact], Field(max_length=1000)]
    windows: Annotated[list[Literal[30, 60, 90, 180]], Field(max_length=4)]
    results: Results


class MissingItem(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class Repeat(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    rows: Annotated[int, Field(ge=2, le=9007199254740991)]


class Column2(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    name: Annotated[str, Field(max_length=80)]
    type: Literal["number", "date", "yes_no", "category", "id", "text", "long_text", "empty"]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    blank: Annotated[int, Field(ge=0, le=9007199254740991)]


class Example1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    value: Annotated[str, Field(max_length=200)]
    record_id: Annotated[str | None, Field(max_length=200, min_length=1)]
    rows: Annotated[int, Field(ge=1, le=9007199254740991)]


class Join1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    matched: Annotated[int, Field(ge=0, le=9007199254740991)]
    tidied: Annotated[int, Field(ge=0, le=9007199254740991)]
    shared: Annotated[int, Field(ge=0, le=9007199254740991)]
    clashing: Annotated[int, Field(ge=0, le=9007199254740991)]
    examples: Annotated[list[Example1], Field(max_length=40)]


class ShownRow(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    file: Annotated[int, Field(ge=0, le=9007199254740991)]
    row: dict[str, float | str | bool | None]


class StepBlanks(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["blanks"]


class StepCompanies(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["companies"]
    column: Annotated[str, Field(max_length=80, min_length=1)]


class StepCount(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["count"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    days: Annotated[int, Field(ge=1, le=730)]


class StepDates(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["dates"]


class StepDedupe(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["dedupe"]


class Choice(RootModel[str]):
    root: Annotated[str, Field(max_length=60, min_length=1)]


class StepJev(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["jev"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    column: Annotated[str, Field(max_length=80, min_length=1)]
    name: Annotated[str, Field(max_length=60, min_length=1)]
    ask: Literal["yes_no", "choice", "score"]
    question: Annotated[str, Field(max_length=500, min_length=1)]
    choices: Annotated[list[Choice], Field(max_length=10)]
    model: Annotated[str, Field(max_length=60, min_length=1)]
    days: Annotated[int, Field(ge=1, le=730)]


class StepJoin(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["join"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]


class StepLate(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["late"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    due: Annotated[str, Field(max_length=80, min_length=1)]
    paid: Annotated[str, Field(max_length=80, min_length=1)]
    days: Annotated[int, Field(ge=1, le=730)]
    status: Annotated[str | None, Field(max_length=80, min_length=1)] = None


class StepLookup(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["lookup"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    column: Annotated[str, Field(max_length=80, min_length=1)]


class StepMean(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["mean"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    column: Annotated[str, Field(max_length=80, min_length=1)]
    days: Annotated[int, Field(ge=1, le=730)]


class StepRatio(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["ratio"]
    over: Annotated[str, Field(max_length=80, min_length=1)]
    under: Annotated[str, Field(max_length=80, min_length=1)]


class StepRenewal(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["renewal"]


class StepSince(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["since"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]


class FixItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    was: Annotated[str, Field(max_length=200)]
    becomes: Annotated[str, Field(max_length=200)]
    suggested: Annotated[str | None, Field(max_length=200)] = None


class StepSpellings(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["spellings"]
    column: Annotated[str, Field(max_length=80, min_length=1)]
    fix: Annotated[list[FixItem], Field(max_length=1000)]


class StepTenure(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["tenure"]


class StepTidyIds(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["tidy_ids"]


class StepTrend(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: Annotated[str, Field(max_length=40, min_length=1)]
    on: bool
    kind: Literal["trend"]
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    days: Annotated[int, Field(ge=1, le=730)]


class Column3(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str, Field(max_length=80, min_length=1)]
    type: Literal["number", "date", "yes_no", "category", "id", "text", "long_text", "empty"]


class Copy(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    taken: date_aliased
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=1)]


class TableCopies(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    name: Annotated[str, Field(max_length=200, min_length=1)]
    columns: Annotated[list[Column3], Field(max_length=200, min_length=1)]
    copies: Annotated[list[Copy], Field(max_length=36, min_length=1)]
    later: Later | None = None


class Since(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    mark: Mark
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=1)]
    blocked: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None
    alike: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None


class LastItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class SkippedRow1(RootModel[int]):
    root: Annotated[int, Field(ge=1, le=9007199254740991)]


class FirstRowItem(RootModel[str | None]):
    root: Annotated[str | None, Field(max_length=200)]


class FirstRow(RootModel[list[FirstRowItem | None]]):
    root: Annotated[list[FirstRowItem | None], Field(max_length=200)]


class TableShape(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    name: Annotated[str, Field(max_length=200, min_length=1)]
    columns: Annotated[list[Column3], Field(max_length=200, min_length=1)]


class Tenth(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    by_chance: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    yes_records: Annotated[int, Field(ge=0, le=9007199254740991)]


class Tested(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    method: Literal["boosted_trees", "random_forest", "logistic_regression"]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    yes: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    yes_records: Annotated[int, Field(ge=0, le=9007199254740991)]
    quality: Literal["too_few", "guessing", "weak", "useful", "good"]
    ranking: Annotated[float, Field(ge=0.0, le=1.0)]
    average_precision: Annotated[float, Field(ge=0.0, le=1.0)]
    brier: Annotated[float, Field(ge=0.0, le=1.0)]
    brier_average: Annotated[float, Field(ge=0.0, le=1.0)]
    tenth: Tenth


class ToldColumn(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    column: Annotated[str, Field(max_length=80, min_length=1)]
    values: Annotated[list[str], Field(max_length=20000)]


class Column5(RootModel[str]):
    root: Annotated[str, Field(max_length=80, min_length=1)]


class TraceRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["trace"]
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=1)]
    meant: Annotated[list[Meant], Field(max_length=200, min_length=1)]
    columns: Annotated[list[Column5], Field(max_length=200)]
    known: Annotated[list[Meant], Field(max_length=200)]


class TraceResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    own: Annotated[list[Meant], Field(max_length=200)]
    shared: Annotated[list[Meant], Field(max_length=200)]


class Dataset1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    file: FilePass
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class TrainRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["train"]
    dataset: Dataset1
    methods: Annotated[
        list[Literal["boosted_trees", "random_forest", "logistic_regression"]],
        Field(max_length=3, min_length=1),
    ]
    seed: Annotated[int, Field(ge=0, le=1000000)]
    manifest: FilePass
    model: FilePass


class Sizes(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    manifest: Annotated[int, Field(ge=0, le=9007199254740991)]
    model: Annotated[int, Field(ge=0, le=9007199254740991)]


class Split(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal["time", "random"]
    from_: Annotated[date_aliased | None, Field(alias="from")]
    to: date_aliased | None
    few_dates: bool
    train: Annotated[int, Field(ge=0, le=9007199254740991)]
    gap: Annotated[int, Field(ge=0, le=9007199254740991)]
    test: Annotated[int, Field(ge=0, le=9007199254740991)]


class CurveItem(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[float, Field(ge=0.0)]
    chance: Annotated[float, Field(ge=0.0, le=1.0)]


class Line(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    at: Annotated[int, Field(ge=1, le=99)]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]


class Group(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    said: Annotated[float, Field(ge=0.0, le=1.0)]
    happened: Annotated[float, Field(ge=0.0, le=1.0)]


class CurveItem1(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    found: Annotated[float, Field(ge=0.0)]


class Rule(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Annotated[str, Field(max_length=200, min_length=1)]
    label: Annotated[str, Field(max_length=200, min_length=1)]
    value: Annotated[str | None, Field(max_length=200)]
    highest_first: bool
    ranking: Annotated[float, Field(ge=0.0, le=1.0)]
    found: Annotated[int, Field(ge=0, le=9007199254740991)]
    curve: Annotated[list[CurveItem1], Field(max_length=600)]
    as_good: bool


class Drive(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fact: Annotated[str, Field(max_length=200, min_length=1)]
    label: Annotated[str, Field(max_length=200, min_length=1)]
    points: Annotated[float, Field(ge=0.0)]


class Warning(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    field: Annotated[str | None, Field(max_length=300)]
    message: Annotated[str, Field(max_length=500, min_length=1)]


class WindowTested(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    days: Literal[30, 60, 90, 180]
    learned: bool
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    expected: Annotated[float, Field(ge=0.0)]
    left: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    left_records: Annotated[int, Field(ge=0, le=9007199254740991)]
    ranking: Annotated[float | None, Field(ge=0.0, le=1.0)]
    dates: Annotated[list[MonthTested], Field(max_length=400)]


class Writing(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    day_first: bool | None = None
    comma_decimal: bool | None = None
    serial: bool | None = None


class WrittenFile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    size: Annotated[int, Field(ge=0, le=9007199254740991)]


class AlikeRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["alike"]
    files: Annotated[list[FilePass], Field(max_length=256, min_length=1)]
    meant: Meant
    name: Annotated[str | None, Field(max_length=80, min_length=1)]


class Blocked(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    key: Annotated[
        str,
        Field(
            json_schema_extra={"contentEncoding": "base64"},
            max_length=44,
            min_length=44,
            pattern="^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$",
        ),
    ]
    columns: Annotated[list[BlockedColumn], Field(max_length=200, min_length=1)]


class Bundle(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    manifest: FilePass
    model: FilePass
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class Check7(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["stopped"]
    level: Literal["warn"]
    label: Annotated[str, Field(max_length=200)]
    last: date_aliased
    leave_out: LeaveOut


class Check9(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["leak_alone"]
    level: Literal["warn", "stop"]
    label: Annotated[str, Field(max_length=200)]
    ranked: Annotated[float, Field(ge=0.0, le=1.0)]
    leave_out: LeaveOut


class Check10(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Literal["leak_filled", "leak_value", "leak_covers"]
    level: Literal["warn", "stop"]
    label: Annotated[str, Field(max_length=200)]
    yes: Annotated[float, Field(ge=0.0, le=1.0)]
    rest: Annotated[float, Field(ge=0.0, le=1.0)]
    leave_out: LeaveOut


class Checked(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    checks: Annotated[
        list[Check1 | Check2 | Check3 | Check4 | Check5 | Check6 | Check7 | Check8 | Check9 | Check10],
        Field(max_length=700, min_length=1),
    ]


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
    low: Annotated[str | None, Field(max_length=80)]
    high: Annotated[str | None, Field(max_length=80)]
    flag: Literal["email", "phone", "person", "address", "birth", "card", "national_insurance"] | None


class CompareRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["compare"]
    file: FilePass
    choices: FileChoices
    table: Annotated[str | None, Field(max_length=200)]
    plan: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Annotated[str | None, Field(max_length=80, min_length=1)]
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
    blocked: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None
    alike: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None
    parts: Annotated[list[CopiedPart], Field(max_length=256, min_length=1)]


class DataMap(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    main: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    id: Annotated[str, Field(max_length=80, min_length=1)]
    name: Annotated[str | None, Field(max_length=80, min_length=1)]
    owner: Annotated[str | None, Field(max_length=80, min_length=1)]
    start: Annotated[str | None, Field(max_length=80, min_length=1)]
    term: Annotated[str | None, Field(max_length=80, min_length=1)]
    money: Annotated[str | None, Field(max_length=80, min_length=1)]
    outcome: Outcome
    columns: Annotated[list[Column], Field(max_length=200, min_length=1)]
    joins: Annotated[list[Join], Field(max_length=50)]


class Dataset(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    size: Annotated[int, Field(ge=0, le=9007199254740991)]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    outcomes: Annotated[int, Field(ge=0, le=9007199254740991)]
    from_: Annotated[date_aliased, Field(alias="from")]
    to: date_aliased
    prepare: Annotated[int, Field(ge=1, le=9007199254740991)]
    facts: Annotated[list[Fact], Field(max_length=700)]
    contacted: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None


class DatasetEraseRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["erase"]
    file: FilePass
    into: FilePass
    ids: Annotated[list[Id], Field(max_length=20000, min_length=1)]


class DatasetResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    checks: Annotated[
        list[Check1 | Check2 | Check3 | Check4 | Check5 | Check6 | Check7 | Check8 | Check9 | Check10],
        Field(max_length=700, min_length=1),
    ]
    dataset: Dataset | None = None


class DriftResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    facts: Annotated[list[FactChange], Field(max_length=1000)]


class ErasedFile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    erased: Annotated[int, Field(ge=0, le=9007199254740991)]
    fingerprint: Annotated[str | None, Field(pattern="^[0-9a-f]{64}$")]
    written: WrittenFile | None


class EraseFile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    file: FilePass
    into: FilePass | None
    rows: Annotated[int | None, Field(ge=0, le=9007199254740991)]


class EraseRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["erase"]
    files: Annotated[list[EraseFile], Field(max_length=256, min_length=1)]
    key: Annotated[str | None, Field(max_length=200)]
    meant: Annotated[list[Meant], Field(max_length=200)]
    tell: Annotated[list[TellItem], Field(max_length=200)]
    notes: Annotated[list[Note], Field(max_length=200)]
    show: Annotated[int, Field(ge=0, le=10000)]


class EraseResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    files: Annotated[list[ErasedFile], Field(max_length=256)]
    told: Annotated[list[ToldColumn], Field(max_length=200)]
    notes: Annotated[list[Note1], Field(max_length=200000)]
    shown: Annotated[list[ShownRow], Field(max_length=10000)]
    cut: bool


class FactsPreview(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    facts: Annotated[list[Fact1], Field(max_length=700)]
    rows: Annotated[list[PreparedRow], Field(max_length=50)]


class Window(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    days: Literal[30, 60, 90, 180]
    dates: Annotated[list[MonthTested], Field(max_length=400)]


class ForecastRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["forecast"]
    map: DataMap
    run: PastRun
    windows: Annotated[list[Window], Field(max_length=4)]


class MatchRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["match"]
    main: MatchMain
    tables: Annotated[list[MatchTable], Field(max_length=50)]


class Table(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    table: Annotated[str, Field(pattern="^tbl_[0-9A-HJKMNP-TV-Z]{26}$")]
    id: IdMatch | None
    name: NameMatch | None


class MatchResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    main: Main
    tables: Annotated[list[Table], Field(max_length=50)]


class PastResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    runs: Annotated[list[RunChecked], Field(max_length=400)]
    waiting: Annotated[int, Field(ge=0, le=9007199254740991)]


class RecordsRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["records"]
    file: FilePass
    choices: FileChoices
    table: Annotated[str | None, Field(max_length=200)]
    columns: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Annotated[str, Field(max_length=80, min_length=1)]
    unmatched: Annotated[list[UnmatchedItem1], Field(max_length=50)]
    records: FilePass


class RecordsResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    found: Found | None = None
    refused: Refusal | None = None


class ScoreResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    record_id: Annotated[str, Field(max_length=200, min_length=1)]
    probability: Annotated[float, Field(ge=0.0, le=1.0)]
    starting_point: Annotated[float, Field(ge=0.0, le=1.0)]
    chances: Chances | None = None
    reasons: Annotated[list[Reason], Field(max_length=1000)]
    warnings: Annotated[list[Warning], Field(max_length=1000)]


class Besides(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    said: Warning
    rows: Annotated[list[Row1], Field(max_length=100000)]


class SentLine(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    row: Annotated[int, Field(ge=1, le=9007199254740991)]
    id: Annotated[str | None, Field(max_length=200)]
    one: OneRecord | None = None
    problems: Annotated[list[Warning] | None, Field(max_length=50)] = None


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
    partly: bool | None = None
    plan: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Annotated[str | None, Field(max_length=80, min_length=1)]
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
            "busy",
            "not-let-in",
            "sent-elsewhere",
            "nothing-readable",
            "hidden-rows",
            "may-not-read",
            "wrong-region",
            "too-many-files",
            "open-to-anyone",
            "not-connected",
            "web-page",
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
            "busy",
            "not-let-in",
            "sent-elsewhere",
            "nothing-readable",
            "hidden-rows",
            "may-not-read",
            "wrong-region",
            "too-many-files",
            "open-to-anyone",
            "not-connected",
            "web-page",
            "broken-off",
        ]
        | None
    ) = None
    mark: Mark | None = None
    whole: bool | None = None
    asked: Annotated[int | None, Field(ge=0, le=9007199254740991)] = None
    sight: Literal["part", "filtered", "unknown"] | None = None


class TablePlan(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    columns: Annotated[list[ColumnPlan], Field(max_length=200, min_length=1)]
    key: Annotated[str | None, Field(max_length=80, min_length=1)]
    last: Annotated[list[LastItem], Field(max_length=256)]
    parts: Annotated[list[FilePass], Field(max_length=256, min_length=256)]
    blocked: Blocked | None = None


class TableProfile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    name: Annotated[str | None, Field(max_length=200, min_length=1)]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    about: bool | None = None
    sight: Literal["part", "filtered", "unknown"] | None = None
    looked_at: Annotated[int, Field(ge=0, le=9007199254740991)]
    heading_row: Annotated[int | None, Field(ge=1, le=9007199254740991)]
    skipped: Annotated[int, Field(ge=0, le=9007199254740991)]
    skipped_rows: Annotated[list[SkippedRow1], Field(max_length=20)]
    shortened: Annotated[int, Field(ge=0, le=9007199254740991)]
    columns: Annotated[list[ColumnProfile], Field(max_length=200, min_length=1)]
    first_rows: Annotated[list[FirstRow], Field(max_length=10)]


class TrainResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    sizes: Sizes
    method: Literal["boosted_trees", "random_forest", "logistic_regression"]
    seed: Annotated[int, Field(ge=0, le=9007199254740991)]
    engine: Annotated[str, Field(max_length=60, min_length=1)]
    libraries: dict[str, str]
    rows: Annotated[int, Field(ge=0, le=9007199254740991)]
    records: Annotated[int, Field(ge=0, le=9007199254740991)]
    yes_records: Annotated[int, Field(ge=0, le=9007199254740991)]
    low_confidence: bool
    split: Split
    methods: Annotated[list[Tested], Field(max_length=3, min_length=1)]
    curve: Annotated[list[CurveItem], Field(max_length=600)]
    lines: Annotated[list[Line], Field(max_length=99, min_length=99)]
    groups: Annotated[list[Group], Field(max_length=8)]
    rule: Rule | None
    drives: Annotated[list[Drive], Field(max_length=1000)]
    windows: Annotated[list[WindowTested], Field(max_length=4)]
    by_group: Annotated[list[GroupTested] | None, Field(max_length=150)] = None
    facts: Annotated[list[FactRange], Field(max_length=1000)]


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
    table: Annotated[str | None, Field(max_length=200)]
    plan: TablePlan


class CopyResult(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    copied: Copied | None = None
    shape: Shape | None = None
    refused: Refusal | None = None


class DescribedStep(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    step: (
        StepDedupe
        | StepTidyIds
        | StepDates
        | StepSpellings
        | StepBlanks
        | StepJoin
        | StepTenure
        | StepRenewal
        | StepRatio
        | StepLate
        | StepCount
        | StepTrend
        | StepSince
        | StepMean
        | StepLookup
        | StepCompanies
        | StepJev
    )
    title: Annotated[str, Field(max_length=300, min_length=1)]
    why: Annotated[str, Field(max_length=1000)]
    count: Annotated[int | None, Field(ge=0, le=9007199254740991)]


class FileProfile(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    kind: Literal[
        "csv",
        "json",
        "xlsx",
        "parquet",
        "postgres",
        "mysql",
        "sqlserver",
        "s3",
        "hubspot",
    ]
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


class Recipe(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    steps: Annotated[
        list[
            StepDedupe
            | StepTidyIds
            | StepDates
            | StepSpellings
            | StepBlanks
            | StepJoin
            | StepTenure
            | StepRenewal
            | StepRatio
            | StepLate
            | StepCount
            | StepTrend
            | StepSince
            | StepMean
            | StepLookup
            | StepCompanies
            | StepJev
        ],
        Field(max_length=300),
    ]


class ScoreAnswer(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    score: ScoreResult | None = None
    refused: Annotated[list[Warning] | None, Field(max_length=1000, min_length=1)] = None


class ScoreRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    bundle: Bundle
    map: DataMap
    recipe: Recipe
    tables: Annotated[list[TableShape], Field(max_length=51, min_length=1)]
    as_of: date_aliased
    one: OneRecord
    move: Annotated[list[MoveItem], Field(max_length=100)]


class ScoreSentRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["sent"]
    bundle: Bundle
    map: DataMap
    recipe: Recipe
    tables: Annotated[list[TableShape], Field(max_length=51)]
    as_of: date_aliased
    companies: Annotated[list[CompanyAnswer] | None, Field(max_length=100000)] = None
    jev: Annotated[list[JevAnswers] | None, Field(max_length=300)] = None
    besides: Besides | None = None
    records: FilePass
    results: FilePass


class Shown(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    step: DescribedStep
    changes: Annotated[list[Change] | None, Field(max_length=1000)] = None
    offered: Annotated[list[Change] | None, Field(max_length=100)] = None
    repeats: Annotated[list[Repeat] | None, Field(max_length=100)] = None
    columns: Annotated[list[Column2] | None, Field(max_length=1000)] = None
    join: Join1 | None = None
    facts: Annotated[list[Fact] | None, Field(max_length=10)] = None
    rows: Annotated[list[PreparedRow] | None, Field(max_length=10)] = None


class TableCopyRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["copy-table"]
    database: DatabasePass
    table: Annotated[str, Field(max_length=200, min_length=1)]
    partly: bool | None = None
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
            "busy",
            "not-let-in",
            "sent-elsewhere",
            "nothing-readable",
            "hidden-rows",
            "may-not-read",
            "wrong-region",
            "too-many-files",
            "open-to-anyone",
            "not-connected",
            "web-page",
            "broken-off",
        ]
        | None
    ) = None


class Described(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    steps: Annotated[list[DescribedStep], Field(max_length=300)]


class Prepared(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    today: date_aliased
    horizon: Literal[30, 60, 90, 180]
    map: DataMap
    recipe: Recipe
    tables: Annotated[list[TableCopies], Field(max_length=51, min_length=1)]
    names: Annotated[list[NameLinks], Field(max_length=50)]
    companies: Annotated[list[CompanyAnswer] | None, Field(max_length=100000)] = None
    jev: Annotated[list[JevAnswers] | None, Field(max_length=300)] = None


class PreviewRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["preview"]
    data: Prepared
    records: Annotated[list[Record1], Field(max_length=50)]


class ScoreManyRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["score"]
    bundle: Bundle
    prepared: Prepared
    results: FilePass
    rows: Annotated[list[RowsFile], Field(max_length=51)]


class ShowRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["show"]
    data: Prepared
    step: Annotated[str, Field(max_length=40, min_length=1)]


class SuggestRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["suggest", "describe"]
    data: Prepared


class CheckRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["check"]
    data: Prepared


class DatasetRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["dataset"]
    data: Prepared
    into: FilePass
    contacts: Annotated[list[Contact], Field(max_length=20000)]


class DriftRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["drift"]
    bundle: Bundle
    prepared: Prepared


class ImpactRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["impact"]
    prepared: Prepared
    runs: Annotated[list[PastRun], Field(max_length=400)]
    contacts: Annotated[list[Contact1], Field(max_length=20000)]


class MonthRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["month"]
    prepared: Prepared
    first: date_aliased
    last: date_aliased


class PastRequest(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    do: Literal["past"]
    prepared: Prepared
    runs: Annotated[list[PastRun], Field(max_length=400)]


FieldSchema0.model_rebuild()
