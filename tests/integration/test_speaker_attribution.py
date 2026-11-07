"""Verify isolated per-speaker track merging and K-speaker acoustic voice clustering."""

import json
import wave

import numpy as np

from meeting_api.media_job import atomic_json, process_job
from meeting_api.orchestration.audio_analysis import AudioAnalysisService
from meeting_api.speaker_attribution import cluster_speakers_from_wav, merge_isolated_track_segments
from meeting_contracts.models.transcript import TranscriptSegment


def _seg(meeting_id: str, idx: int, start_ms: int, end_ms: int, text: str) -> TranscriptSegment:
    return TranscriptSegment(
        meeting_id=meeting_id,
        segment_id=f"segment-{idx:06d}",
        sequence=idx,
        revision=1,
        start_ms=start_ms,
        end_ms=end_ms,
        speaker_id=None,
        text=text,
        is_final=True,
    )


def test_isolated_tracks_merge_chronologically_with_exact_speaker_ids_and_offsets(tmp_path):
    (tmp_path / "source.webm").write_bytes(b"master")
    (tmp_path / "spk_0.webm").write_bytes(b"tri-mic")
    (tmp_path / "spk_1.webm").write_bytes(b"quan-mic")
    atomic_json(
        tmp_path / "request.json",
        {
            "sourceFile": "source.webm",
            "title": "Sprint Planning",
            "invokeLlm": False,
            "profile": "fast",
            "participants": ["tri@hcmus.edu.vn", "quan@hcmus.edu.vn"],
            "speakerTracks": [
                {"file": "spk_0.webm", "speakerId": "tri@hcmus.edu.vn", "offsetMs": 0},
                {"file": "spk_1.webm", "speakerId": "quan@hcmus.edu.vn", "offsetMs": 2500},
            ],
        },
    )

    def fake_prepare(src, dst, _settings):
        dst.write_bytes(b"wav")
        return {"durationSec": 12.0, "kind": "video"}

    def fake_track_transcriber(wav_path, session_id, settings=None):
        if session_id.endswith("-spk-0"):
            return [
                _seg(session_id, 0, 0, 2000, "Let us review the project tasks."),
                _seg(session_id, 1, 6000, 8000, "Great, Friday 2 PM works."),
            ]
        return [_seg(session_id, 0, 500, 2200, "I will take the ASR benchmark.")]

    process_job(
        tmp_path,
        prepare=fake_prepare,
        playback_preparer=lambda *_: None,
        track_transcriber=fake_track_transcriber,
        service_factory=AudioAnalysisService,
    )
    result = json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))
    assert result["speaker_attribution_mode"] == "isolated_tracks"
    assert result["expected_speakers"] == 2
    speakers = [item["speaker_id"] for item in result["transcripts"]]
    starts = [item["start_ms"] for item in result["transcripts"]]
    assert speakers == ["tri@hcmus.edu.vn", "quan@hcmus.edu.vn", "tri@hcmus.edu.vn"]
    assert starts == [0, 3000, 6000]


def test_acoustic_clustering_separates_distinct_voices_when_expected_speakers_given(tmp_path):
    rate = 16000
    t = np.linspace(0, 1.0, rate, endpoint=False)
    # Voice A: low F0 + low formants; Voice B: higher F0 + bright upper harmonics
    voice_a = 0.45 * np.sin(2 * np.pi * 130 * t) + 0.25 * np.sin(2 * np.pi * 390 * t)
    voice_b = 0.45 * np.sin(2 * np.pi * 290 * t) + 0.35 * np.sin(2 * np.pi * 2100 * t)
    full = np.concatenate([voice_a, voice_b, voice_a, voice_b])
    pcm = np.clip(full * 32767, -32768, 32767).astype("<i2")

    wav_file = tmp_path / "two_speakers.wav"
    with wave.open(str(wav_file), "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(rate)
        writer.writeframes(pcm.tobytes())

    segs = [
        _seg("m", 0, 0, 1000, "Turn 1"),
        _seg("m", 1, 1000, 2000, "Turn 2"),
        _seg("m", 2, 2000, 3000, "Turn 3"),
        _seg("m", 3, 3000, 4000, "Turn 4"),
    ]
    clustered = cluster_speakers_from_wav(wav_file, segs, expected_speakers=2)
    labels = [s.speaker_id for s in clustered]
    assert labels == [
        "Speaker 1",
        "Speaker 2",
        "Speaker 1",
        "Speaker 2",
    ]

    merged_solo = merge_isolated_track_segments("m", [("solo@test", 0, segs[:1])])
    assert merged_solo[0].speaker_id == "solo@test"
