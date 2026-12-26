"""Reads one file from storage and writes another, as a job would. Run by the TypeScript storage test."""

import json
import sys

from churngrid_contract.models import FilePass

from churngrid_service.files import fetch, send

source, target = (FilePass.model_validate_json(json.dumps(given)) for given in json.load(sys.stdin))
with fetch(source, most=10_000_000) as whole:
    print(json.dumps(send(target, iter(lambda: whole.read(50_000), b""))))
