"""How long things take, against the limits of the plan. No part of the checks, for it needs a quiet machine:

`node scripts/uv.mjs run pytest -s tests/speed.py`"""

import asyncio
import base64
import json
import time
from collections.abc import Sequence
from typing import Any

import numpy as np
import polars as pl
import pytest
from churngrid_service.server import make_app
from conftest import Storage
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from golden import STAFFED
from golden import asked as prepared
from models.made_up import DATASET, TODAY, history, one_window, quiet
from models.stored import bundle

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD, Facts
from churngrid_engine.models.bundles import MANIFEST, MODEL, Version, fingerprint, written
from churngrid_engine.models.jobs import MOST_ROWS, score_one
from churngrid_engine.models.methods import METHODS
from churngrid_engine.models.scoring import results
from churngrid_engine.models.training import train
from churngrid_engine.prepare import gather
from churngrid_engine.prepare import history as past_of

KEY = Ed25519PrivateKey.generate()


def said(what: str, seconds: Sequence[float]) -> None:
    middle, most, nearly_all = np.percentile(seconds, [50, 95, 99])
    print(f"\n{what}: half within {middle:.3f} s, 95 in 100 within {most:.3f}, 99 within {nearly_all:.3f}")


def test_training() -> None:
    """NFR-3: 10,000 records, 24 dates and three methods, in under 10 minutes."""
    past = history(10_000)
    started = time.perf_counter()
    train(past, list(METHODS), 1, DATASET, quiet)
    took = time.perf_counter() - started
    print(f"\nTraining on {past.rows.height:,} rows: {took:.0f} s")
    assert took < 600


@pytest.mark.parametrize("method", METHODS)
def test_scoring_everybody(method: str) -> None:
    """NFR-2: 100,000 records with reasons in under 5 minutes. Without preparing their facts."""
    made = train(one_window(history(3000)), [method], 1, DATASET, quiet)
    rows = history(100_000, dates=1).rows.with_columns(pl.lit(TODAY).alias(AS_OF)).drop(OUTCOME, HAPPENED)
    nothing = {"name": pl.lit(None, pl.String), "owner": pl.lit(None, pl.String), "money": pl.col("fee")}
    people = rows.select(RECORD, "fee").with_columns(**nothing, term=pl.lit(None, pl.Float64))
    started = time.perf_counter()
    table, _ = results(Version(made.manifest, made.windows), Facts(made.manifest.facts, rows), people)
    took = time.perf_counter() - started
    print(f"\n{METHODS[method]}, {table.height:,} records with reasons: {took:.0f} s")
    assert took < 300


def token(org: str) -> str:
    ids = {"job": f"job_{'0' * 26}", "org": f"org_{org * 26}", "workspace": f"ws_{'0' * 26}"}
    claims = {"for": "engine", "kind": "score", "expires": int(time.time()) + 600, **ids}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    signature = KEY.sign(b"churngrid/token/v1\0" + payload.encode())
    return f"cg1.{payload}.{base64.urlsafe_b64encode(signature).rstrip(b'=').decode()}"


class Service:
    """The real server, asked inside this process, because nothing here may make a connection."""

    def __init__(self) -> None:
        public = KEY.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        self.app = make_app("engine", base64.b64encode(public).decode(), {}, now={"score": score_one})

    async def ask(self, org: str, body: bytes) -> tuple[int, float]:
        started, said = time.perf_counter(), []

        async def receive() -> dict[str, Any]:
            return {"type": "http.request", "body": body, "more_body": False}

        async def send(message: dict[str, Any]) -> None:
            said.append(message)

        about = {"type": "http", "method": "POST", "path": "/now", "raw_path": b"/now", "query_string": b""}
        headers = [(b"authorization", f"Bearer {token(org)}".encode())]
        await self.app(about | {"headers": headers}, receive, send)
        status = said[0]["status"]
        assert status != 200 or b'"score"' in said[1]["body"], said[1]["body"][:500]
        return status, time.perf_counter() - started


def larger(case: dict[str, Any], times: int) -> dict[str, Any]:
    """The same company this many times over, because it is too small to learn from."""
    joins = case["map"]["joins"]
    keys = {join["table"]: {join["column"]} for join in joins}
    keys[case["map"]["main"]] = {case["map"]["id"], *(join["main"] for join in joins)}

    def repeated(table: dict[str, Any]) -> dict[str, Any]:
        own = [column["name"] in keys[table["table"]] for column in table["columns"]]
        rows = [
            [f"{value}-{n}" if mine and value else value for value, mine in zip(row, own, strict=True)]
            for n in range(times)
            for row in table["rows"]
        ]
        return table | {"rows": rows}

    return case | {"tables": [repeated(table) for table in case["tables"]], "names": []}


def question(storage: Storage, rows: int) -> dict[str, Any]:
    """The first client of a made-up company, with this many rows in each table that is joined, as somebody
    would send them."""
    company = larger(STAFFED, 10)
    data = storage.prepared(company)
    made = train(past_of(gather(prepared(company)), data["horizon"]), ["boosted_trees"], 1, DATASET, quiet)
    files = written(made.manifest, made.windows)
    for name, contents in (("manifest", files[MANIFEST]), ("model", files[MODEL])):
        storage.files[f"/{name}"] = storage.sealed(contents)
    sizes = {"manifest": len(files[MANIFEST]), "model": len(files[MODEL])}
    main, *_ = (table for table in STAFFED["tables"] if table["table"] == STAFFED["map"]["main"])
    joined = {join["table"] for join in STAFFED["map"]["joins"] if join["on"]}

    def row(table: dict[str, Any], at: int) -> dict[str, Any]:
        names = [column["name"] for column in table["columns"]]
        return {n: v for n, v in zip(names, table["rows"][at], strict=True) if v is not None}

    first = row(main, 0)
    outcome = STAFFED["map"]["outcome"]
    related = [
        {"table": table["table"], "rows": [row(table, 0)] * rows}
        for table in STAFFED["tables"]
        if table["table"] in joined
    ]
    return {
        "bundle": bundle(storage, fingerprint(files), sizes),
        "map": data["map"],
        "recipe": data["recipe"],
        "tables": [{key: table[key] for key in ("table", "name", "columns")} for table in data["tables"]],
        "as_of": data["today"],
        "one": {
            "record_id": first[data["map"]["id"]],
            "record": {n: v for n, v in first.items() if n not in (outcome["column"], outcome["at"])},
            "related": related,
        },
        "move": [],
    }


def test_one_score(storage: Storage) -> None:
    """NFR-1, for the part of the engine: 95 in 100 within 300 ms and 99 in 100 within 800, at the API. And
    others are still answered while one organisation asks the largest questions there are (T-20)."""
    few = question(storage, 20)
    many = json.loads(json.dumps(few))
    for table in many["one"]["related"]:
        table["rows"] = table["rows"][:1] * (MOST_ROWS // len(many["one"]["related"]))
    small, large = json.dumps(few).encode(), json.dumps(many).encode()
    asyncio.run(_measured(Service(), small, large))


async def _measured(service: Service, small: bytes, large: bytes) -> None:
    for org in "AB":
        assert (await service.ask(org, small))[0] == 200

    async def one_by_one(times: int) -> list[float]:
        found = [await service.ask("B", small) for _ in range(times)]
        assert {status for status, _ in found} == {200}
        return [seconds for _, seconds in found]

    alone = np.concatenate(await asyncio.gather(*(one_by_one(100) for _ in range(3))))
    said("One score, three at a time", alone)

    async def greedy() -> list[float]:
        took = []
        while not beside.done():
            status, seconds = await service.ask("A", large)
            if status == 200:
                took.append(seconds)
            else:
                assert status == 503
                await asyncio.sleep(0.05)
        return took

    beside = asyncio.create_task(one_by_one(40))
    crowd = await asyncio.gather(*(greedy() for _ in range(6)))
    said("The largest questions, as many as one organisation may ask", np.concatenate(crowd))
    said("One score beside them", await beside)
    assert np.percentile(alone, 95) < 0.3 and np.percentile(alone, 99) < 0.8
