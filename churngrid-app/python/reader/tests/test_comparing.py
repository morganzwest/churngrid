"""A column went away. Which of the new ones is it? Always through the job itself, with a real copy before it."""

import base64
import random
from collections.abc import Callable
from typing import Any

from churngrid_service.sealed import encrypt
from files import KEY, START
from test_copying import Made, plan
from test_jobs import storage  # noqa: F401

from churngrid_reader.jobs import run

COLUMNS = {
    "client_id": "id",
    "name": "text",
    "score": "number",
    "asked_on": "date",
    "paid": "yes_no",
    "country": "category",
}
type Row = dict[str, str]


def rows(count: int, seed: int = 1) -> list[Row]:
    chance = random.Random(seed)
    return [
        {
            "client_id": f"C-{i}",
            "name": f"Company {i}",
            "score": str(chance.randint(1, 5)),
            "asked_on": f"{chance.randint(1, 28):02}/{chance.randint(1, 12):02}/2025",
            "paid": chance.choice(("yes", "no")),
            "country": "GB",
        }
        for i in range(count)
    ]


def written(table: list[Row]) -> bytes:
    return "\n".join([",".join(table[0]), *(",".join(row.values()) for row in table)]).encode()


def compare(place, before: list[Row], now: list[Row], key: str | None = "client_id", **types: str) -> dict[str, Any]:
    columns = plan({**{name: COLUMNS[name] for name in before[0]}, **types})
    made = Made(place, written(before), columns, key, "last")
    files, url = place
    files["/now"] = b"".join(encrypt([written(now)], KEY, START))
    lock = base64.b64encode(KEY).decode()
    last = [{"url": f"{url}/last/{i}", "key": lock, "size": p["size"], "headers": {}} for i, p in enumerate(made.parts)]
    file = {"url": f"{url}/now", "key": lock, "size": len(files["/now"]) and len(written(now)), "headers": {}}
    asked = {"do": "compare", "file": file, "choices": {}, "table": None, "plan": columns, "key": key, "last": last}
    return run(asked, lambda _: None)["found"]


def changed(table: list[Row], how: Callable[[Row], Row]) -> list[Row]:
    return [how(dict(row)) for row in table]


def renamed(table: list[Row], **names: str) -> list[Row]:
    return [{names.get(name, name): value for name, value in row.items()} for row in table]


def pairs(found: dict[str, Any]) -> dict[str, tuple[str, int]]:
    return {m["missing"]: (m["added"], m["share"]) for m in found["matches"]}


def test_a_renamed_column_is_found_whatever_order_the_rows_are_in(storage) -> None:  # noqa: F811
    before = rows(300)
    now = renamed(before, score="csat")
    random.Random(2).shuffle(now)
    found = compare(storage, before, now)
    assert pairs(found) == {"score": ("csat", 100)}
    assert (found["rows"], found["compared"]) == (300, 300)
    # What is there now, under the names of now
    assert "csat" in [column["name"] for column in found["columns"]]
    assert {"column": "score", "filled": 300, "misfits": 0} not in found["fits"]


def test_some_values_may_have_changed_meanwhile(storage) -> None:  # noqa: F811
    before = rows(300)
    now = renamed(before, name="company")
    for row in now[:30]:
        row["company"] += " Ltd"
    now += renamed(rows(400), name="company")[300:]
    found = compare(storage, before, now)
    assert pairs(found) == {"name": ("company", 90)}
    assert found["compared"] == 300


def test_another_column_of_the_same_kind_is_not_taken_for_it(storage) -> None:  # noqa: F811
    before = rows(400)
    others = rows(400, seed=9)

    def other(name: str, new: str) -> list[Row]:
        return [
            {**{n: v for n, v in row.items() if n != name}, new: them[name]}
            for row, them in zip(before, others, strict=True)
        ]

    # Half of the answers agree by chance, and a fifth of the scores
    assert pairs(compare(storage, before, other("paid", "overdue"))) == {}
    storage[0].clear()
    assert pairs(compare(storage, before, other("score", "seats"))) == {}


def test_two_that_were_swapped_find_their_own(storage) -> None:  # noqa: F811
    before = rows(200)
    found = compare(storage, before, renamed(before, score="a", asked_on="b", paid="c"))
    assert pairs(found) == {"score": ("a", 100), "asked_on": ("b", 100), "paid": ("c", 100)}


def test_the_same_on_every_row_is_still_the_same(storage) -> None:  # noqa: F811
    before = rows(50)
    assert pairs(compare(storage, before, renamed(before, country="land"))) == {"country": ("land", 100)}
    storage[0].clear()
    other = changed(renamed(before, country="land"), lambda row: {**row, "land": "FR"})
    assert pairs(compare(storage, before, other)) == {}


def test_works_without_the_column_that_names_the_record(storage) -> None:  # noqa: F811
    before = rows(200)
    # The names do not repeat either, so they say which row is which
    assert pairs(compare(storage, before, renamed(before, client_id="id"))) == {"client_id": ("id", 100)}
    storage[0].clear()
    # Nothing is different on every row, so a row is known by everything it holds
    several = [{name: row[name] for name in ("score", "asked_on", "paid", "country")} for row in rows(300)]
    found = compare(storage, several, renamed(several, paid="settled"), key=None)
    assert pairs(found) == {"paid": ("settled", 100)}
    assert 100 < found["compared"] < 300


def test_rows_that_are_all_new_suggest_nothing(storage) -> None:  # noqa: F811
    now = changed(renamed(rows(50), score="csat"), lambda row: {**row, "client_id": "N" + row["client_id"]})
    found = compare(storage, rows(50), now)
    assert (found["matches"], found["compared"]) == ([], 0)


def test_says_what_no_longer_fits(storage) -> None:  # noqa: F811
    before = rows(100)
    # Months first, which half the days show
    now = changed(before, lambda row: {**row, "asked_on": "/".join(row["asked_on"].split("/")[i] for i in (1, 0, 2))})
    found = compare(storage, before, now)
    fits = {f["column"]: f for f in found["fits"]}
    assert fits["asked_on"]["misfits"] > 40
    assert fits["score"] == {"column": "score", "filled": 100, "misfits": 0}
    (asked_on,) = [column for column in found["columns"] if column["name"] == "asked_on"]
    assert (asked_on["type"], asked_on["writing"]) == ("date", {"day_first": False})


def test_a_copy_keeps_its_own_name_for_a_column(storage) -> None:  # noqa: F811
    before = rows(60)
    first = Made(storage, written(before), plan(COLUMNS), "client_id", "a")
    columns = plan(COLUMNS)
    columns[2]["called"] = "csat"
    second = Made(storage, written(renamed(before, score="csat")), columns, "client_id", "b", last=first.fingerprints)
    # The same parts, so nothing is written again
    assert [part["size"] for part in second.parts] == [None]
    assert second.answer["shape"] == {"missing": [], "added": []}
    # The old name is a new column now, and the settled one has gone
    third = Made(storage, written(before), columns, "client_id", "c").answer["shape"]
    assert third["missing"] == ["score"]
    assert [column["name"] for column in third["added"]] == ["score"]
