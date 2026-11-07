"""Opt-in official WeSpeaker LM ONNX frontend; never downloads or falls back."""

from __future__ import annotations

import hashlib
import importlib
import json
import time
from pathlib import Path

import numpy as np

from meeting_audio.adapters.diarization.embedding_extractors import (
    PretrainedSpeakerEmbeddingExtractor,
)

LM_SHA256 = "7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068"


class LMInitializationError(RuntimeError):
    """Load failures remain explicit to the caller, never spectral inference."""


class WeSpeakerLMExtractor(PretrainedSpeakerEmbeddingExtractor):
    """Official feats[B,T,80]→embs[B,256], CPU with Kaldi fbank and CMN.

    The 1s active floor is a bounded diagnostic minimum, not a claim of optimal
    LM duration. Training uses 600 frames; longer clean speech may work better.
    Existing parent active-frame selection is retained for matched 2s comparison.
    """

    def __init__(self, model_path, *, expected_sha256=LM_SHA256, min_speech_ms=1000, num_threads=2):
        path = Path(model_path).resolve()
        if min_speech_ms < 1000 or not isinstance(num_threads, int) or num_threads < 1:
            raise ValueError("LM requires >=1000ms active speech and positive integer threads")
        if len(expected_sha256) != 64 or any(
            c not in "0123456789abcdefABCDEF" for c in expected_sha256
        ):
            raise ValueError("expected SHA-256 must be full hexadecimal")
        with path.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if digest != expected_sha256.lower():
            raise ValueError("LM weight SHA-256 mismatch")
        started = time.perf_counter()
        try:
            ort = importlib.import_module("onnxruntime")
            self._knf = importlib.import_module("kaldi_native_fbank")
            options = ort.SessionOptions()
            options.intra_op_num_threads = num_threads
            options.inter_op_num_threads = 1
            self._session = ort.InferenceSession(
                str(path), sess_options=options, providers=["CPUExecutionProvider"]
            )
            inputs, outputs = self._session.get_inputs(), self._session.get_outputs()
            if (
                len(inputs) != 1
                or inputs[0].name != "feats"
                or inputs[0].type != "tensor(float)"
                or len(inputs[0].shape) != 3
                or inputs[0].shape[-1] != 80
                or len(outputs) != 1
                or outputs[0].name != "embs"
                or outputs[0].type != "tensor(float)"
                or len(outputs[0].shape) != 2
                or outputs[0].shape[-1] != 256
            ):
                raise ValueError("incompatible official LM ONNX input/output contract")
        except Exception as exc:
            raise LMInitializationError(
                f"LM initialization failed ({type(exc).__name__}): {exc}"
            ) from exc
        self.initialization_seconds = time.perf_counter() - started
        self.model_sha256, self.model_path = digest, path
        self.dimension, self.inference_calls, self.inference_seconds = 256, 0, 0.0
        self.runtime_version = ort.__version__
        self._frontend_config = dict(
            version="wespeaker-kaldi-cmn-v1",
            sample_rate=16000,
            mel_bins=80,
            frame_ms=25,
            hop_ms=10,
            window="hamming",
            dither=0,
            pcm_scale=32768,
            cmn=True,
            energy_gate=0.02,
            min_active_ms=min_speech_ms,
        )
        super().__init__(model_name=path.name, min_speech_ms=min_speech_ms, embed_fn=self._infer)

    @property
    def model_identity(self):
        return hashlib.sha256(
            json.dumps(
                {"weights": self.model_sha256, "frontend": self.frontend_config}, sort_keys=True
            ).encode()
        ).hexdigest()

    @property
    def frontend_config(self):
        return {
            **self._frontend_config,
            "energy_gate": self.energy_threshold,
            "min_active_ms": self.min_speech_ms,
        }

    @property
    def backend_kind(self):
        return "wespeaker_lm_onnx_cpu"

    def features(self, samples, sample_rate):
        if sample_rate != 16000:
            raise ValueError("LM requires explicit mono16kHz input")
        options = self._knf.FbankOptions()
        options.frame_opts.samp_freq = 16000
        options.frame_opts.frame_length_ms = 25
        options.frame_opts.frame_shift_ms = 10
        options.frame_opts.dither = 0
        options.frame_opts.window_type = "hamming"
        options.frame_opts.snip_edges = True
        options.mel_opts.num_bins = 80
        options.use_energy = False
        bank = self._knf.OnlineFbank(options)
        bank.accept_waveform(16000, (np.asarray(samples, dtype=np.float32) * 32768).tolist())
        bank.input_finished()
        if bank.num_frames_ready < 1:
            raise ValueError("insufficient LM feature frames")
        features = np.stack([bank.get_frame(i) for i in range(bank.num_frames_ready)]).astype(
            np.float32
        )
        features -= features.mean(axis=0, keepdims=True)
        if features.shape[1] != 80 or not np.isfinite(features).all():
            raise ValueError("invalid LM frontend features")
        return features

    def _infer(self, samples, sample_rate):
        started = time.perf_counter()
        feats = self.features(samples, sample_rate)
        self.inference_calls += 1  # Actual attempted ONNX compute, including failed run.
        result = np.asarray(self._session.run(["embs"], {"feats": feats[None]})[0])
        self.inference_seconds += time.perf_counter() - started
        if (
            result.shape != (1, 256)
            or not np.isfinite(result).all()
            or np.linalg.norm(result) < 1e-12
        ):
            raise ValueError("invalid LM embedding")
        return result[0].astype(np.float32)  # Existing SpeakerEmbedding L2-normalizes.
