"""Reads messages and writes them back, one JSON line each. For the test in packages/contract."""

import sys

from . import models


def main() -> None:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    for line in sys.stdin:
        name, _, body = line.rstrip("\n").partition(" ")
        print(getattr(models, name).model_validate_json(body).to_json())


if __name__ == "__main__":
    main()
