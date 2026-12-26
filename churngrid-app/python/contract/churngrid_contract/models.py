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


class EngineAbout(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    contract: Annotated[int, Field(ge=1, le=9007199254740991)]
    name: Annotated[str, Field(max_length=60, min_length=1)]
    version: Annotated[str, Field(max_length=60, min_length=1)]
    can: list[Literal["windows", "forecast", "compare_methods", "impact", "drift"]]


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


class Warning(Message):
    model_config = ConfigDict(
        extra="forbid",
    )
    field: str | None
    message: Annotated[str, Field(max_length=500, min_length=1)]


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


FieldSchema0.model_rebuild()
