"""Export the boundary schema or verify its checked-in representation."""

import argparse
from pathlib import Path

from meeting_contracts.export_schema import render_schema

root = Path(__file__).resolve().parents[1]
destination = root / "packages/contracts/generated/json_schema/transcript.schema.json"
parser = argparse.ArgumentParser()
parser.add_argument("--check", action="store_true")
args = parser.parse_args()
expected = render_schema()
if args.check:
    if not destination.exists() or destination.read_text(encoding="utf-8") != expected:
        raise SystemExit("Generated schema is stale. Run scripts/export_contracts.py.")
    print("Shared JSON Schema is up to date.")
else:
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(expected, encoding="utf-8", newline="\n")
    print("Exported transcript JSON Schema.")
