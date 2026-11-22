# Phase 3.1 readiness

Decision **REVISE for a real pilot, ready for experimental code review with both flags OFF**.

| Gate | Evidence and decision |
| --- | --- |
| CAPTURE READY | Technical pass. Six actual Chromium contexts with fake audio, separate fixture sessions and real AudioWorklet, five connected peers each. Chrome permission grant and deny policies exercised. A reload created a new epoch and kept the interrupted one incomplete. One owner End queued one job. Another participant's End and raw audio access were rejected. Physical mic path remains unverified. |
| AUDIO EXPORT READY | Technical pass. Owner ZIP returned HTTP 200 even with injected ASR failure. Six complete WAV files plus an explicitly incomplete prior epoch in the browser test. Native export audit checks original PCM equality, ZIP CRC, artifact hashes and ZIP-root links. |
| INDIVIDUAL ASR READY | Technical pass within supported capture rates and crop budget. Six actual native S02 JSON/TXT pairs. Separately, an injected finalized 42-second VAD contract reached native S02 in three 14-second calls with all 672,000 samples accounted for. This verifies adapter behavior and native limits. Boundary-word quality and VAD detection on real continuous speech remain unverified. |
| SYNCHRONIZATION READY | BLOCKED for real devices. Owner-only intake checks audio hashes, event order, two endpoints and three held-out markers. It stores offset, drift, uncertainty and the validated range by epoch. HTTP integration tested with technical events. |
| MERGED TRANSCRIPT READY | BLOCKED for a real chronology. Tested revision generation and overlapping rows under technical clocks. Without real validated clocks, merged export retains native rows and source references with null meeting times. |
| SIX-BROWSER PILOT READY | Local browser workflow passed with fixture sessions and fake devices. Six consenting physical inputs, real application accounts, cross-network HTTPS/TURN and calibration evidence are outstanding. |
| GITHUB INTEGRATION READY | Local experimental integration commit based on fetched origin/main 6e47090. Main and remotes are untouched. Production readiness depends on the real-pilot gates. |

The Phase 3 ZIP audit found 795 unresolved reference occurrences, including repeated references to original WAVs and chunks. The Phase 3.1 six-track native export passed with 1,678 reference occurrences opened and zero unresolved. JSON and JSONL use ZIP-root relative paths. ZIP projection leaves on-disk originals, frozen manifest and native rows unchanged. The capture manifest reports job QUEUED as of finalization. The processing report reflects the current job. COMPLETE in that report refers to per-track ASR.

The worker partitions finalized VAD crops above 20 seconds, up to a 120-second parent budget, into balanced disjoint ranges. It records parent crop, window index, original/derived sample range, input hash and raw S02 result. A partial failure retains committed window rows, with failed or blocked per-track status. Longer parents are explicitly blocked. The experiment uses the existing VAD/S01/S02 configuration and unchanged INT8 weights and greedy decoding. Supported-rate limitations are listed in the setup guide.

## Integration audit and verification

Phase history is 82a07e1 (Phase 1) → 1d7ce30 (Phase 2) → 04f5ec2 → 48cda04 (Phase 3). Earlier application worktree remains dirty with 126 status entries. Phase 1 retains one modified readiness document. Phase 2, Phase 3, G5 and the older main worktree were clean at audit. Phase 3.1 work is in separate worktrees.

G5 is bc0f1bf. G6 is 8350f46 and is an ancestor of origin/main 6e47090, 20 commits behind it at audit. The integration commit adds the isolated pilot routes, opt-in room, capture worklet, clock-only remerge, bounded worker and tests. It keeps the current-main application and frozen audio/model implementation. It excludes earlier snapshot evidence, source recordings, local browser profiles, native outputs, ZIPs and secrets.

Current-main integration verification ran 135 Node tests and 69 targeted Python tests, plus a Vite build with pilot enabled. An initial test invocation imported older editable packages from the reused environment. Explicit checkout source paths resolved this and collection passed. npm ci installed dependencies already in current main's lockfile in the new integration worktree. Six-browser test ran against the integration checkout. Original application files and baseline hashes checked against the existing protection ledger had 654 unique files and zero mismatches. No microphone consent was asserted for real people during this work.

Documents consulted include Phase 3 CAPTURE_CONTRACT, ARCHITECTURE_IMPLEMENTATION and INTEGRATION_READINESS, Phase 2 SYNC_REPORT and the Phase 1/2/3 Git history. See PILOT_SETUP for exact commands, inspection and recovery and SYNC_EVIDENCE for the annotation format and validation policy.
