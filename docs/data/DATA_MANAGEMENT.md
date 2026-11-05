# Shared data and model management

DVC is initialized at repository root for both audio/ASR and intelligence.
Google Drive is the shared object store; it is separate from the application database.
Real data, labels, model bundles and recordings remain outside Git.

## Locations and ownership

| Local path | Contents |
|---|---|
| data/raw/asr/ | ASR corpora or consented audio |
| data/raw/intelligence/ | Text/meeting corpora |
| data/annotations/<team>/ | Annotation versions |
| data/processed/<team>/ | Reproducible prepared data |
| artifacts/<model>/ | Complete model/preprocessing bundles |
| .dvc files beside versioned outputs | Small metadata pointers committed to Git |
| runtime/ | Live application state and recordings, excluded from dataset versioning |

Use distinct output directories and pointer files for independent corpora/models.
Do not DVC-track the whole data directory: fixtures and documentation remain separate.
Do not version a live SQLite file after every application update; export a deliberate snapshot when needed.

## Install and connect

From the repository root:

    uv sync --locked --group data
    uv run --locked --group data python scripts/prepare_data_dirs.py
    uv run --locked --group data dvc version
    uv run --locked --group data python scripts/configure_dvc_drive.py --folder "<folder URL>" --oauth-client-file "<Desktop OAuth JSON path>" --expected-email "<your Google email>"

The shared URL lives in .dvc/config. Client credentials and user tokens stay in ignored
.dvc/config.local and .dvc/tmp/. Every collaborator authorizes its own account and needs explicit
access to the same Drive folder. Google login through another app/connector does not authorize DVC.

See [DVC Google Drive configuration](https://doc.dvc.org/user-guide/data-management/remote-storage/google-drive).
The helper verifies the account and folder write permission before saving the shared configuration.

## Verified shared remote

The configured remote is gdrive, pointing to the team's
[dedicated folder](https://drive.google.com/drive/folders/14R6kkHOmvNQ1ZVZ2FjrZFY21PldDu5-l).
On 2026-10-13, configuration verified the owner account and folder write access.
A fictional payload passed add/push/pull through Google Drive with a fresh local cache.
Module 2 corpora are now registered; see the [dataset registry](INTELLIGENCE_DATASETS.md).
No trained model is registered.
Members need Drive folder access and their own local OAuth authorization.

On 2026-11-06, the full Vietnamese meeting fixture (MP4, automatic subtitles, derived WAV
and receipts) was uploaded and verified by a fresh-cache restore. Its explicit private-team
sharing policy is separate from immutable source receipts and from public redistribution.
See the [meeting recording catalog](MEETING_TEST_RECORDINGS.md) for the targeted pull command.
Other corpora and model pointers retain their existing sharing policies.

To verify local tooling or the authorized Drive transfer:

    uv run --locked --group data python scripts/verify_dvc.py
    uv run --locked --group data python scripts/verify_dvc.py --drive

The Drive check uploads a tiny fictional cache object. The disposable test repository and metadata
are removed locally; the production data paths are not populated with a fake training dataset.

## Register a real dataset when it exists

Example; run only after preparing that output directory:

    uv run --locked --group data dvc add data/raw/intelligence
    uv run --locked --group data dvc push data/raw/intelligence.dvc
    git add data/raw/intelligence.dvc .dvc/config .gitignore
    git commit -m "data: version the intelligence corpus"

Keep origin/license, annotation meaning, preprocessing version and bundle compatibility in
non-sensitive metadata next to the pointer. Do not put real examples or credentials in that metadata.
No invented dataset/model is registered merely to populate version metadata.
Separate corpora can use distinct child directories and adjacent pointer files. Do not track both
a parent directory and one of its children as independent outputs. The Git exclusions allow DVC
metadata files while continuing to exclude their payloads.

After pulling the corresponding Git commit:

    uv run --locked --group data dvc pull

To materialize another committed version, check out its Git revision, then use dvc pull.
Model architecture/training code remains in the owning package and experiments.

## Git boundary

Commit source, documentation, root lockfile, DVC config without secrets, pointer files and reviewed
fictional fixtures. Never commit payloads under raw/annotations/processed/artifacts/runtime.
Run the policy check before publishing:

    uv run python scripts/check_git_data.py

The check enforces path/filename policy; human review still determines whether a fixture is fictional.
Do not use git add --force to bypass exclusions. DVC cache, OAuth tokens and client JSON are ignored.
