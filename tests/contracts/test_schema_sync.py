"""A consumer must not receive a schema that differs from the Python contract."""

from pathlib import Path

from meeting_contracts.export_schema import render_schema


def test_checked_in_schema_matches_source_contract():
    root = Path(__file__).resolve().parents[2]
    schema = root / "packages/contracts/generated/json_schema/transcript.schema.json"
    assert schema.read_text(encoding="utf-8") == render_schema()
