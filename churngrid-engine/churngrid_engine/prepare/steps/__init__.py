"""Every kind of step in a recipe, one file for each."""

from churngrid_service.errors import CannotDoError

from .blanks import Blanks
from .companies import Companies
from .count import Count
from .dates import Dates
from .dedupe import Dedupe
from .join import Joining
from .kind import Step, StepKind
from .late import Late
from .lookup import Lookup
from .mean import Mean
from .outside import NotYet
from .ratio import Ratio
from .renewal import Renewal
from .since import Since
from .spellings import Spellings
from .tenure import Tenure
from .tidy_ids import TidyIds
from .trend import Trend

STEPS: dict[str, StepKind] = {
    "dedupe": Dedupe(),
    "tidy_ids": TidyIds(),
    "dates": Dates(),
    "spellings": Spellings(),
    "blanks": Blanks(),
    "join": Joining(),
    "tenure": Tenure(),
    "renewal": Renewal(),
    "ratio": Ratio(),
    "late": Late(),
    "count": Count(),
    "trend": Trend(),
    "since": Since(),
    "mean": Mean(),
    "lookup": Lookup(),
    "companies": Companies(),
    # Its facts will come from answers that the app adds. Until then it cannot be switched on
    "jev": NotYet(),
}


# They change what the main table and its IDs say, and work nothing out themselves
CLEANING = frozenset({"dedupe", "tidy_ids", "spellings"})


def is_on(step: Step) -> bool:
    if step.on and isinstance(STEPS[step.kind], NotYet):
        raise CannotDoError("Jev is not available yet. Switch its steps off in the recipe.")
    return step.on


__all__ = ["CLEANING", "STEPS", "Step", "StepKind", "is_on"]
