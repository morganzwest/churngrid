import numpy as np

from churngrid_engine.prepare.months import MONTH, add_months, month_of

from .kind import StepKind, fact

# A hundred years. Longer than that is a mistake in the data
LONGEST = 1200


class Renewal(StepKind):
    """The next renewal after each reference date. The stored renewal date is not used, because it gets
    overwritten."""

    def wants(self, step, asked):
        return [("day", asked.map.start), ("number", asked.map.term)]

    def fact(self, step, asked):
        if asked.map.start is None or asked.map.term is None:
            return None
        known = asked.main.taken[0]
        return fact(step, "renewal", "Months to renewal", asked.map.main, unit="months", known_from=known)

    def work(self, step, at):
        start, term = at.start, np.floor(at.number(at.asked.map.term))
        there = ~np.isnan(start) & (term >= 1) & (term <= LONGEST)
        out = np.full(len(at.day), np.nan)
        day, start, term = at.day[there], start[there].astype(np.int64), term[there].astype(np.int64)
        # The last renewal in or before the month of the reference date, or the first one there will be
        times = np.maximum(1, (month_of(day) - month_of(start)) // term)
        renewal = add_months(start, times * term)
        renewal = np.where(renewal <= day, add_months(start, (times + 1) * term), renewal)
        out[there] = (renewal - day) / MONTH
        return out

    def title(self, step, asked):
        return "Months to renewal"

    def why(self, step, seen):
        return (
            "Worked out from the start date and contract length, not from the stored renewal date, "
            "which gets overwritten.",
            None,
        )
