import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/fetch_meeting_recording.py"
spec = importlib.util.spec_from_file_location("meeting_recording_policy", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_private_push_is_opt_in_and_requires_a_scoped_authorization():
    assert module.private_drive_policy({}) is None
    assert module.private_drive_policy({"enabled": False}) is None
    assert module.private_drive_policy({"enabled": True, "scope": "team-private", "remote": "gdrive",
                                        "authorization": "owner request"}) == "gdrive"


@pytest.mark.parametrize("override", [
    {"remote": "another-drive", "scope": "team-private", "authorization": "owner request"},
    {"remote": "gdrive", "scope": "public", "authorization": "owner request"},
    {"remote": "gdrive", "scope": "team-private"},
])
def test_general_or_unapproved_sharing_is_rejected(override):
    with pytest.raises(ValueError, match="explicit authorization"):
        module.private_drive_policy({"enabled": True, **override})
