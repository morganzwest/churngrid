"""The server over real HTTP, because hanging up is how a job is cancelled."""

import asyncio
import json
import os
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest
import uvicorn
from test_tokens import CLAIMS, PUBLIC, make

from churngrid_service.errors import AlteredError, CannotDoError
from churngrid_service.server import FOR_ONE_ORGANISATION, QUESTIONS_AT_ONCE, Limits, Next, make_app

SMALL = Limits(memory=512 * 1024**2, seconds=20)


def app(target: str, limits: Limits = SMALL, at_once: int = 2, **more):
    return make_app("engine", PUBLIC, {"train": (f"sample_work:{target}", limits)}, at_once=at_once, beat=0.1, **more)


@pytest.fixture
def serve(monkeypatch: pytest.MonkeyPatch) -> Iterator:
    monkeypatch.setenv("PYTHONPATH", str(Path(__file__).parent))
    monkeypatch.setenv("A_SECRET", "x")
    servers = []

    def start(application) -> str:
        server = uvicorn.Server(uvicorn.Config(application, port=0, log_level="error"))
        thread = threading.Thread(target=server.run)
        thread.start()
        while not server.started:
            time.sleep(0.01)
        servers.append((server, thread))
        return f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"

    yield start
    for server, thread in servers:
        server.should_exit = True
        thread.join(10)


def headers(**claims: object) -> dict[str, str]:
    return {"authorization": f"Bearer {make({**CLAIMS, 'expires': int(time.time()) + 60, **claims})}"}


def ask(url: str, body: object = None, **claims: object) -> list[dict]:
    answer = httpx.post(f"{url}/jobs", headers=headers(**claims), json=body or {}, timeout=30)
    return [event for line in answer.text.splitlines() if (event := json.loads(line))["type"] != "alive"]


def test_runs_a_job_in_a_new_process_each_time(serve) -> None:
    url = serve(app("add"))
    first, second = ask(url, {"a": 1, "b": 2}), ask(url, {"a": 1, "b": 2})
    assert first[0] == {"type": "progress", "percent": 50}
    assert (first[1]["type"], first[1]["result"]["sum"]) == ("done", 3)
    assert first[1]["result"]["pid"] != second[1]["result"]["pid"]


def test_the_next_process_is_loaded_before_there_is_a_job(serve) -> None:
    url = serve(app("add"))
    ask(url, {"a": 1, "b": 2})

    def loaded_early() -> int:
        # A busy computer needs longer to load one
        for pause in (3, 6, 12, 24):
            time.sleep(pause)
            asked = time.time()
            done = ask(url, {"a": 1, "b": 2})[-1]["result"]
            if done["loaded"] < asked:
                return done["pid"]
        raise AssertionError("no process was loaded before it was asked for")

    assert len({loaded_early() for _ in range(3)}) == 3


def test_a_process_that_waits_is_used_once_and_only_for_its_own_kind_of_job(monkeypatch) -> None:
    monkeypatch.setenv("PYTHONPATH", str(Path(__file__).parent))

    async def given() -> Next:
        ready = Next()
        await ready.prepare("sample_work:add", SMALL)
        return ready

    async def all_of_it() -> None:
        ready = await given()
        child = ready.take("sample_work:add", SMALL)
        assert child
        assert ready.take("sample_work:add", SMALL) is None
        # Without a job it ends by itself, and says nothing
        assert await child.communicate() == (b"", None)
        assert child.returncode == 0
        for other in (("sample_work:crash", SMALL), ("sample_work:add", Limits(seconds=7))):
            ready = await given()
            waiting = ready._waiting
            assert ready.take(*other) is None
            assert waiting and await waiting[1].wait() != 0
        # It was killed while it waited
        ready = await given()
        assert ready._waiting
        ready._waiting[1].kill()
        await ready._waiting[1].wait()
        assert ready.take("sample_work:add", SMALL) is None
        # The server stops, also while one is still starting
        ready = await given()
        waiting = ready._waiting
        await ready.close()
        assert waiting and waiting[1].returncode
        await ready.prepare("sample_work:add", SMALL)
        assert ready._waiting is None

    asyncio.run(all_of_it())


def test_needs_the_right_token(serve) -> None:
    url = serve(app("add"))
    body = {"a": 1, "b": 2}
    assert httpx.post(f"{url}/jobs", json=body).status_code == 401
    assert httpx.post(f"{url}/jobs", json=body, headers=headers(expires=1)).status_code == 401
    assert httpx.post(f"{url}/jobs", json=body, headers=headers(**{"for": "reader"})).status_code == 401
    assert httpx.post(f"{url}/jobs", json=body, headers=headers(kind="watch")).status_code == 501
    assert httpx.post(f"{url}/jobs", content="[1]", headers=headers()).status_code == 400
    assert httpx.get(f"{url}/health").json() == {"service": "engine"}
    assert httpx.get(f"{url}/docs").status_code == 404


@pytest.mark.parametrize(
    ("target", "says", "again"),
    [
        ("refuse", "The table has no dates.", False),
        ("damaged", "so it was not used", False),
        ("crash", "Something went wrong on our side", True),
        ("die", "too much memory or time", False),
        ("missing", "Something went wrong on our side", True),
    ],
)
def test_says_how_a_job_failed_and_never_quotes_a_row(serve, target: str, says: str, again: bool) -> None:
    [event] = ask(serve(app(target)))
    assert (event["type"], event["again"]) == ("failed", again)
    assert says in event["problem"]
    assert event.get("altered", False) == (target == "damaged")
    assert "Harbour" not in json.dumps(event)


@pytest.mark.parametrize("target", ["crash", "untidy"])
def test_the_log_never_quotes_a_row(target: str) -> None:
    asked = [sys.executable, "-m", "churngrid_service.work", f"sample_work:{target}", str(2**30), "20"]
    here = {**os.environ, "PYTHONPATH": str(Path(__file__).parent)}
    done = subprocess.run(asked, input="{}", capture_output=True, text=True, env=here, timeout=30)
    assert "ValueError at sample_work.py" in done.stderr
    assert "Harbour" not in done.stderr + done.stdout


@pytest.mark.skipif(
    sys.platform == "win32", reason="Windows has no such limits. Run in a container by the network test"
)
def test_stops_a_job_that_wants_too_much_memory(serve) -> None:
    [event] = ask(serve(app("greedy")))
    assert event["type"] == "failed"
    assert "memory" in event["problem"]


def test_stops_a_job_that_takes_too_long(serve, tmp_path: Path) -> None:
    [event] = ask(serve(app("slow", Limits(seconds=2))), {"note": str(tmp_path / "note")})
    assert "longer than one job" in event["problem"]


def test_hanging_up_stops_the_job_and_frees_its_place(serve, tmp_path: Path) -> None:
    url, note = serve(app("slow", at_once=1)), tmp_path / "note"
    with httpx.stream("POST", f"{url}/jobs", headers=headers(), json={"note": str(note)}) as answer:
        lines = answer.iter_lines()
        while not note.exists():
            next(lines)
        busy = httpx.post(f"{url}/jobs", headers=headers(), json={"note": str(note)})
        assert (busy.status_code, busy.json()["again"]) == (503, True)
    deadline = time.time() + 10
    # A place comes free only once the process has really ended
    while httpx.post(f"{url}/jobs", headers=headers(), content="{}", timeout=0.5).status_code == 503:
        assert time.time() < deadline
        time.sleep(0.05)
    assert note.read_text() != "finished"


def test_a_job_does_not_see_our_settings(serve) -> None:
    [event] = ask(serve(app("environment")))
    assert "A_SECRET" not in event["result"]
    assert "POLARS_MAX_THREADS" in event["result"]
    # Windows does not always have time to say which processor it runs on, and Polars has to know
    assert ("PROCESSOR_ARCHITECTURE" in event["result"]) == (sys.platform == "win32")


def test_says_what_a_job_is_busy_with(serve) -> None:
    said = ask(serve(app("talkative")))
    assert said[0] == {"type": "progress", "percent": 10, "doing": "Random forest: pass 1 of 3"}


# ---------- questions that are answered at once


def now(url: str, body: object = None, **claims: object) -> httpx.Response:
    return httpx.post(f"{url}/now", headers=headers(**claims), json=body or {}, timeout=30)


def test_answers_at_once_and_in_the_same_process(serve) -> None:
    url = serve(app("add", now={"score": lambda claims, body: [claims.org, body, os.getpid()]}))
    answer = now(url, {"a": 1}, kind="score")
    assert (answer.status_code, answer.json()) == (200, [CLAIMS["org"], {"a": 1}, os.getpid()])


def test_a_question_needs_the_right_token_too(serve) -> None:
    asked = []
    url = serve(app("add", now={"score": lambda *given: asked.append(given)}))
    assert httpx.post(f"{url}/now", json={}).status_code == 401
    assert now(url, kind="score", expires=1).status_code == 401
    assert now(url, kind="score", **{"for": "reader"}).status_code == 401
    # A token for training answers no questions, and a question starts no job
    assert now(url, kind="train").status_code == 501
    assert httpx.post(f"{url}/jobs", json={}, headers=headers(kind="score")).status_code == 501
    assert httpx.post(f"{url}/now", content="[1]", headers=headers(kind="score")).status_code == 400
    assert httpx.post(f"{url}/now", content="[" * 200_000, headers=headers(kind="score")).status_code == 400
    assert now(url, {"a": "x" * 4 * 1024 * 1024}, kind="score").status_code == 413
    assert asked == []
    assert now(serve(app("add")), kind="score").status_code == 501


def test_says_how_a_question_failed_and_never_quotes_a_row(serve, capfd) -> None:
    def fail(_, body):
        if body:
            raise CannotDoError("This version is too old.")
        raise ValueError("row 7 of Harbour IT Support is broken")

    url = serve(app("add", now={"score": fail}))
    refused, broken = now(url, {"a": 1}, kind="score"), now(url, kind="score")
    assert (refused.status_code, refused.json()["problem"]) == (422, "This version is too old.")
    assert (broken.status_code, broken.json()["again"]) == (500, True)
    log = capfd.readouterr().err
    assert "ValueError at test_server.py" in log and "Harbour" not in log + broken.text


def test_says_when_a_file_was_altered(serve) -> None:
    def fail(*_):
        raise AlteredError("Not used.")

    answer = now(serve(app("add", now={"score": fail})), kind="score")
    assert (answer.status_code, answer.json()["altered"]) == (422, True)
    assert ask(serve(app("altered")))[-1] == {"type": "failed", "problem": "Not used.", "again": False, "altered": True}


def test_a_slow_question_keeps_its_place_until_it_has_ended(serve) -> None:
    go_on, started = threading.Event(), []

    def slow(*_):
        started.append(1)
        go_on.wait(20)

    url = serve(app("add", now={"score": slow}, patience=0.2))
    one, two, three = (f"org_{letter * 26}" for letter in "ABC")

    def ask_as(org: str) -> int:
        return now(url, kind="score", org=org).status_code

    with ThreadPoolExecutor(QUESTIONS_AT_ONCE) as many:
        # One organisation leaves places for the others, however much it asks
        assert sorted(many.map(ask_as, [one] * 6)) == [503] * 2 + [504] * FOR_ONE_ORGANISATION
        assert list(many.map(ask_as, [two] * 4)) == [504] * 4
    assert (ask_as(three), len(started)) == (503, QUESTIONS_AT_ONCE)
    go_on.set()
    deadline = time.time() + 10
    while now(url, kind="score").status_code == 503:
        assert time.time() < deadline
        time.sleep(0.05)
