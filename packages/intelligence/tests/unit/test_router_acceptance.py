from types import SimpleNamespace

import pytest

from meeting_intelligence.ml.config import TrainConfig
from meeting_intelligence.ml.metrics import acceptance_report, router_metrics, select_thresholds


def test_end_to_end_effort_accounts_for_missed_calls():
    scores = {"loss": 0.0, "call": ([1, 1, 0], [0.4, 0.8, 0.1]),
              "deep": ([1, 0, None], [0.9, 0.1, 0.1])}
    metrics = router_metrics(scores, 0.5, 0.5)
    assert metrics["deep_on_known_eligible"]["recall"] == 1
    assert metrics["deep_end_to_end"]["recall"] == 0
    assert select_thresholds(scores)[0] == 0.4


def test_acceptance_requires_independent_group_and_class_support():
    call = ([0, 1, 1] * 20, [0.1, 0.9, 0.9] * 20)
    deep = ([None, 0, 1] * 20, [0.1, 0.1, 0.9] * 20)
    scores = {"loss": 0.0, "call": call, "deep": deep}
    metrics = dict.fromkeys(("train", "validation", "test"), router_metrics(scores, 0.5, 0.5))
    rows = [SimpleNamespace(call_llm=label, needs_deep=effort, group_id=index // 5)
            for index, (label, effort) in enumerate(zip(call[0], deep[0], strict=True))]
    assert acceptance_report("live-window-v1", rows, metrics)["passed"]
    assert not acceptance_report("anchor-v1", rows, metrics)["passed"]
    assert not acceptance_report("live-window-v1", rows[:-5], metrics)["passed"]


def test_effort_provenance_distinguishes_deepseek_profiles_on_the_same_model():
    fields = dict(data_dir="data/processed/intelligence/fixture", output_dir="artifacts/intelligence/fixture",
                  fast_model="deepseek-flash", deep_model="deepseek-flash", prompt_version="live-proposals-v3")
    with pytest.raises(ValueError, match="must be distinct"):
        TrainConfig(**fields)
    config = TrainConfig(**fields, fast_provider="deepseek", deep_provider="deepseek", fast_effort="none")
    assert config.effort_profile == ["deepseek:deepseek-flash:none", "deepseek:deepseek-flash:high",
                                     "live-proposals-v3"]
    legacy = TrainConfig(**{**fields, "fast_model": "gemini-fast", "deep_model": "gemini-deep"})
    assert legacy.effort_profile == ["gemini-fast", "gemini-deep", "live-proposals-v3"]
