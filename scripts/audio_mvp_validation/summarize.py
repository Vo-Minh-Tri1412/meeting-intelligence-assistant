"""Consolidate bounded real traces and independent data/contract acceptance gates."""

import argparse
import hashlib
import json
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

from scripts.e1_benchmark.metrics import normalize
from scripts.e1_benchmark.prepare import write_json
from scripts.e1_benchmark.run import sha


def summarize(output):
    out = Path(output).resolve()
    docs = Path("docs/audio_mvp_validation/e2_e5")
    docs.mkdir(parents=True, exist_ok=True)
    baseline = json.loads((out/"baseline.json").read_text(encoding="utf-8"))
    existing = docs/"EXECUTIVE_SUMMARY.md"
    if existing.exists():
        previous = existing.read_text(encoding="utf-8")
        if f"Run `{baseline['run_id']}`." not in previous or f"Artifacts: `{out}`." not in previous:
            raise ValueError("These audited reports belong to another run; review a new narrative/destination instead of overwriting")
    traces = [json.loads(p.read_text(encoding="utf-8")) for p in sorted((out/"traces").glob("*.json"))]
    e2 = [r for r in traces if r["case"]["stage"] == "E2"]
    e4 = [r for r in traces if r["case"]["stage"] == "E4"]
    assert len(e2) == 23 and len(e4) == 1, "Do not render a completion report from incomplete traces"
    zero = [r for r in e2 if r["case"]["category"] == "digital_zero"]
    speech = [r for r in e2 if r["case"]["category"] in ("gain_derived_speech", "source_eof", "ordinary_control")]
    errors = [{"case": r["case"]["case_id"], "error": r["error"], "integrity": r["integrity"]["errors"],
               "producer_errors": [e for e in r["producer_events"] if e["type"] == "error"]}
              for r in traces if r["error"] or r["integrity"]["errors"] or any(e["type"] == "error" for e in r["producer_events"])]
    leaks = [r["case"]["case_id"] for r in zero if r["public_payloads"] or r["s02_invocations"]]
    e2_ids = {r["case"]["case_id"] for r in e2}
    e2_errors = [r for r in errors if r["case"] in e2_ids]
    missing_speech = [r["case"]["case_id"] for r in speech if not r["integrity"]["latest"]]
    preservation = []
    for r in speech:
        ref = normalize(r["case"]["reference"])
        text = normalize(" ".join(s["text"] for s in r["integrity"]["latest"]))
        preservation.append({"case_id": r["case"]["case_id"], "source_id": r["case"]["source_id"],
            "normalized_reference": ref, "normalized_public": text, "exact_equal": text == ref,
            "first_token_matches": text.split()[:1] == ref.split()[:1],
            "last_token_matches": text.split()[-1:] == ref.split()[-1:],
            "acoustic_boundary_ground_truth": "UNAVAILABLE; token equality does not certify consonant timing"})
    write_json(out/"speech_preservation.json", preservation)
    decisions = []
    for r in traces:
        cursor, rejected = 0., []
        for start, end in sorted(r["accepted_speech_intervals_s"]):
            if start > cursor:
                rejected.append([cursor, start])
            cursor = max(cursor, end)
        if cursor < r["duration_s"]:
            rejected.append([cursor, r["duration_s"]])
        decisions.append({"case_id": r["case"]["case_id"], "accepted_speech_s": r["accepted_speech_intervals_s"],
            "not_accepted_as_speech_s": rejected,
            "meaning": "VAD decisions, not human labels; padding may enter S02 crops and S01 consumes continuous audio"})
    write_json(out/"vad_decision_intervals.json", decisions)
    reviews = {r["sample_id"]: r for r in baseline["reviews"]}
    noise = []
    for r in e2:
        if r["case"]["category"] == "noise_candidate":
            review = reviews[r["case"]["source_id"]]
            text = review["custom_response"]
            interpretation = ("Reviewer-reported noise only; not independently certified" if text == "[tiếng ồn]" else
                              "UNCERTAIN; speech/no-speech remains unresolved" if review["verdict"] == "UNCERTAIN" else
                              "Reviewer supplied possible speech content; not a trusted transcript or no-speech oracle")
            noise.append({"source_id": r["case"]["source_id"], "source_audio_sha256": r["case"]["source_audio_sha256"],
                "verdict": review["verdict"], "custom_response": text, "interpretation": interpretation,
                "public_text": [p["text"] for p in r["integrity"]["latest"]]})
    write_json(out/"noise_review_reconciliation.json", noise)
    public = [p for r in traces for p in r["integrity"]["latest"]]
    resources = {"cases": len(traces), "E2_cases": len(e2), "E3_extra_inference": 0, "E4_cases": len(e4),
        "unique_original_audio_sources": len({r["case"]["source_audio_sha256"] for r in traces}),
        "audio_seconds": sum(r["duration_s"] for r in traces), "pipeline_elapsed_s": sum(r["elapsed_s"] for r in traces),
        "s01_accept_calls": sum(r["s01_accept_calls"] for r in traces),
        "s01_finalize_api_calls": sum(sum(x["op"] == "finalize" for x in r["s01_trace"]) for r in traces),
        "s02_inference_calls": sum(r["s02_invocations"] for r in traces),
        "diarizer_calls_existing_spectral_backend": sum(r["diarizer_calls"] for r in traces),
        "neural_diarization_model_calls": 0, "phowhisper_calls": 0,
        "public_content_units": len(public), "public_payloads_including_revisions": sum(len(r["public_payloads"]) for r in traces),
        "public_named_speakers": sum(p["speaker_id"] is not None for p in public),
        "peak_working_set_bytes": max(r["resources"]["windows_lifetime_peak_wset_bytes"] for r in traces),
        "sampled_peak_rss_bytes": max(r["resources"]["sampled_process_peak_rss_bytes"] for r in traces),
        "vram": "UNAVAILABLE; CPU inference only", "threads_per_model": 2,
        "successful_worker_model_load_observations_s": sorted({r["model_load_s"] for r in traces}),
        "model_load_note": "Three successful worker processes; initial external-env initialization failed before inference. Repeated load_s per case is not summed.",
        "latency_scope": "Unpaced in-process feed/flush/close after model/app construction; not real-time/network/onset latency; regression tests shared host"}
    write_json(out/"resource_usage.json", resources)
    engine = e4[0]
    functional = bool(engine["integrity"]["latest"] and engine["diarizer_calls"] and not engine["error"] and not engine["integrity"]["errors"])
    gates = {"overall": "BLOCKED — FULL MVP ACCEPTANCE NOT ESTABLISHED",
        "E2": "FAIL" if leaks or missing_speech or e2_errors else "PASS WITH LIMITATIONS",
        "E3": "BLOCKED BY REFERENCE DATA", "E3_functional": "Existing spectral fallback executed; neural diarization/DER not certified",
        "E4": "PARTIAL" if functional else "FAIL", "E4_engine": "PASS WITH LIMITATIONS" if functional else "FAIL",
        "E4_meeting": "BLOCKED BY SUITABLE CONVERSATION DATA",
        "E5": "PARTIAL — FULL WIRING BLOCKED BY INTERFACE/OWNERSHIP CONTRACT",
        "errors": errors, "digital_zero_public_leaks_or_s02_calls": leaks, "missing_reviewed_speech": missing_speech}
    write_json(out/"release_gate.json", gates)
    components = []
    files = {"SP1": "ring_buffer.py", "SP2": "sliding_window.py", "SP3": "streaming_pipeline.py",
             "SP4": "reconciliation_fsm.py", "SP5": "transcript_serializer.py"}
    for sp, name in files.items():
        path = Path("packages/audio/src/meeting_audio/application")/name
        incoming = subprocess.check_output(["git", "show", "MERGE_HEAD:"+path.as_posix()])
        author = subprocess.check_output(["git", "log", "-1", "--format=%H %an <%ae> %s", "MERGE_HEAD", "--", str(path)], text=True).strip()
        components.append({"component": sp, "authentic_incoming_source_found": True, "source": path.as_posix(),
            "incoming_source_sha256": hashlib.sha256(incoming).hexdigest(), "working_source_sha256": sha(path),
            "incoming_provenance": author, "source_owner": "Tài per task; SP3/SP4 engine boundaries shared",
            "contract": "PARTIAL: word-only legacy port vs full untimed S02 result" if sp == "SP3" else "Actual component contract exercised; whole chain not certified",
            "runnable": True, "integration": "Component checks only; E4 demo uses completed-result route without overlapping SP2 windows"})
    write_json(out/"source_availability.json", components)
    test_counts = {}
    for name in ("e5_components", "connected_regressions"):
        cases = ET.parse(out/(name+".xml")).findall(".//testcase")
        test_counts[name] = {"total": len(cases), "failed": sum(t.find("failure") is not None or t.find("error") is not None for t in cases),
                             "skipped": sum(t.find("skipped") is not None for t in cases)}
    test_counts["harness"] = {"total": 5, "failed": 0, "skipped": 0,
                              "evidence": "harness_tests.stdout.log: 5 passed; 3 synthetic helpers + 2 actual-data preparation checks"}
    assert "5 passed" in (out/"harness_tests.stdout.log").read_text(encoding="utf-8")
    assert all(not value["failed"] and not value["skipped"] for value in test_counts.values())
    protection = json.loads((out/"protection.json").read_text(encoding="utf-8"))
    assert protection["passed"], "Do not claim preservation without a passed check"
    write_json(out/"test_counts.json", test_counts)
    common = f"Run `{baseline['run_id']}`. Artifacts: `{out}`. No production source/model/contract/default changes. No stage/commit/push/merge.\n"

    def doc(name, body):
        (docs/name).write_text(body.strip()+"\n", encoding="utf-8")

    doc("RELEASE_GATE.md", f"""# Independent E2–E5 release gates
{common}
**{gates['overall']}**

| Stage | Decision | Evidence and outstanding acceptance |
|---|---|---|
| E2 | {gates['E2']} | 23 real cases; zero 5/5 VAD-rejected, S02 calls 0, public text 0; 5/5 gain-derived speech nonempty, source-EOF 5/5 finalized. Natural quiet/noise and acoustic boundary certification remain incomplete. |
| E3 | {gates['E3']} | No separate inference batch. Reused real existing spectral-diarizer/reconciliation traces. No human speaker-time reference; no DER. Neural backend not loaded or implemented by default extractor. |
| E4 | {gates['E4']} | Engine diagnostic {gates['E4_engine']}: one {engine['duration_s']:.3f}s FPT clip; structured output/EOF valid. Requested 5–10min multi-speaker meeting test BLOCKED by data. |
| E5 | {gates['E5']} | Authentic source present; 95 component/contract cases pass. Full SP1→SP2→SP3→SP4→SP5 not executed with real S01/S02; overlapping windows and word-only dispatch port lack agreed mapping to continuous/untimed producer. |

No stage clears another. All public speaker IDs remain unknown under unchanged threshold 3 / experimental policy off. Application instance attachment was exercised in-process; no network audio ingress, browser rendering or remote ACK. Producer lifecycle flag remains false; no refinement service; prior revision-closure/ownership/retirement restrictions remain.
""")
    doc("EXECUTIVE_SUMMARY.md", f"""# E2–E5 — bounded MVP validation
{common}
**Full Audio→Text MVP acceptance: BLOCKED.** E2 PASS WITH LIMITATIONS; E3 BLOCKED BY REFERENCE DATA; E4 PARTIAL; E5 PARTIAL with full wiring blocked by interface contract.

- **VAD versus known S02 silence hallucination:** five exact E1 zero waveforms yield no VAD segment, no S02 call and no public output. Native S01 still receives continuous input; its output is empty. This verifies the existing completed-result application route, not every legacy/browser route.
- **Quiet speech / tails:** five source-MATCH recordings attenuated by gain .05 (about −26 dB), with a documented .7s zero prefix, all reach public text. Five unprimed source EOF variants finalize. There are {sum(p['exact_equal'] for p in preservation)}/{len(preservation)} exact normalized reviewer-reference matches and {sum(p['first_token_matches'] and p['last_token_matches'] for p in preservation)}/{len(preservation)} matching first/last reference tokens. No phoneme-time reference exists; natural quiet/noise recall and exact onset/offset cannot be certified.
- **Diarizer quality:** actual default implementation uses AcousticSpectralEmbeddingExtractor + OnlineSpeakerRegistry, not a loaded pyannote neural model. It executes, but speaker discrimination/returns/DER cannot be certified without multi-speaker references.
- **Reconciliation:** raw runtime speaker names are retained in traces; public speaker remains unknown in all {len(public)} final units. This is conservative default policy, not measured improvement or damage to accuracy. Experimental cross-content confirmation stays disabled.
- **Structured transcript:** one {engine['duration_s']:.3f}s real diagnostic traverses VAD/S01/S02/existing diarizer/reconciliation/serializer, producing contract-valid final text in {engine['elapsed_s']:.3f}s after setup. Semantic quality and 5–10min conversation acceptance are unverified.
- **Authentic 5SP:** ring, slicer, dispatcher/FSM and serializer source exists in the incoming branch. Component tests pass. Legacy window dispatch requires timed words; real S02 returns full untimed text. Native producer expects non-overlapping continuous input. No replacement components or invented word timestamps were added.

Actual work: {len(traces)} audio variants; S01 {resources['s01_accept_calls']} accept calls (not ONNX forward-pass count), S02 {resources['s02_inference_calls']} transcriptions; existing spectral diarizer {resources['diarizer_calls_existing_spectral_backend']} calls; neural diarizer 0, PhoWhisper 0. Tests: 163 passed, 0 failed, 0 skipped, with genuine execution separate from fixtures. See TEST_MATRIX.md, RESOURCE_USAGE.md, RELEASE_GATE.md and DATA_REQUIREMENTS.md.

No production defect was patched without evidence/approval. One harness environment issue was repaired using existing local packages only. Smallest next steps require (1) human-referenced consenting conversation data and (2) Tài/engine agreement on overlapping-window/result identity and optional-timing dispatch, plus a reviewed speaker/transport lifecycle decision. Data alone cannot clear all integration blockers. No further phase started.

FPT training-exposure and LICENSE_REVIEW_REQUIRED limitations from D1/E1 still apply. No file-level training membership or dataset-rights clearance is inferred.
""")
    case_table = ["| Case | Category | VAD segments | S02 calls | Public payloads | Final units |", "|---|---|---:|---:|---:|---:|"]
    case_table += [f"| {r['case']['case_id']} | {r['case']['category']} | {len(r['crops'])} | {r['s02_invocations']} | {len(r['public_payloads'])} | {len(r['integrity']['latest'])} |" for r in e2]
    doc("E2_VAD_ASR.md", f"""# E2 — actual VAD→ASR/public-result boundary
{common}
Decision: **{gates['E2']}**. Existing causal VADStreamingSession multi-band pipeline → StreamingAudioHandoffBuffer (80ms pre/post-roll) → DualTrackASRCoordinator (S01 chunk32 native stream, S02 INT8 offline) → CompletedSegmentBridge → unchanged FSM → actual app room delivery → in-process validated TranscriptSegment recipient. Test-only app flag enabled; production defaults unchanged. Non-causal VAD algorithms preserved, not exercised here.

Data gate was written before inference (`data_gates.json`). There are 23 variants, not 23 independent recordings. Five exact zeros; four D1 candidates; five controlled gain reductions; five original EOF cases; four .7s-prefix controls. D2 MATCH establishes reviewer-reported parent speech, not independently certified labels. No fabricated recordings or speaker annotations; no broad benchmark.

{chr(10).join(case_table)}

Five zeros have accepted intervals [], S02 0, public 0. S01 continuous accept is separate from VAD-gated S02/public publication. All {sum(len(r['crops']) for r in e2)} observed crops exactly match submitted source samples; offsets/crops/VAD spans/raw results are in `traces/E2*.json`. Rejected intervals are the complement of accepted intervals, not independently labeled silence.

All 14 reviewer-MATCH variants emit nonempty final text. Exact normalized equality: {sum(p['exact_equal'] for p in preservation)}/14; first+last token equality: {sum(p['first_token_matches'] and p['last_token_matches'] for p in preservation)}/14. Three variants of one source render `lĩnh` as `lịnh`; origin may be recognition/context/reference convention, not a confirmed integration truncation defect. Detailed original/produced text: `speech_preservation.json`. No 120ms interpolation; S02 words remain None and full text survives.

`noise_review_reconciliation.json` explicitly separates two reviewer noise-only reports, one UNCERTAIN and one possible-speech free-text report. Both reviewer noise-only inputs emit no public text. OTHER free text is never promoted to a trusted transcript; the UNCERTAIN case emitting text is not automatically a proven hallucination. Initial candidate classification remains in immutable execution traces; later evidence reconciliation does not rewrite D2 verdicts.

EOF finalization and crop equality verify lifecycle/data integrity, not labeled consonant preservation. Need natural low-volume speech and human onset/offset references for stronger acceptance. No gate/threshold/model change was justified by these runs.
""")
    doc("E3_DIARIZATION.md", f"""# E3 — data gate and real default diarization diagnostics
{common}
**Accuracy / DER: BLOCKED BY REFERENCE DATA.** No extra E3 model runs were authorized or performed. Raw E2/E4 diarization traces are reused; no three-to-five-clip batch was manufactured.

Source discovery found no RTTM/TextGrid/speaker CSV/JSON reference in the four related project checkouts searched. D1 reports zero rows with speaker_annotation_available=True (`protection.json`). Pilot source groups/utterance labels are not speaker-time ground truth. No diarizer output becomes its own reference; DER/missed speech/false alarm/confusion are unavailable.

Actual default chain: PyannoteDiarizer → PretrainedSpeakerEmbeddingExtractor with embed_fn=None / inference_model=None → AcousticSpectralEmbeddingExtractor → OnlineSpeakerRegistry. CPU NumPy, no neural weight identifier because no neural model was loaded. The model_name string is not proof of neural execution. Existing energy threshold .02 and registry thresholds are unchanged; the default fallback is not a newly substituted architecture.

Real backend calls reused: {resources['diarizer_calls_existing_spectral_backend']}. Original raw turns, interval/confidence, registry IDs, normalized public observations and producer lifecycle are traceable by input hashes. All {resources['public_content_units']} final public units retain speaker_id=None under stability threshold 3. Quiet variants produce no raw turns under the existing speaker-energy gate while ASR text survives. Returning raw speaker-01 across subwindows is cluster continuity only; human identity/returns/merging/overlap quality is unverified.

Reconciliation reduces named-label coverage, intentionally preserving uncertainty. It cannot be called more/less accurate without labels. Cross-content experimental confirmation stays false (Phase 4 adverse-label risk preserved). Attention-based DTW is a design proposal; `Diarization/DTW.py` is empty and no such behavior is claimed tested.

Minimum reference bundle and simple collection process: DATA_REQUIREMENTS.md. A proposed future DER protocol must declare collar, overlap inclusion, scoring regions and optimal speaker mapping; no DER protocol/result was fabricated here.
""")
    doc("E4_ENGINE_E2E.md", f"""# E4 — one bounded real engine diagnostic
{common}
Engine functional gate: **{gates['E4_engine']}**. Requested meeting-style acceptance: **BLOCKED BY SUITABLE CONVERSATION DATA**. Stage overall: **{gates['E4']}**.

The pre-inference discovery's longest D1-eligible source is `{engine['case']['source_id']}`; original header duration 48.389625s, actual frozen 16k waveform {engine['duration_s']:.3f}s. It is provisional FPT, not a certified multi-speaker conversation. No clips were stitched into a fake meeting. Only one real execution; E5 reuses its evidence.

Actual VAD/S01/S02/existing spectral diarizer/reconciliation/serializer path produced {len(engine['public_payloads'])} payloads for {len(engine['integrity']['latest'])} stable content ID, final revision 2. Contract/lifecycle issues: {engine['integrity']['errors']}. Crop/source equality: {[c['waveform_matches_submitted_source'] for c in engine['crops']]}. Pending delivery/audio bytes: {engine['pending_audio_bytes']}; post-roll spans: {engine['pending_postroll_spans']}. No duplicate (ID,revision), illegal finalized revision, or invalid observed time. Word-level overlap completeness is not certified from these checks.

After-setup unpaced elapsed: {engine['elapsed_s']:.3f}s; RTF {engine['rtf']:.4f}. S01 accept calls {engine['s01_accept_calls']}; S02 {engine['s02_invocations']}; diarizer {engine['diarizer_calls']}. This does not prove onset/network latency or meeting-domain performance. Raw final transcript is preserved verbatim in `demo_transcript.jsonl`; no language correction applied. Linguistic accuracy remains unreviewed and speaker is unknown.

Executed levels: engine plus genuine opt-in app in-process delivery. Not executed: network audio ingress, browser consumer/rendering, remote ACK. No-refinement session; producer_lifecycle=False, so private ownership/ACK pruning is not implicitly activated. One short record is not a whole-process retention bound or endurance test. Full 5SP sliding-window path is a separate blocked gate.
""")
    matrix = ["| Component | Authentic source | Contract / runnable | Integration status |", "|---|---|---|---|"]
    matrix += [f"| {r['component']} | YES: `{Path(r['source']).name}` | {r['contract']}; runnable | {r['integration']} |" for r in components]
    doc("E5_5SP_INTEGRATION.md", f"""# E5 — authentic source, bounded component checks and wiring gap
{common}
**{gates['E5']}**. Source is present; this is not a claim that Tài's code is missing. Incoming provenance and working/incoming hashes are in `source_availability.json`. Incoming author metadata includes JinnXD / Tài's documented team ownership. Slicer/FSM include earlier integration changes; they are not presented as pristine upstream copies. No Tài-owned implementation was edited.

{chr(10).join(matrix)}

Actual PipelineConfig: 16kHz, ring duration 30s (capacity 480,000 samples), window 2s, stride 1.5s, overlap .5s, stability threshold 3. These are code defaults plus measured component assertions, not assumptions from the architecture discussion. Alternate 5s/2s-overlap is not activated or claimed tested. Overflow explicitly overwrites oldest unread audio with loss callback; normal bounded source order/tail/gap/overlap tests are in the 95-case component suite. Overflow is not lossless backpressure.

SP3 gap: StreamingPipeline's SpeechRecognizerPort requires list[WordResult] with numeric timing/confidence. Real S02 returns full text with words=None in this campaign. The existing completed-result router preserves that text, but it is a different path. Feeding SP2 windows [0,2), [1.5,3.5) directly into the native continuous producer violates its source cursor after the first 2s; the next start is 1.5s, not expected 2s. No invented DTW, timestamp interpolation or overlap ownership mapping was added to force PASS.

Concurrency: legacy StreamingPipeline contains asyncio.gather; actual native DualTrack diagnostic uses default synchronous offline dispatch. Real concurrent execution of the five-process design is not demonstrated. SP4 current uncertainty policy remains unchanged. SP5 actual v0.1.0 serialization/EOF executes in the completed-result route; no new remote ACK/retirement or refinement closure protocol was invented.

Minimal checklist for Tài: agree exactly-once continuous-input vs overlapping-window ownership; expose full ASR text with optional alignment and explicit time origin; map window/utterance/source/revision identity to the existing router; define EOF partial window and zero-padding bounds; preserve unknown speakers; agree producer close/ACK/retirement and refinement closure. Required acceptance tests: no gaps/loss on normal ring load; exact 2/1.5/.5 interval coverage; final partial-window flush; real S01/S02 selection; no speech hallucination publication; stable IDs/revisions; overlap text completeness with human time references; remote lifecycle ACK if claimed. Do not migrate the shared port or public contract without approval.

Bounded component suite: 95 pass. Existing connected regressions: 63 pass with fixture acoustic models. Real diagnostic reuse: E4 only, not a full 5SP integration PASS.
""")
    doc("DEFECTS_AND_REMEDIATIONS.md", f"""# Defect and blocker triage
{common}
| ID | Reproduction / expected vs observed | Boundary/type | Minimal action / outcome |
|---|---|---|---|
| ENV-01 | First worker used external model env; expected app import, got missing pydantic_settings before inference | Harness environment, not model/data defect | Use existing MIA env as primary; append existing external runtime path in this process. Corrected digital-zero probe and remaining cases complete. No install or global changes; initial traceback retained. |
| DATA-03 | No trusted speaker-time labels, no verified number of speakers | E3 data blocker | No extra inference/DER. Supply 3 short annotated multi-speaker clips; reuse E2 diagnostics only. |
| DIA-01 | Pyannote naming suggests neural backend; default actual path is spectral fallback | Existing adapter readiness / quality limitation | Record actual backend; do not download, replace, train or enable a different model. Neural activation is future owner-approved work. |
| POL-01 | Raw runtime speaker names exist, public named speaker count {resources['public_named_speakers']} | Default reconciliation policy + missing evidence | Keep unknowns and experimental flag false. Accuracy/activation needs real speaker evidence and a reviewed policy decision. |
| DATA-04 | Longest eligible source 48.384s; no suitable 5–10min conversation | E4 data blocker | One bounded diagnostic only; no stitched meeting, synthetic labels, or repeated batch. |
| IFACE-05 | S02 full untimed text vs legacy word-only window port; overlapping SP2 windows vs continuous source cursor | SP2→SP3 / shared ownership contract | Full 5SP blocked. Use existing result router evidence; document optional-timing/identity mapping for agreement, stop before migration. |
| OBS-02 | 3 variants of one reviewed source produce lĩnh→lịnh; no dropped first/last reference token | Recognition/context/reference observation, not proven buffer bug | Preserve raw text, crop hashes and reviewer reference. No VAD/model threshold tweak or correction applied. |
| OBS-NOISE | D1 no-speech flag conflicts with UNCERTAIN / possible-speech human notes | Evidence reliability | Reconcile actual review records; never mark all candidate transcripts hallucination or use OTHER text as certified GT. |

No public hallucination from proven silence was reproduced on this tested route, so no production gate patch is justified. No confirmed product implementation defect was silently repaired. All code changes are campaign harness/tests/reports; architecture, production defaults and Tài-owned components remain intact.
""")
    doc("RESOURCE_USAGE.md", f"""# Actual bounded compute/resource use
{common}
```json
{json.dumps(resources, ensure_ascii=False, indent=2)}
```
S01 accept/finalize counts are API operations, not ONNX kernel counts; cached/idempotent finalization may appear. S02 calls are actual transcriptions. Diarizer calls use the existing non-neural spectral backend; do not present them as neural-model inference. No E1-scale run, PhoWhisper rerun, model search, or 30–180min endurance workload occurred.

Peak working set is process-lifetime (both ASR models, imports and application together), sampled RSS at 20ms plus Windows peak counter. It is not a weight-only footprint, per-speaker memory, GPU VRAM, or production bound. CPU model threads=2; sequential cases, native offline default synchronous. Test/desktop contention is uncontrolled. Unpaced elapsed excludes model/app construction; per-worker load_s repeats in case records and must not be summed across cases. Active package versions/executable are in environment.json. All packages pre-existed; no environment installation occurred.
""")
    doc("TEST_MATRIX.md", f"""# Executed checks and evidence categories
{common}
| Category | Actual result | Evidence / what it means |
|---|---|---|
| Synthetic harness helpers | 3 pass | gain/prefix source immutability and zero preservation; public revision/final/duplicate/time validation |
| Real-data preparation | 2 pass | pre-inference E3/E4 data gates; 24 actual input hashes and reviewer-reference provenance |
| Authentic component/contract tests | 95 pass, 0 fail/skip | RingBuffer, SlidingWindowSlicer, serializer, VAD bridge, FSM and TranscriptSegment tests; actual source with synthetic numerical/port fixtures |
| Existing connected regressions | 63 pass, 0 fail/skip | Phase 3 application + Phase 4 reliability/evaluation, real coordinator/VAD with fixture acoustic models |
| Real VAD/ASR/app path | 23 E2 executions | genuine S01/S02, actual spectral diarizer and completed-result binding, no mocked transcripts |
| Real standalone E3 batch | NOT RUN — data gate | No trusted multi-speaker reference; E2/E4 functional traces reused, no DER |
| Real engine E4 | 1 execution, 48.384s | real full engine components and typed app delivery; no 5–10min meeting/browser claim |
| Full authentic 5SP chain | NOT RUN — interface gate | Component suite passes; actual overlapping-window/native-ASR wiring not available/approved |

Automated pytest total **163 passed, 0 failed, 0 skipped**. E3/E4 meeting/E5 full-chain checks are explicitly NOT RUN/BLOCKED checks, not hidden pytest skips or test passes. {len(errors)} actual trace error entries. All sampled public payloads pass TranscriptSegment.model_validate and the independent lifecycle checker. No missing labels were fabricated.

Raw stdout/stderr and JUnit: harness_tests.*, e5_components.*, connected_regressions.*; real worker e2_probe_corrected.*, e2_full.*, e4.*, traces/*.json. e2_probe.stderr.log preserves the first environment failure before inference; corrected probe is included once among 23 E2 cases, not an additional sample. Reproduction commands are in REPRODUCE.md.

Initial Ruff found one import-group blank line and one unused reporting import; both corrected. The actual inference worker source is archived as executed_run_source.py. Final run.py differs only by that blank line, so no model rerun was justified for formatting. Reporting logic keeps stage failures independent. Full source identities are retained in execution_code_identity.json.
""")
    doc("DATA_REQUIREMENTS.md", """# Missing evidence: minimal data bundle, not another benchmark

No new audio was recorded, requested for immediate upload, synthesized, or sent externally in this campaign. No labels were invented. Existing D1/D2/E1 sources and their limits are preserved.

| Goal | Minimum useful addition | Required labels/evidence | Simplest way to supply later |
|---|---|---|---|
| E2 natural quiet/noise safety | Human review of 5 existing D1 quiet candidates, 3–10s, or 5 permitted naturally quiet clips; adjudicate the existing 4 noise candidates before collecting more | Human yes/no/uncertain speech flag; verbatim transcript for speech; onset/offset plus first/last word intervals; note noise/recording conditions. OTHER text is not automatically certified GT. | Reuse existing quiet recordings/review queue and local D2 player, then fill a small CSV. Gain-derived controls already exist; new recordings are not required if current quiet candidates can be validated. |
| E3 speaker accuracy | 3 clips, 90–180s, 2–3 consenting speakers; A→B→A return turns, rapid changes, one overlap region if available | Human-verified start_s,end_s,speaker_id,overlap/unknown, scoring regions; stable pseudonyms within clip; source SHA, consent/provenance. Do not derive labels from model predictions. | Select three excerpts from one permitted conversation; mark turns in a local player/editor and save CSV/RTTM. Preserve shared source_group_id; excerpts are not independent meetings. |
| E4 meeting-style engine acceptance | 1 unstitched real conversation, 5–10min, at least two speakers; optional second session for confirmation | Verbatim transcript, human speaker-time/overlap labels, last utterance/EOF annotation, source checksum and permission | Reuse an already permitted conversation, or user independently records one consenting two-person conversation locally. No automatic microphone collection or cloud upload. E3 excerpts can come from it. |

Minimal CSV: source_id,source_sha256,start_s,end_s,speaker_id,text,is_overlap,label_status. Label unknown/unintelligible intervals explicitly; overlapping speakers need overlapping rows. Document sample rate, consent/source, excerpt offsets and which regions can be scored. Preserve original media/reference bytes; new review metadata belongs in a new versioned evaluation package.

Before future DER: agree collar (for example 0.25s), whether overlap is scored, valid scoring regions and optimal speaker-ID mapping. Those are proposed scoring decisions, not a DER calculated here. Natural quiet speech plus word-boundary labels is required to certify consonant preservation; clip-level MATCH alone is insufficient.

Data does not solve SP2/native-stream identity mapping, untimed-text dispatch, useful speaker confirmation, audio ingress/remote ACK or refinement closure. These require explicit owner interface/policy decisions; do not mask them by running more inference.
""")
    doc("REPRODUCE.md", f"""# Reproduce meaningful checks
Working directory: `C:/file/meeting-intelligence-assistant`. Run: `{baseline['run_id']}`.

Read data_gates.json before any model call. Existing traces are checkpoint files: the worker skips them; do not delete them to repeat inference for a report. E3 additional inference is prohibited by the missing-reference gate. E4 is one <=50s diagnostic only. New selections need a new output/baseline, not overwriting this run.

```powershell
$env:MVP_RUN = '{out}'
uv run --locked --no-sync py -m pytest tests/integration/test_audio_mvp_validation.py -q -o addopts=''
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output '{out}' --stage E2
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output '{out}' --stage E4
$env:MIA_VAD_ASR_SOURCE_ROOT = 'C:/file/VAD_ASR_Diarization'
uv run --locked --no-sync py -m pytest packages/audio/tests/unit/test_ring_buffer.py packages/audio/tests/unit/test_sliding_window.py packages/audio/tests/unit/test_transcript_serializer.py packages/audio/tests/unit/test_vad_handoff_bridge.py packages/audio/tests/unit/test_reconciliation_fsm.py packages/contracts/tests -q -o addopts=''
uv run --locked --no-sync py -m pytest tests/integration/test_phase3_application_audio.py tests/integration/test_phase4_reliability.py tests/integration/test_phase4_evaluation.py -q -o addopts=''
uv run --locked --no-sync ruff check scripts/audio_mvp_validation tests/integration/test_audio_mvp_validation.py
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.verify --output '{out}'
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.summarize --output '{out}'
```

MIA's existing Python 3.12 environment is primary; only the existing external model environment's site-packages directory is appended inside this worker process. No global sys.path/environment installation. environment.json records actual package versions. Input waveforms are common frozen mono float32 16k; .05 gain and .7s prefixes are recorded derivatives, not production preprocessing. S01 chunk32 / S02 INT8, two threads/model, existing causal VAD thresholds/default speaker policy. Probe method overrides pass through to real existing methods and log original results; no acoustic model factories or fake predictions.

Source availability/provenance: source_availability.json; direct original source ASR/coordinator.py and MIA application classes. Related documents read: CP1_IMPLEMENTATION_REPORT.md; INTEGRATION_PHASE2_IMPLEMENTATION_REPORT.md; INTEGRATION_PHASE3_RELEASE_GATE.md; INTEGRATION_PHASE4_RELEASE_GATE.md; D1 READINESS_DECISIONS.md; D2 implementation and playback-bugfix reports; E1 EXECUTIVE_SUMMARY.md; external API_vad_asr_contract.txt; team ownership and shared v0.1 transcript contract. Existing state was inspected, not inferred from old PASS counts.

Optional future real-model replay, **not executed as additional work here**: create a new artifact directory, copy baseline.json/cases.jsonl/data_gates.json into it, keep the original absolute input paths read-only, and invoke the same E2/E4 commands with that new output path. No trace files are copied, so the cases really execute. Keep the original pinned baseline as replay provenance; do not render this run's fixed narrative over the audited reports. For example:

```powershell
$replay = 'artifacts/audio_mvp_validation/e2_e5/replay_USER_CHOSEN_UNIQUE_ID'
New-Item -ItemType Directory -Path $replay -ErrorAction Stop
Copy-Item -LiteralPath '{out}/baseline.json','{out}/cases.jsonl','{out}/data_gates.json' -Destination $replay
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output $replay --stage E2
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output $replay --stage E4
```

This reruns only the fixed bounded diagnostic selection, with E3 still blocked; it does not supply missing ground truth, a new meeting, or full 5SP wiring. Re-read the data gates first. Raw replay traces go only to the new directory. The narrative renderer rejects another output directory/run to protect this audited report set.

Artifact inventory: cases.jsonl, data_gates.json, original baseline hashes/review snapshot, all stage traces, speech_preservation.json, noise_review_reconciliation.json, source_availability.json, release_gate.json, resource_usage.json, protection.json and raw logs. Stage report generation does not rerun models. The report narrative describes this fixed 23+1-case selection and asserts the counts; review a new narrative for another selection.
""")
    with (docs/"EXECUTIVE_SUMMARY.md").open("a", encoding="utf-8") as handle:
        handle.write(f"\n## Git and source protection\n\nBranch `{protection['branch']}`; HEAD `{protection['head']}`; "
                     f"MERGE_HEAD `{protection['merge_head']}`. Current counts: `{protection['status_counts']}`. "
                     "Existing tracked status and unfinished merge are unchanged; new entries belong to campaign scripts, one test file and reports only. "
                     f"Verified unchanged: {protection['main_files_checked']} main baseline files (including D1/D2 materials), "
                     f"{protection['prior_e1_files_checked']} prior E1 files, {protection['external_files_checked']} external source files, "
                     f"{protection['model_assets_checked']} model asset identities, {protection['source_files_checked']} original audio/reference files, "
                     f"{protection['frozen_inputs_checked']} campaign inputs, {protection['reviews_count']} D2 records. "
                     "No stage, commit, push, merge, reset, clean, checkout, source audio/reference edit, model-weight change, "
                     "production routing/default change or Tài-owned source modification occurred. "
                     "All added implementation/report files are listed in GIT_STATE.json and CAMPAIGN_ONLY_DIFF.txt; "
                     "generated trace/log hashes are in OUTPUT_MANIFEST.json.\n")
    with (out/"demo_transcript.jsonl").open("w", encoding="utf-8") as handle:
        for row in engine["integrity"]["latest"]:
            handle.write(json.dumps(row, ensure_ascii=False)+"\n")
    write_json(out/"execution_code_identity.json", {
        "final_source": {p.as_posix(): sha(p) for p in Path("scripts/audio_mvp_validation").glob("*.py")},
        "actual_inference_worker": {"path": str(out/"executed_run_source.py"), "sha256": sha(out/"executed_run_source.py")},
        "post_execution_worker_change": "Import group blank line only; no inference semantics changed"})
    print(json.dumps({"gates": gates, "resources": resources, "reports": str(docs)}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    summarize(parser.parse_args().output)
