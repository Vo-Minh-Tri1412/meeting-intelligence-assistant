# Real clock evidence intake

For primary meetings use the server-relative coordinate and active-window instructions in [Multi-track primary pilot](MULTITRACK_PRIMARY.md). Historical pilot recordings use the reference-relative convention described below.

This component ingests operator-verified source/reference audible-event annotations, fits offset/drift from endpoint events and checks at least3 held-out events. It does not detect real events automatically or establish physical synchronization from text/numerical agreement. No real clock evidence is currently supplied; actual synchronization remains BLOCKED.

Use one complete reference track/epoch as the meeting-time origin: reference sample0 at nominal reference rate defines meeting time0. This is a reference-relative clock, not UTC or proof of absolute SI-rate calibration. Use this same reference track for all source epochs; ingestion rejects mixing references. A reconnect source requires its own hash/event annotations; an incomplete source cannot be declared continuous.

Each source and reference must be complete original WAVs with matching SHA256. Collect>=5 paired **same physical event** observations across the interval: two fitting endpoints and>=3 independently annotated held-out events. Preserve every sample coordinate/rate; record annotation uncertainty in samples for both sources. Operator declares an error budget<=50ms and explicitly attests listening/verification. Numerical fit rejects unordered/mispaired/out-of-range events, hash mismatch, missing attestation and residual+annotation uncertainty above budget. Positive rate_error_ppm means source ticks faster than reference-relative nominal meeting time; no packet receipt timestamp is used.

For co-located devices, a common audible calibration source can provide evidence, accounting for acoustic propagation and uncertain onset annotation. For participants at different locations, **a clap/beep sent through WebRTC is not a simultaneous physical anchor**: network/playout latency, echo cancellation and acoustic paths differ. Do not annotate its reception as shared time. A remote pilot needs independently validated timecode/beacon/capture hardware or another separately validated calibration procedure tying each original sample clock to the same reference. Ordinary wall-clock displays or server Socket.IO arrival do not suffice. If unavailable, preserve all individual outputs and keep merged chronology BLOCKED; this preparation does not fabricate remote clock evidence.

Operator collection steps:

1. Preserve original six WAVs/chunks and hashes; choose the complete reference epoch. Have participants provide real recording consent before capture.
2. Use a waveform annotation tool on originals without resampling/editing. Identify event onset/source sample and matching reference sample; write how onset/propagation/device latency uncertainty was established. Avoid using GT/transcript words to infer exact timing.
3. Spread>=5 independently checked anchors over the interval containing the speech being projected. First/last are fitting events; middle observations are held out. Do not reuse fitted endpoint residual0 as validation.
4. Do not extrapolate beyond outer anchors. Current merger leaves any native crop partly outside this range in unsynchronized_segments. A COMPLETE projection requires evidence covering every relevant crop boundary; don't trim originals or hide rows to force it.
5. Upload one source evidence file per epoch; include a self/reference evidence record to register the reference clock. Files under `synchronization/revision-N.json` record original evidence, operator/time, fit/offset/drift/heldouts/range/uncertainty. Merged revision is separate, and all available versions are in ZIP. Native text/individual JSON remain byte unchanged on disk.

Format template (nulls intentionally not valid evidence; fill only with real annotations):

```json
{
  "track_id": null,
  "reference_track_id": null,
  "method": "SHARED_AUDIBLE_EVENTS",
  "operator_verified_audio": false,
  "notes": null,
  "source_audio_sha256": null,
  "reference_audio_sha256": null,
  "maximum_error_ms": null,
  "events": [
    {"event_id": "first", "source_sample": null, "reference_sample": null, "source_uncertainty_samples": null, "reference_uncertainty_samples": null},
    {"event_id": "heldout-1", "source_sample": null, "reference_sample": null, "source_uncertainty_samples": null, "reference_uncertainty_samples": null},
    {"event_id": "heldout-2", "source_sample": null, "reference_sample": null, "source_uncertainty_samples": null, "reference_uncertainty_samples": null},
    {"event_id": "heldout-3", "source_sample": null, "reference_sample": null, "source_uncertainty_samples": null, "reference_uncertainty_samples": null},
    {"event_id": "last", "source_sample": null, "reference_sample": null, "source_uncertainty_samples": null, "reference_uncertainty_samples": null}
  ]
}
```

`VALIDATED` here records accepted operator evidence and numerical checks within the stated range/uncertainty; it is not independent physical proof of device identity/synchronization. Pilot acceptance still needs listening/evidence review. Tests intentionally use numeric fixtures labelled TECHNICAL, never present those as real audio observations. Cross-track matching/voice identity is not inferred by this interface.
