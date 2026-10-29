# Module 2 dataset registry

Acquisition configuration: `configs/datasets.toml`. Public metadata and receipt hashes:
`intelligence_catalog.json`. Actual text and labels live under ignored data paths, tracked
by adjacent `.dvc` pointers. No real examples belong in Git.

| ID | Acquired payload | Sharing/use policy |
|---|---|---|
| `massive_vi` | MASSIVE 1.1, Vietnamese only; 16,521 utterances | CC-BY-4.0; attribution required; shared remote allowed |
| `phoatis` | Original PhoATIS; 5,871 utterances in each of two tokenizations | Research/education only, no redistribution; local DVC only |
| `phoatis_disfluency` | 5,871 disfluent utterances in each of two tokenizations | Research/education only, no redistribution; local DVC only |
| `synthetic_meeting_to_task` | 86 complete cases, transcripts and reference outputs | License unspecified; quarantined, training/upload disabled |
| `viwoz` | Not acquired: no authoritative artifact URL verified | Paper existence does not imply a verified downloadable dataset |

Upstream READMEs/licenses are retained. GitHub and Hugging Face revisions are pinned to full
commit IDs. MASSIVE's archive also has a pinned SHA-256. The downloader extracts selected
files safely and never executes upstream code or clones embedded Git repositories.

## Acquire and verify

Run from the repository root:

```powershell
uv sync --locked --group data
uv run --locked --group data python scripts/fetch_intelligence_data.py
uv run --locked --group data python scripts/fetch_intelligence_data.py --verify
```

Each raw directory has a deterministic `receipt.json`: source/version, license policy,
statistics and SHA-256 for every upstream file. Verification catches changed/missing/extra
files and refuses changed registry definitions inside an existing data version. Use new
versioned targets for source updates. Temporary downloads are not scattered outside data.

Raw pointers are `data/raw/intelligence/{massive_vi_1_1,phoatis,phoatis_disfluency,synthetic_meeting_to_task}.dvc`.
Restricted/quarantined outputs set `push: false`, so a plain `dvc push` does not upload them.
Each collaborator obtains restricted corpora from the original publisher; do not remove
these flags to work around absent remote data. Automated policy tests check them.

Only redistribution-allowed data can be pushed:

```powershell
uv run --locked --group data python scripts/fetch_intelligence_data.py --verify --push
uv run --locked --group data dvc push data/annotations/intelligence/router_candidates/massive_vi.dvc
uv run --locked --group data dvc status
```

Drive authorization is separate from Gemini. `invalid_grant` requires renewing local Drive
OAuth before retrying the push. Local tracking/integrity checks remain usable. On Windows,
a read-only site cache can use a writable `core.site_cache_dir` in `.dvc/config.local`.
Credentials and machine-specific cache paths never belong in shared `.dvc/config`.
