"""Which record a row belongs to. The expected answers come from the prototype, and the rules from FR-52 and FR-114 on."""

import base64
import json
import random
import time
from pathlib import Path
from typing import Any

import pytest
from churngrid_service.sealed import decrypt
from files import KEY, START
from hypothesis import given
from hypothesis import strategies as st
from test_copying import Made, plan
from test_jobs import storage  # noqa: F401

from churngrid_reader.jobs import run
from churngrid_reader.matching import Linker, Names
from churngrid_reader.tidying import is_id, tidy_id, tidy_name

HERE = Path(__file__).parent
SAME = json.loads((HERE / "../../../packages/contract/src/tidy.json").read_text(encoding="utf-8"))
GOLDEN = json.loads((HERE / "matching.json").read_text(encoding="utf-8"))
TABLE = "tbl_" + "0" * 26


def test_the_agreed_forms_of_ids_and_names() -> None:
    assert [[given, tidy_id(given)] for given, _ in SAME["ids"]] == SAME["ids"]
    assert [[given, tidy_name(given)] for given, _ in SAME["names"]] == SAME["names"]
    assert [given for given in SAME["no_ids"] if is_id(given)] == []
    assert [given for given in SAME["still_ids"] if not is_id(given)] == []
    assert tidy_id("A-" * 101) == "A-" * 101
    for a, b, alike in SAME["alike"]:
        found = Names({"1": a}).guesses({b: 1})[0]["records"]
        assert [r["alike"] for r in found] == ([alike] if alike >= 78 else []), (a, b)


def test_what_is_written_where_there_is_no_id_leads_to_nobody() -> None:
    linker = Linker([("N/A", "r1"), ("C-1", "r2")])
    assert [linker.to(given) for given in ("N/A", "n.a.", "-", "c1")] == [None, None, None, "r2"]


IDS = st.text(st.sampled_from("aAbB019-_ ."), min_size=1, max_size=6).map(str.strip).filter(is_id)


@given(st.dictionaries(IDS, st.sampled_from(["r1", "r2", "r3", "r4"]), max_size=12), st.lists(IDS, max_size=8))
def test_tidying_never_joins_two_records(main: dict[str, str], others: list[str]) -> None:
    linker = Linker(main.items())
    # An ID that is in the main table means that record, whatever else looks like it
    assert all(linker.to(key) == record for key, record in main.items())
    for other in others:
        record = linker.to(other)
        same = {main[key] for key in main if key == other} or {main[k] for k in main if tidy_id(k) == tidy_id(other)}
        assert record == (next(iter(same)) if len(same) == 1 else None)


def test_an_id_of_two_records_belongs_to_neither() -> None:
    linker = Linker([("A1", "r1"), ("A1", "r2"), ("a-1", "r3"), ("B1", "r1"), ("B1", "r1"), (None, "r4"), ("C1", None)])
    assert [linker.to(key) for key in ("A1", "a-1", "a1", "b1", "C1")] == [None, "r3", None, "r1", None]
    assert (linker.shared, linker.clash) == (1, 2)


def kept(place, name: str, rows: list[dict[str, str]], types: dict[str, str], key: str | None) -> list[dict[str, Any]]:
    """A table, copied by the job that copies them. Gives the passes to read it."""
    lines = [",".join(types), *(",".join(f'"{row[c]}"' for c in types) for row in rows)]
    made = Made(place, "\n".join(lines).encode(), plan(types), key, name)
    lock = base64.b64encode(KEY).decode()
    return [
        {"url": f"{place[1]}/{name}/{i}", "key": lock, "size": p["size"], "headers": {}}
        for i, p in enumerate(made.parts)
    ]


def match(place, main: dict[str, Any], **table: Any) -> dict[str, Any]:
    way_out = {
        "url": f"{place[1]}/guesses",
        "key": base64.b64encode(KEY).decode(),
        "start": base64.b64encode(START).decode(),
        "headers": {"if-none-match": "*"},
    }
    tables = [{"table": TABLE, "ids": [], "names": [], "guesses": way_out, **table}] if table else []
    asked = {"do": "match", "main": {"name": None, "outcome": None, **main}, "tables": tables}
    answer = run(asked, lambda _: None)
    if not table:
        return answer
    return {**answer["tables"][0], "main": answer["main"]}


@pytest.fixture
def clients(storage) -> dict[str, Any]:  # noqa: F811
    rows = [{"client_id": i, "client_name": n, "company_number": c} for i, n, c in GOLDEN["clients"]]
    types = {"client_id": "id", "client_name": "text", "company_number": "id"}
    parts = kept(storage, "clients", rows, types, "client_id")
    return {"parts": parts, "id": "client_id", "name": "client_name", "keys": ["client_id", "company_number"]}


def test_untidy_company_numbers_all_find_their_client(storage, clients) -> None:  # noqa: F811
    rows = [{"company_no": n, "sites": str(i % 7)} for i, n in enumerate(GOLDEN["company_numbers"])]
    parts = kept(storage, "details", rows, {"company_no": "id", "sites": "number"}, None)
    found = match(storage, clients, parts=parts, ids=["sites", "company_no"])
    assert found["id"] == {
        "column": "company_no",
        "main": "company_number",
        "rows": GOLDEN["numbers"]["rows"],
        "found": GOLDEN["numbers"]["rows"],
        "tidied": GOLDEN["numbers"]["tidied"],
        "single": True,
        "shared": 0,
        "clash": 0,
    }
    ids = {i for i, _, _ in GOLDEN["clients"]}
    assert found["main"] == {"rows": len(GOLDEN["clients"]), "records": len(ids), "happened": None}


def test_names_fall_into_the_same_groups_as_in_the_prototype(storage, clients) -> None:  # noqa: F811
    rows = [{"company": name, "result": "Reached"} for name, n, _, _ in GOLDEN["names"] for _ in range(n)]
    parts = kept(storage, "calls", rows, {"company": "text", "result": "category"}, None)
    found = match(storage, clients, parts=parts, names=["result", "company"])
    same = {name: n for name, n, close, _ in GOLDEN["names"] if close == "same"}
    assert found["id"] is None
    assert found["name"] == {
        "column": "company",
        "main": "client_name",
        "rows": len(rows),
        "found": sum(same.values()),
        "single": False,
        "names": 318,
    }
    guesses = [json.loads(line) for line in b"".join(decrypt([storage[0]["/guesses"]], KEY)).splitlines()]
    assert {g["name"]: (g["rows"], g["close"]) for g in guesses} == {n: (r, c) for n, r, c, _ in GOLDEN["names"]}
    for guess in guesses:
        expected = next(ids for name, _, _, ids in GOLDEN["names"] if name == guess["name"])
        assert {r["id"] for r in guess["records"]} == set(expected), guess["name"]
    # What needs a decision most comes first
    order = ["several", "possible", "close", "same", "none"]
    assert [g["close"] for g in guesses] == sorted((g["close"] for g in guesses), key=order.index)


def test_the_records_own_id_wins_when_another_is_no_better(storage) -> None:  # noqa: F811
    types = {"id": "id", "code": "id", "left": "yes_no"}
    main = [{"id": f"C{i}", "code": f"X{i}", "left": "yes" if i < 7 else "no"} for i in range(200)]
    other = [{"client": f"C{i}", "code": f"X{i}"} for i in [*range(200), 777]]
    about = {"parts": kept(storage, "main", main, types, "id"), "id": "id", "keys": ["code", "id"], "outcome": "left"}
    parts = kept(storage, "other", other, {"client": "id", "code": "id"}, None)
    found = match(storage, about, parts=parts, ids=["code", "client"])
    assert (found["id"]["main"], found["id"]["column"]) == ("id", "client")
    assert (found["id"]["rows"], found["id"]["found"]) == (201, 200)
    assert found["main"] == {"rows": 200, "records": 200, "happened": 7}
    assert match(storage, about)["main"]["records"] == 200


def test_a_number_matches_the_same_id_written_as_text(storage) -> None:  # noqa: F811
    main = [{"id": f"{1000 + i}", "name": "x"} for i in range(50)]
    other = [{"account": str(1000 + i % 60)} for i in range(120)]
    about = {"parts": kept(storage, "main", main, {"id": "id", "name": "text"}, "id"), "id": "id", "keys": ["id"]}
    parts = kept(storage, "other", other, {"account": "number"}, None)
    assert match(storage, about, parts=parts, ids=["account"])["id"]["found"] == 100


def test_look_alike_and_shared_names_are_never_the_same() -> None:
    names = Names({"r1": "Bluegate Trust", "r2": "Bluegate Trust Ltd", "r3": "Harlow Legal", "r4": ""})
    guesses = {g["name"]: g for g in names.guesses({"BLUEGATE TRUST": 3, "Harl0w Legal": 1, "Harlow Legal": 9, "?": 1})}
    # Two clients with one name: nobody can say which without asking (T-22)
    assert guesses["BLUEGATE TRUST"]["close"] == "several"
    assert [r["id"] for r in guesses["BLUEGATE TRUST"]["records"]] == ["r1", "r2"]
    assert guesses["Harl0w Legal"]["close"] in ("close", "possible")
    assert guesses["Harlow Legal"]["close"] == "same"
    assert guesses["?"] == {"name": "?", "rows": 1, "close": "none", "records": []}
    assert names.same("Bluegate trust.") == 2


def test_the_index_finds_what_comparing_everything_would() -> None:
    chance = random.Random(5)
    words = ["Alder", "Bram", "Cinder", "Dun", "Mere", "Wick", "Field", "Legal", "Dental", "Care", "Homes"]
    known = {str(i): " ".join(chance.choices(words, k=chance.randint(1, 4))) for i in range(400)}
    names = Names(known)

    def alike(a: str, b: str) -> int:
        def pairs(name: str) -> list[str]:
            text = tidy_name(name).replace(" ", "")
            return [text[i : i + 2] for i in range(len(text) - 1)]

        one, two = pairs(a), pairs(b)
        both = sum(min(one.count(p), two.count(p)) for p in set(one))
        return 200 * both // (len(one) + len(two))

    for name in [" ".join(chance.choices(words, k=2)) + chance.choice(["", "s", "x", " Ltd"]) for _ in range(200)]:
        [found] = names.guesses({name: 1})
        best = max(alike(name, other) for other in known.values() if tidy_name(other) != tidy_name(name))
        if found["close"] in ("close", "possible", "none"):
            assert found["close"] == ("close" if best >= 90 else "possible" if best >= 78 else "none"), name
            if found["records"]:
                assert found["records"][0]["alike"] == best


def test_ten_thousand_names_in_six_seconds() -> None:
    chance = random.Random(3)
    letters = "aaabcdeeefghiiiklmnooopqrsttuuvwy"
    words = ["".join(chance.choices(letters, k=chance.randint(4, 9))).title() for _ in range(9000)]
    ends = ["Dental", "Legal", "Systems", "Care", "Foods", "Roofing", "Print Works", "Garage", "Ltd", "Trust"]
    known = {str(i): f"{chance.choice(words)} {chance.choice(words)} {chance.choice(ends)}" for i in range(50_000)}
    every = list(known.values())

    def slip(name: str) -> str:
        at = chance.randrange(len(name))
        return (
            name[:at] + chance.choice(letters) + name[at + 1 :] if chance.random() < 0.7 else name[:at] + name[at + 1 :]
        )

    wanted = {slip(chance.choice(every)) + (" Limited" if chance.random() < 0.3 else ""): 1 for _ in range(13_000)}
    wanted = dict(list(wanted.items())[:10_000])
    assert len(wanted) == 10_000
    names = Names(known)
    # At this pace a hundred thousand take a minute. Counted in time of the processor so that other work does not matter
    began = time.process_time()
    found = names.guesses(wanted)
    taken = time.process_time() - began
    assert sum(g["close"] != "none" for g in found) > 9_500
    assert taken < 6


def test_nothing_to_match_is_no_match(storage) -> None:  # noqa: F811
    about = {"parts": kept(storage, "main", [{"id": "1"}], {"id": "id"}, "id"), "id": "id", "keys": ["id"]}
    parts = kept(storage, "other", [{"account": "", "said": "a"}], {"account": "text", "said": "text"}, None)
    found = match(storage, {**about, "name": "id"}, parts=parts, ids=["account"], names=["account", "said"])
    assert found["name"] is None
    assert (found["id"]["rows"], found["id"]["found"]) == (1, 0)


def test_no_names_are_no_file_of_guesses(storage) -> None:  # noqa: F811
    about = {"parts": kept(storage, "main", [{"id": "1"}], {"id": "id"}, "id"), "id": "id", "keys": ["id"]}
    parts = kept(storage, "other", [{"name": "", "x": "1"}], {"name": "text", "x": "text"}, None)
    assert match(storage, {**about, "name": "id"}, parts=parts, names=["name"])["name"]["names"] == 0
    assert "/guesses" not in storage[0]
