import importlib.util
from pathlib import Path

import pytest

PATH = Path(__file__).resolve().parents[2] / "evaluation/asr/verify_dataset_and_metrics.py"
spec = importlib.util.spec_from_file_location("asr_metrics", PATH)
metrics = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metrics)


def test_pooled_syllable_wer_and_empty_reference_are_separate():
    references = {"a": {"reference_text": "Xin chào bạn."}, "b": {"reference_text": ""}}
    predictions = {"a": {"text": "xin chào anh"}, "b": {"text": "ảo giác"}}
    result = metrics.evaluate(references, predictions)
    assert result["syllable_wer"] == pytest.approx(1 / 3)
    assert result["empty_reference_samples"] == result["false_speech_on_empty"] == 1
    with pytest.raises(ValueError, match="exactly"):
        metrics.evaluate(references, {"a": predictions["a"]})


def test_normalizer_retains_accents_and_digits_and_cer_is_undefined_for_silence():
    assert metrics.normalize("  THỨ 2, nộp! ") == "thứ 2 nộp"
    result = metrics.evaluate({"a": {"reference_text": ""}}, {"a": {"text": ""}})
    assert result["syllable_wer"] is None and result["cer"] is None
