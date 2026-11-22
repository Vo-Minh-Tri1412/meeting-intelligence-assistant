"""Experimental-only S02 partitioning; immutable defaults, disjoint sample ownership."""
from dataclasses import replace
from math import ceil


def partitions(count, rate):
    if type(count) is not int or count <= 0 or rate not in (8000, 16000):
        raise ValueError('Invalid PCM count/rate')
    if count > 120 * rate:
        raise RuntimeError('ASR_BATCH_BLOCKED: finalized VAD crop exceeds120s experimental budget')
    n = ceil(count / (20 * rate))
    return [(i * count // n, (i + 1) * count // n) for i in range(n)]


def split(audio):
    from meeting_audio.vad.pipeline.contracts import VADSegment

    windows = partitions(len(audio.waveform), audio.sample_rate)
    if len(windows) == 1:
        yield 0, audio
        return
    for i, (start, end) in enumerate(windows):
        first = audio.crop_start_sample + start
        last = audio.crop_start_sample + end
        yield (
            i,
            replace(
                audio,
                segment_id=int(audio.segment_id) * 1000 + i,
                segment=VADSegment(first / audio.sample_rate, last / audio.sample_rate),
                crop_start_sample=first,
                crop_end_sample=last,
                crop_start_time_s=first / audio.sample_rate,
                crop_end_time_s=last / audio.sample_rate,
                waveform=audio.waveform[start:end].copy(),
                is_last=audio.is_last and end == len(audio.waveform),
            ),
        )
