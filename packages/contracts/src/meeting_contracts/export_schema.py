"""Generate the shared JSON Schema; it describes shape, not all semantic rules."""

import json

from meeting_contracts.models.transcript import TranscriptSegment


def render_schema() -> str:
    return json.dumps(
        TranscriptSegment.model_json_schema(), ensure_ascii=False, indent=2
    ) + "\n"
