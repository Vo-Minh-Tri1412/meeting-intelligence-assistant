# Module 2 dataset registry

Acquisition configuration: `configs/datasets.toml`. Public metadata and receipt hashes:
`intelligence_catalog.json`. Actual text and labels live under ignored data paths, tracked
by adjacent `.dvc` pointers. No real examples belong in Git.

| ID | Acquired payload | Sharing/use policy |
|---|---|---|
| `massive_vi` | MASSIVE 1.1, Vietnamese only; 16,521 utterances | CC-BY-4.0; attribution required; shared remote allowed |
| `phoatis` | Original PhoATIS; 5,871 utterances in each of two tokenizations | Research/education only, no redistribution; local DVC only |
| `phoatis_disfluency` | 5,871 disfluent utterances in each of two tokenizations | Research/education only, no redistribution; local DVC only |
| `synthetic_meeting_to_task` | 86 complete cases, transcripts and reference outputs | Publisher license unspecified; owner-authorized local annotation/training export through `configs/annotation.toml`; remote push disabled |
| `qmsum` | 232 English meetings, original train/val/test splits | Pinned author repository, references excluded from model context; local DVC only |
| `seadialogues` | 1,000 Vietnamese scenario families / 4,000 synthetic multi-turn variants | CC-BY-SA-4.0; family-level splits; local DVC only |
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

## Candidates and reviewed labels

```powershell
uv run --locked --group data python scripts/prepare_router_data.py
```

This creates separate DVC-managed candidate directories under
`data/annotations/intelligence/router_candidates/` for the three research-eligible sources.
Existing directories are never overwritten. Only syllable-level PhoATIS is exported, so
word-level variants are not counted twice. Fluent/disfluent rows share source-family groups.

Candidate `call_llm`/`needs_deep` labels are null and `reviewed=false`. Original intent/slot/
disfluency tags remain in `source_labels` for review; they are never input features. Synthetic
cases enter the local [annotation studio](../../apps/labeler/README.md) under the owner's
explicit private-use policy. This does not rewrite publisher-license metadata or permit
remote redistribution. Complexity codes are not measured router effort labels.

Review selected rows into a separate JSONL under
`data/annotations/intelligence/router_reviewed/`. Keep candidates immutable. Version reviewed
files with local-only DVC outputs (`push: false`) when they contain restricted source text.
The label policy is in `packages/intelligence/docs/ml/README.md`.

When labels are ready:

```powershell
uv run --locked --group data python scripts/prepare_router_data.py --reviewed data/annotations/intelligence/router_reviewed/records.jsonl
```

Preparation rejects unreviewed/unapproved data, duplicate IDs, group/text leakage across
splits, invalid effort labels, incomplete splits and training targets missing either class.
It writes split files plus a manifest linking their hashes to reviewed data, source receipts,
registry and label policy. Its DVC output retains the strictest source sharing restriction.
This command does not train. No reviewed labels or trained weights are fabricated by setup.

## Contextual annotation studio

The [local visual IDE](../../apps/labeler/README.md) indexes whole conversations from
meeting-to-task, QMSum and Vietnamese SEADialogues. Select an end-of-span anchor and label
`non / fast / deep`. Human/AI origins are distinct; human edits or confirmations change the
current origin to Human while append-only history retains the original AI suggestion.

Raw references, complete conversations and local labels remain separate. SQLite is mutable
runtime state; only deliberate immutable exports are DVC-tracked with `push: false`.
AI prompts and router exports include only the prefix available at the selected anchor.
