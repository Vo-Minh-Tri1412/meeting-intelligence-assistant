"""Configure a shared Drive remote; keep OAuth credentials in local DVC files."""

import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlparse

from dvc.config import Config
from pydrive2.auth import GoogleAuth


def folder_id(value: str) -> str:
    if value.startswith("https://"):
        parsed = urlparse(value)
        if parsed.hostname != "drive.google.com":
            raise ValueError("Expected a drive.google.com folder URL.")
        match = re.fullmatch(r"/drive/folders/([A-Za-z0-9_-]+)", parsed.path.rstrip("/"))
        if not match:
            raise ValueError("Expected a Google Drive folder URL.")
        return match.group(1)
    if not re.fullmatch(r"[A-Za-z0-9_-]{10,}", value):
        raise ValueError("Invalid Google Drive folder ID.")
    return value


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", required=True, help="Dedicated folder URL or ID")
    parser.add_argument("--oauth-client-file", required=True, type=Path)
    parser.add_argument("--expected-email", required=True, help="Expected signed-in Google account")
    args = parser.parse_args()
    identifier = folder_id(args.folder)
    client_file = args.oauth_client_file.expanduser().resolve(strict=True)
    client = json.loads(client_file.read_text(encoding="utf-8-sig")).get("installed")
    if not client or not client.get("client_id") or not client.get("client_secret"):
        parser.error("Use the downloaded JSON for an OAuth Desktop app.")

    root = Path(__file__).resolve().parents[1]
    if not (root / ".dvc").is_dir():
        parser.error("Initialize DVC at the repository root first.")
    credentials_file = root / ".dvc" / "tmp" / "gdrive-user-credentials.json"
    credentials_file.parent.mkdir(parents=True, exist_ok=True)
    auth = GoogleAuth(settings={
        "client_config_backend": "file",
        "client_config_file": str(client_file),
        "save_credentials": True,
        "save_credentials_backend": "file",
        "save_credentials_file": str(credentials_file),
        "get_refresh_token": True,
        "oauth_scope": ["https://www.googleapis.com/auth/drive"],
    })
    if credentials_file.exists():
        auth.LoadCredentialsFile(str(credentials_file))
    if auth.credentials is None:
        print("Sign in to the expected Google account in the browser.", flush=True)
        auth.LocalWebserverAuth(port_numbers=[8080, 8090, 8100])
    elif auth.access_token_expired:
        auth.Refresh()
    # Refresh renews credentials but does not construct GoogleAuth.service.
    auth.Authorize()
    auth.SaveCredentialsFile(str(credentials_file))

    account = auth.service.about().get(fields="user(emailAddress)").execute()
    email = account["user"]["emailAddress"]
    if email.casefold() != args.expected_email.casefold():
        raise SystemExit(f"Wrong Google account: {email}. Remote configuration was not changed.")
    folder = auth.service.files().get(
        fileId=identifier,
        supportsAllDrives=True,
        fields="id,title,mimeType,capabilities(canAddChildren)",
    ).execute()
    if folder["mimeType"] != "application/vnd.google-apps.folder":
        raise SystemExit("The selected Drive item is not a folder.")
    if not folder.get("capabilities", {}).get("canAddChildren", False):
        raise SystemExit("The signed-in account cannot write to this folder.")

    config = Config(str(root / ".dvc"))
    with config.edit(level="repo") as shared:
        shared.setdefault("core", {})["remote"] = "gdrive"
        shared["core"]["analytics"] = "false"
        shared.setdefault("remote", {}).setdefault("gdrive", {})["url"] = f"gdrive://{identifier}"
    with config.edit(level="local") as local:
        remote = local.setdefault("remote", {}).setdefault("gdrive", {})
        remote["gdrive_client_id"] = client["client_id"]
        remote["gdrive_client_secret"] = client["client_secret"]
        remote["gdrive_user_credentials_file"] = str(credentials_file)
    print(f"Verified Drive account: {email}")
    print(f"Verified writable folder: {folder['title']}")
    print("Shared gdrive remote configured; OAuth credentials remain local.")


if __name__ == "__main__":
    main()
