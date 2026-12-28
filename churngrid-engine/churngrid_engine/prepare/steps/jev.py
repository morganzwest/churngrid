import hashlib
import json

import numpy as np
import polars as pl

from churngrid_engine.prepare import windows
from churngrid_engine.prepare.tables import called

from .kind import StepKind, fact

KINDS = {
    "yes_no": (" (share of notes)", {"unit": "share"}),
    "score": (" (average)", {}),
    "choice": ("", {"kind": "category"}),
}


class Jev(StepKind):
    """What Jev said about each note (FR-58). The app asks, because the engine reaches nothing outside, and
    says what it knows by a hash of the note. A note without an answer is left out, and with none left the
    fact is unknown."""

    def wants(self, step, asked):
        return [("text", step.column)]

    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        of, more = KINDS[step.ask]
        same = json.dumps([step.column, step.ask, step.question, _choices(step), step.model, step.days])
        return fact(step, f"{step.table}:jev:{short(same)}", f"{step.name}{of}", step.table, **more)

    def work(self, step, at):
        notes = at.joined(step.table).rows[called("text", step.column)]
        said = _said(notes, at.asked.notes.get(step.id, {}))
        places = at.before(step.table, step.days)
        if step.ask != "choice":
            # The levels of a score are counted from 1
            values = said + (step.ask == "score")
            return windows.mean(places, lambda _, __, row: values[row])

        def share(choice):
            values = np.where(np.isnan(said), np.nan, said == choice)
            return windows.mean(places, lambda _, __, row: values[row])

        choices = np.array(_choices(step), object)
        shares = np.stack([share(choice) for choice in range(len(choices))])
        # The most frequent. Of two that are as frequent it is the one that was named first
        most = np.nan_to_num(shares).argmax(axis=0)
        return pl.Series(np.where(np.isnan(shares[0]), None, choices[most]), dtype=pl.String)

    def title(self, step, asked):
        return step.name

    def why(self, step, seen):
        answers = f" Answers: {', '.join(_choices(step))}." if step.choices else ""
        table = seen.asked.name(step.table).lower()
        return f"{step.question}{answers} Asked of each row in {table}, over the last {step.days} days.", None


def _choices(step):
    return [choice.root for choice in step.choices]


def _said(notes, answers):
    """The answer for each row. Unknown is NaN."""
    found = {note: answers.get(short(note)) for note in notes.drop_nulls().unique()}
    known = {note: float(answer) for note, answer in found.items() if answer is not None}
    if not known:
        return np.full(len(notes), np.nan)
    said = notes.replace_strict(known, default=None, return_dtype=pl.Float64)
    return said.fill_null(np.nan).to_numpy()


def short(text):
    """The app works out the same from the same text."""
    return hashlib.sha256(text.encode()).hexdigest()[:16]
