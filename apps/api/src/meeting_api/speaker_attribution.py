"""Deterministic per-track speaker attribution and optional K-speaker acoustic clustering."""

import wave
from pathlib import Path

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage

from meeting_contracts.models.transcript import TranscriptSegment


def assign_single_speaker(
    segments: list[TranscriptSegment],
    speaker_label: str,
) -> list[TranscriptSegment]:
    label = speaker_label.strip() or "Speaker 1"
    return [seg.model_copy(update={"speaker_id": label}) for seg in segments]


def merge_isolated_track_segments(
    meeting_id: str,
    track_outputs: list[tuple[str, int, list[TranscriptSegment]]],
) -> list[TranscriptSegment]:
    """Merge per-microphone ASR segments chronologically with exact speaker_id ground truth."""
    collected: list[tuple[int, int, str, int, str]] = []
    for speaker_id, offset_ms, segments in track_outputs:
        clean_speaker = speaker_id.strip() or "Speaker"
        safe_offset = max(0, int(offset_ms or 0))
        for seg in segments:
            start_ms = seg.start_ms + safe_offset
            end_ms = (seg.end_ms + safe_offset) if seg.end_ms is not None else start_ms
            if end_ms < start_ms:
                end_ms = start_ms
            collected.append((start_ms, end_ms, clean_speaker, seg.revision, seg.text))

    collected.sort(key=lambda item: (item[0], item[1], item[2]))
    merged: list[TranscriptSegment] = []
    for idx, (start_ms, end_ms, speaker_id, revision, text) in enumerate(collected):
        merged.append(
            TranscriptSegment(
                meeting_id=meeting_id,
                segment_id=f"segment-{idx:06d}",
                sequence=idx,
                revision=revision,
                start_ms=start_ms,
                end_ms=end_ms,
                speaker_id=speaker_id,
                text=text,
                is_final=True,
            )
        )
    return merged


def _segment_voice_descriptor(samples: np.ndarray, sample_rate: int) -> np.ndarray:
    """Extract compact pitch/spectral/timbre descriptor for a 16 kHz speech segment."""
    if samples.size < max(320, sample_rate // 10):
        return np.zeros(14, dtype=np.float64)

    # Pre-emphasis + Hann framing (25 ms frame, 10 ms hop)
    emphasized = np.append(samples[0], samples[1:] - 0.97 * samples[:-1])
    frame_len = max(128, int(0.025 * sample_rate))
    hop = max(64, int(0.010 * sample_rate))
    if emphasized.size < frame_len:
        emphasized = np.pad(emphasized, (0, frame_len - emphasized.size))

    count = 1 + max(0, (emphasized.size - frame_len) // hop)
    idx = np.arange(frame_len)[None, :] + (np.arange(count)[:, None] * hop)
    idx = np.clip(idx, 0, emphasized.size - 1)
    frames = emphasized[idx] * np.hanning(frame_len)[None, :]

    # Keep voiced/active frames above 20th energy percentile
    energies = np.mean(frames * frames, axis=1) + 1e-9
    active_mask = energies >= np.percentile(energies, 20)
    voiced = frames[active_mask] if np.any(active_mask) else frames

    spectrum = np.abs(np.fft.rfft(voiced, n=512, axis=1)) + 1e-8
    freqs = np.fft.rfftfreq(512, d=1.0 / sample_rate)

    # 8 log sub-band energies covering fundamental pitch + F1/F2/F3 formants + fricatives
    edges = [80, 180, 320, 550, 950, 1600, 2800, 4500, 7600]
    band_means: list[float] = []
    band_stds: list[float] = []
    total_power = np.sum(spectrum, axis=1, keepdims=True)
    norm_spec = spectrum / total_power
    for lo, hi in zip(edges[:-1], edges[1:]):
        mask = (freqs >= lo) & (freqs < hi)
        band_energy = np.log(np.mean(norm_spec[:, mask], axis=1) + 1e-8)
        band_means.append(float(np.mean(band_energy)))
        if len(band_stds) < 3:
            band_stds.append(float(np.std(band_energy)))

    # Spectral centroid, spread, and zero-crossing rate (strongly correlated with vocal tract & F0)
    centroid = np.sum(norm_spec * freqs[None, :], axis=1)
    spread = np.sqrt(np.sum(norm_spec * ((freqs[None, :] - centroid[:, None]) ** 2), axis=1))
    zcr = np.mean(np.abs(np.diff(np.signbit(voiced), axis=1)), axis=1)

    return np.array(
        [
            *band_means,
            *band_stds,
            float(np.median(centroid)) / 4000.0,
            float(np.median(spread)) / 2500.0,
            float(np.median(zcr)),
        ],
        dtype=np.float64,
    )


def cluster_speakers_from_wav(
    wav_path: Path,
    segments: list[TranscriptSegment],
    expected_speakers: int,
) -> list[TranscriptSegment]:
    """Assign estimated Speaker 1..K labels using acoustic voice clustering when K >= 2."""
    if not segments or expected_speakers <= 0:
        return segments
    if expected_speakers == 1:
        return assign_single_speaker(segments, "Speaker 1")
    if len(segments) == 1:
        return [segments[0].model_copy(update={"speaker_id": "Speaker 1"})]

    n_clusters = min(expected_speakers, len(segments))
    with wave.open(str(wav_path), "rb") as reader:
        rate = reader.getframerate()
        channels = reader.getnchannels()
        total_frames = reader.getnframes()
        descriptors: list[np.ndarray] = []
        for seg in segments:
            start_frame = max(0, min(total_frames, int(seg.start_ms * rate / 1000)))
            end_ms = seg.end_ms if seg.end_ms is not None else seg.start_ms + 1500
            end_frame = max(start_frame, min(total_frames, int(end_ms * rate / 1000)))
            reader.setpos(start_frame)
            raw = reader.readframes(end_frame - start_frame)
            samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
            if channels == 2 and samples.size >= 2:
                samples = samples.reshape(-1, 2).mean(axis=1)
            descriptors.append(_segment_voice_descriptor(samples, rate))

    matrix = np.vstack(descriptors)
    means = np.mean(matrix, axis=0, keepdims=True)
    stds = np.std(matrix, axis=0, keepdims=True)
    stds[stds < 1e-8] = 1.0
    scaled = (matrix - means) / stds
    tree = linkage(scaled, method="ward")
    raw_labels = fcluster(tree, t=n_clusters, criterion="maxclust")

    # Number speakers deterministically in order of first appearance (Speaker 1, Speaker 2, ...)
    remap: dict[int, str] = {}
    output: list[TranscriptSegment] = []
    for seg, cluster_idx in zip(segments, raw_labels):
        key = int(cluster_idx)
        if key not in remap:
            remap[key] = f"Speaker {len(remap) + 1}"
        output.append(seg.model_copy(update={"speaker_id": remap[key]}))
    return output
