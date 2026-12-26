"""Looks for the engine's methods in churngrid-app, which may be public one day (D22, R14).

The list lives here and not there, because the list itself would give them away.
"""

import re
import subprocess
import sys
from pathlib import Path

PRIVATE = {
    "point-in-time preparation": r"point[- _]in[- _]time|reference[- _]dates?\b.{0,40}\bcut[- ]?off",
    "test split and gap": r"\bembargo\b|\bpurged?\b.{0,20}\bfold|time[- _]split",
    "calibration": r"\bplatt\b|\bisotonic\b|\bcalibrat",
    "rare outcome weighting": r"class[- _]weight|scale_pos_weight",
    "methods": r"\bxgboost\b|\bgradient[- ]boost|\brandom[- ]forest|\blogistic\b",
    "reasons": r"\bshap(ley)?\b",
    "timing": r"\bhazard\b|\bsurvival\b",
    "did it work": r"\blandmark\b|nearest[- ]neighbou?r|\bpropensity\b",
    "leak checks": r"\bleak(age)?[- _](check|test|detect)",
    "drift": r"population stability|\bpsi\b",
}
# The basic engine is allowed one simple, well-known method, and lock files name packages
SKIP = re.compile(r"^(python/basic-engine/|pnpm-lock\.yaml|.*uv\.lock)")


def main(app: Path) -> int:
    listed = subprocess.run(  # noqa: S603
        ["git", "-C", str(app), "ls-files", "-co", "--exclude-standard"],  # noqa: S607
        capture_output=True,
        text=True,
        check=True,
    )
    found = 0
    for name in listed.stdout.splitlines():
        path = app / name
        if SKIP.match(name) or not path.is_file():
            continue
        for number, line in enumerate(path.read_text("utf-8", errors="ignore").splitlines(), 1):
            for what, pattern in PRIVATE.items():
                if re.search(pattern, line, re.IGNORECASE):
                    print(f"{name}:{number} mentions {what}: {line.strip()[:100]}")
                    found += 1
    print(f"{found} private details found in {app.name}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "../churngrid-app").resolve()))
