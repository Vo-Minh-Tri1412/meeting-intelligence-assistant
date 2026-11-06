# Missing evidence: minimal data bundle, not another benchmark

No new audio was recorded, requested for immediate upload, synthesized, or sent externally in this campaign. No labels were invented. Existing D1/D2/E1 sources and their limits are preserved.

| Goal | Minimum useful addition | Required labels/evidence | Simplest way to supply later |
|---|---|---|---|
| E2 natural quiet/noise safety | Human review of 5 existing D1 quiet candidates, 3–10s, or 5 permitted naturally quiet clips; adjudicate the existing 4 noise candidates before collecting more | Human yes/no/uncertain speech flag; verbatim transcript for speech; onset/offset plus first/last word intervals; note noise/recording conditions. OTHER text is not automatically certified GT. | Reuse existing quiet recordings/review queue and local D2 player, then fill a small CSV. Gain-derived controls already exist; new recordings are not required if current quiet candidates can be validated. |
| E3 speaker accuracy | 3 clips, 90–180s, 2–3 consenting speakers; A→B→A return turns, rapid changes, one overlap region if available | Human-verified start_s,end_s,speaker_id,overlap/unknown, scoring regions; stable pseudonyms within clip; source SHA, consent/provenance. Do not derive labels from model predictions. | Select three excerpts from one permitted conversation; mark turns in a local player/editor and save CSV/RTTM. Preserve shared source_group_id; excerpts are not independent meetings. |
| E4 meeting-style engine acceptance | 1 unstitched real conversation, 5–10min, at least two speakers; optional second session for confirmation | Verbatim transcript, human speaker-time/overlap labels, last utterance/EOF annotation, source checksum and permission | Reuse an already permitted conversation, or user independently records one consenting two-person conversation locally. No automatic microphone collection or cloud upload. E3 excerpts can come from it. |

Minimal CSV: source_id,source_sha256,start_s,end_s,speaker_id,text,is_overlap,label_status. Label unknown/unintelligible intervals explicitly; overlapping speakers need overlapping rows. Document sample rate, consent/source, excerpt offsets and which regions can be scored. Preserve original media/reference bytes; new review metadata belongs in a new versioned evaluation package.

Before future DER: agree collar (for example 0.25s), whether overlap is scored, valid scoring regions and optimal speaker-ID mapping. Those are proposed scoring decisions, not a DER calculated here. Natural quiet speech plus word-boundary labels is required to certify consonant preservation; clip-level MATCH alone is insufficient.

Data does not solve SP2/native-stream identity mapping, untimed-text dispatch, useful speaker confirmation, audio ingress/remote ACK or refinement closure. These require explicit owner interface/policy decisions; do not mask them by running more inference.
