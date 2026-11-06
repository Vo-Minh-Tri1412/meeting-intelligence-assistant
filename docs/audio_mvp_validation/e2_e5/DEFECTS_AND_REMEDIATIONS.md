# Defect and blocker triage
Run `20261106T122751Z`. Artifacts: `C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z`. No production source/model/contract/default changes. No stage/commit/push/merge.

| ID | Reproduction / expected vs observed | Boundary/type | Minimal action / outcome |
|---|---|---|---|
| ENV-01 | First worker used external model env; expected app import, got missing pydantic_settings before inference | Harness environment, not model/data defect | Use existing MIA env as primary; append existing external runtime path in this process. Corrected digital-zero probe and remaining cases complete. No install or global changes; initial traceback retained. |
| DATA-03 | No trusted speaker-time labels, no verified number of speakers | E3 data blocker | No extra inference/DER. Supply 3 short annotated multi-speaker clips; reuse E2 diagnostics only. |
| DIA-01 | Pyannote naming suggests neural backend; default actual path is spectral fallback | Existing adapter readiness / quality limitation | Record actual backend; do not download, replace, train or enable a different model. Neural activation is future owner-approved work. |
| POL-01 | Raw runtime speaker names exist, public named speaker count 0 | Default reconciliation policy + missing evidence | Keep unknowns and experimental flag false. Accuracy/activation needs real speaker evidence and a reviewed policy decision. |
| DATA-04 | Longest eligible source 48.384s; no suitable 5–10min conversation | E4 data blocker | One bounded diagnostic only; no stitched meeting, synthetic labels, or repeated batch. |
| IFACE-05 | S02 full untimed text vs legacy word-only window port; overlapping SP2 windows vs continuous source cursor | SP2→SP3 / shared ownership contract | Full 5SP blocked. Use existing result router evidence; document optional-timing/identity mapping for agreement, stop before migration. |
| OBS-02 | 3 variants of one reviewed source produce lĩnh→lịnh; no dropped first/last reference token | Recognition/context/reference observation, not proven buffer bug | Preserve raw text, crop hashes and reviewer reference. No VAD/model threshold tweak or correction applied. |
| OBS-NOISE | D1 no-speech flag conflicts with UNCERTAIN / possible-speech human notes | Evidence reliability | Reconcile actual review records; never mark all candidate transcripts hallucination or use OTHER text as certified GT. |

No public hallucination from proven silence was reproduced on this tested route, so no production gate patch is justified. No confirmed product implementation defect was silently repaired. All code changes are campaign harness/tests/reports; architecture, production defaults and Tài-owned components remain intact.
