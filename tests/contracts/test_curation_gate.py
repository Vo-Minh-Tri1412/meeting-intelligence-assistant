"""Fictional tests for curation schema, PII pre-flight, cross-source dedup, budget, and Gate."""

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings
from meeting_labeler.curation.dedup import CrossSourceDeduplicator
from meeting_labeler.curation.gate import (
    RawConversationInput,
    RawTurnInput,
    curate_candidates,
    validate_curated_record_gate,
)
from meeting_labeler.curation.judge import (
    BudgetExhaustedError,
    GeminiSourceJudge,
    JudgeCache,
    RunBudgetGuard,
    compute_judge_cache_key,
)
from meeting_labeler.curation.pii import (
    normalize_and_redact_turn,
    scan_outbound_pii_risk,
    verify_allowed_transforms,
)
from meeting_labeler.curation.schema import (
    AIJudgeConfig,
    CuratedTurn,
    CurationConfig,
    RedactionSpan,
    RunBudgetConfig,
)

ROOT = Path(__file__).resolve().parents[2]


def test_failed_judge_invocation_still_consumes_request_budget(tmp_path):
    calls = 0

    class UnavailableClient:
        def __init__(self, **kwargs):
            self.models = self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def generate_content(self, **kwargs):
            nonlocal calls
            calls += 1
            raise httpx.ReadTimeout("fixture timeout")

    budget = RunBudgetGuard(RunBudgetConfig(max_requests_per_run=1, max_retries=0))
    judge = GeminiSourceJudge(
        AIJudgeConfig(), budget, JudgeCache(tmp_path / "failed.sqlite3"),
        settings=AgentSettings(_env_file=None, gemini_api_key="fixture-key"),
        client_factory=UnavailableClient,
    )
    arguments = dict(
        source="fictional", source_id="1", title="Họp", language="vi",
        turns=[CuratedTurn(id="1", speaker="A", text="Dời lịch họp sang thứ Sáu.")],
    )
    with pytest.raises(AgentError, match="Judge API failure"):
        judge.evaluate_isolated(**arguments)
    with pytest.raises(BudgetExhaustedError):
        judge.evaluate_isolated(**arguments)
    assert calls == 1
    assert budget.requests_made == 1
    assert budget.api_errors == 1


def _load_fetch_module():
    spec = importlib.util.spec_from_file_location(
        "fetch_data", ROOT / "scripts/fetch_intelligence_data.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_allowlist_and_thinking_level_reject_expensive_or_invalid_models():
    cfg = AIJudgeConfig(model="gemini-3.8-flash", thinking_level="LOW")
    assert cfg.model == "gemini-3.8-flash"
    for forbidden in ("gemini-3.8-pro", "gemini-argon", "custom-flash-pro", "gpt-4o"):
        with pytest.raises(ValueError):
            AIJudgeConfig(model=forbidden)
    with pytest.raises(ValueError):
        AIJudgeConfig(model="gemini-3.8-flash", thinking_level="MINIMAL")  # type: ignore[arg-type]


def test_seven_part_cache_key_changes_on_any_component_and_errors_are_never_cached(tmp_path):
    base = dict(
        input_sha256="a" * 64,
        model="gemini-3.8-flash",
        thinking_level="LOW",
        prompt_version="v1",
        response_schema_hash="b" * 64,
        normalizer_version="nfc-pii-v1",
        context_policy="full-conversation-curation-v1",
    )
    k0 = compute_judge_cache_key(**base)
    for field, new_val in (
        ("input_sha256", "c" * 64),
        ("model", "gemini-3.5-flash-lite"),
        ("prompt_version", "v2"),
        ("response_schema_hash", "d" * 64),
        ("normalizer_version", "nfc-pii-v2"),
        ("context_policy", "other-policy"),
    ):
        assert compute_judge_cache_key(**{**base, field: new_val}) != k0

    calls = 0

    class FailingClient:
        def __init__(self, **kwargs):
            self.models = self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def generate_content(self, **kwargs):
            nonlocal calls
            calls += 1
            return SimpleNamespace(candidates=[SimpleNamespace(finish_reason="MAX_TOKENS")], text="")

    cache = JudgeCache(tmp_path / "judge.sqlite3")
    budget = RunBudgetGuard(RunBudgetConfig(max_requests_per_run=5))
    judge = GeminiSourceJudge(
        AIJudgeConfig(),
        budget,
        cache,
        settings=AgentSettings(_env_file=None, gemini_api_key="fixture-key"),
        client_factory=FailingClient,
    )
    cand = RawConversationInput(
        source="fictional",
        source_id="c1",
        source_revision="v1",
        raw_relpath="raw.json",
        raw_record_key="1",
        title="Họp tiến độ",
        language="vi",
        turns=[
            RawTurnInput(speaker="A", text="Chiều thứ 6 chốt deadline báo cáo nhé."),
            RawTurnInput(speaker="B", text="Ok mình nhận phần tổng hợp số liệu."),
        ],
    )
    config = CurationConfig(outbound_ai_policy={"fictional": True})
    accepted, _, quarantined, stats = curate_candidates(
        [cand],
        config=config,
        deduplicator=CrossSourceDeduplicator(),
        judge=judge,
    )
    # API error must NOT reject the candidate or populate the verdict cache!
    assert calls == 1
    assert quarantined == []
    assert len(accepted) == 1
    assert "judge_api_error_needs_review" in accepted[0].review_flags
    assert stats["judge_api_errors"] == 1


def test_budget_guard_caps_requests_and_preserves_long_conversations_without_truncating(tmp_path):
    calls = 0

    class FakeFlashClient:
        def __init__(self, **kwargs):
            self.models = self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def generate_content(self, **kwargs):
            nonlocal calls
            calls += 1
            verdict = {
                "decision": "accept_action_rich",
                "relevance_score": 0.88,
                "judge_confidence": 0.91,
                "decision_reason": "Có phân công nhiệm vụ rõ ràng.",
                "detected_signals": ["task_assignment"],
                "contradiction_flags": [],
            }
            return SimpleNamespace(
                candidates=[SimpleNamespace(finish_reason="STOP")],
                text=json.dumps(verdict),
                usage_metadata=SimpleNamespace(prompt_token_count=120, candidates_token_count=45),
            )

    cache = JudgeCache(tmp_path / "budget.sqlite3")
    budget = RunBudgetGuard(
        RunBudgetConfig(max_input_chars_per_request=1200, max_requests_per_run=1)
    )
    judge = GeminiSourceJudge(
        AIJudgeConfig(),
        budget,
        cache,
        settings=AgentSettings(_env_file=None, gemini_api_key="fixture-key"),
        client_factory=FakeFlashClient,
    )
    long_turns = [
        RawTurnInput(
            speaker="A" if i % 2 == 0 else "B",
            text=f"Lượt thảo luận số {i}: cập nhật kế hoạch sprint và mốc bàn giao module.",
        )
        for i in range(80)
    ]
    cands = [
        RawConversationInput(
            source="fictional",
            source_id="short-1",
            source_revision="v1",
            raw_relpath="r.json",
            raw_record_key="0",
            title="Họp ngắn 1",
            language="vi",
            native_split="train",
            turns=[
                RawTurnInput(speaker="A", text="Thứ sáu nộp bản thiết kế nhé."),
                RawTurnInput(speaker="B", text="Mình phụ trách vẽ kiến trúc."),
            ],
        ),
        RawConversationInput(
            source="fictional",
            source_id="long-80-turns",
            source_revision="v1",
            raw_relpath="r.json",
            raw_record_key="1",
            title="Cuộc họp dài 80 lượt",
            language="vi",
            native_split="train",
            turns=long_turns,
        ),
        RawConversationInput(
            source="fictional",
            source_id="short-2-over-request-cap",
            source_revision="v1",
            raw_relpath="r.json",
            raw_record_key="2",
            title="Họp ngắn 2",
            language="vi",
            native_split="train",
            turns=[
                RawTurnInput(speaker="A", text="Dời lịch họp sang sáng thứ ba tuần sau."),
                RawTurnInput(speaker="B", text="Đã ghi nhận lịch mới."),
            ],
        ),
    ]
    accepted, _, quarantined, _ = curate_candidates(
        cands,
        config=CurationConfig(outbound_ai_policy={"fictional": True}),
        deduplicator=CrossSourceDeduplicator(),
        judge=judge,
    )
    assert calls == 1
    assert quarantined == []
    by_id = {c.source_id: c for c in accepted}
    # Long 80-turn meeting is kept intact (80 turns, never truncated or dropped!)
    assert len(by_id["long-80-turns"].turns) == 80
    assert "exceeds_judge_prompt_budget" in by_id["long-80-turns"].review_flags
    assert "judge_skipped_budget_ceiling" in by_id["short-2-over-request-cap"].review_flags


def test_outbound_policy_and_local_pii_scanner_block_before_external_ai(tmp_path):
    called = False

    class ForbiddenClient:
        def __init__(self, **kwargs):
            nonlocal called
            called = True

    cache = JudgeCache(tmp_path / "pii.sqlite3")
    judge = GeminiSourceJudge(
        AIJudgeConfig(),
        RunBudgetGuard(RunBudgetConfig()),
        cache,
        settings=AgentSettings(_env_file=None, gemini_api_key="fixture-key"),
        client_factory=ForbiddenClient,
    )
    leaky = RawConversationInput(
        source="fictional",
        source_id="leak-1",
        source_revision="v1",
        raw_relpath="r.json",
        raw_record_key="0",
        title="Có mật khẩu nhạy cảm",
        language="vi",
        turns=[
            RawTurnInput(speaker="A", text="Gửi anh password=SuperSecretProd99 để vào DB."),
            RawTurnInput(speaker="B", text="Mình nhận rồi nhé."),
        ],
    )
    accepted, _, quarantined, _ = curate_candidates(
        [leaky],
        config=CurationConfig(outbound_ai_policy={"fictional": True}),
        deduplicator=CrossSourceDeduplicator(),
        judge=judge,
    )
    assert not called
    assert accepted == []
    assert quarantined[0].stage == "pii_preflight"
    assert "credential_or_id_key_value" in quarantined[0].reason_codes


def test_transform_replay_catches_unauthorized_edits_and_preserves_unaccented_vi():
    raw_text = "Chieu thu 6 @lan_dev gui mail toi foo@example.com truoc 15h nhe!"
    derived, transforms, spans = normalize_and_redact_turn(
        raw_text, redact_handles=True, handle_map={}
    )
    assert "@Member_01" in derived and "[EMAIL]" in derived
    assert scan_outbound_pii_risk(derived) == []
    assert verify_allowed_transforms(raw_text, derived, transforms, spans) is True
    # Mutating a single word while keeping lengths/format fails mandatory verification
    tampered = derived.replace("15h", "16h")
    assert verify_allowed_transforms(raw_text, tampered, transforms, spans) is False
    assert verify_allowed_transforms(
        raw_text, derived, ["unknown_step"], spans
    ) is False
    with pytest.raises(ValueError):
        RedactionSpan(kind="email", raw_start=10, raw_end=5, replacement="[EMAIL]")


def test_cross_source_deduplication_catches_qmsum_ami_overlap_and_groups_variants():
    dedup = CrossSourceDeduplicator(jaccard_threshold=0.78)
    qmsum_turns = [
        "Welcome everyone to the remote control interface design meeting.",
        "We need to finalize the button layout and battery specification by Friday.",
        "Industrial designer will prepare the prototype casing before next Tuesday.",
        "Marketing confirmed the target manufacturing budget remains twelve euros.",
    ]
    dedup.register_existing(
        source="qmsum",
        source_id="train:42",
        title="Product remote interface design",
        utterances=qmsum_turns,
        canonical_family_id="qmsum:train:42",
        split="train",
    )
    ami_candidate = RawConversationInput(
        source="ami_meetings",
        source_id="ES2002b",
        source_revision="v1",
        raw_relpath="ihm/train.parquet",
        raw_record_key="ES2002b",
        title="AMI Meeting ES2002b",
        language="en",
        native_split="test",
        turns=[RawTurnInput(speaker=f"S{i % 2}", text=t) for i, t in enumerate(qmsum_turns)],
    )
    accepted, _, quarantined, _ = curate_candidates(
        [ami_candidate],
        config=CurationConfig(),
        deduplicator=dedup,
    )
    assert accepted == []
    assert quarantined[0].stage == "dedup"
    assert quarantined[0].duplicate_of == "qmsum:train:42"
    assert "cross_source" in quarantined[0].reason_codes[0]


def test_script_gate_quarantines_narrative_summary_and_missing_parent_and_keeps_eval_slice(tmp_path):
    class RejectingJudgeClient:
        def __init__(self, **kwargs):
            self.models = self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def generate_content(self, **kwargs):
            verdict = {
                "decision": "reject",
                "relevance_score": 0.10,
                "judge_confidence": 0.95,
                "decision_reason": "Judge muốn loại mẫu này.",
                "detected_signals": [],
                "contradiction_flags": [],
            }
            return SimpleNamespace(
                candidates=[SimpleNamespace(finish_reason="STOP")],
                text=json.dumps(verdict),
                usage_metadata=SimpleNamespace(prompt_token_count=50, candidates_token_count=30),
            )

    cfg = CurationConfig(
        ai_judge=AIJudgeConfig(eval_judge_independent_ratio=1.0),
        outbound_ai_policy={"fictional": True},
    )
    judge = GeminiSourceJudge(
        cfg.ai_judge,
        RunBudgetGuard(cfg.budget),
        JudgeCache(tmp_path / "eval.sqlite3"),
        settings=AgentSettings(_env_file=None, gemini_api_key="fixture-key"),
        client_factory=RejectingJudgeClient,
    )
    summary_prose = RawConversationInput(
        source="fictional",
        source_id="summary-1",
        source_revision="v1",
        raw_relpath="minutes.html",
        raw_record_key="1",
        title="Biên bản tổng hợp",
        language="vi",
        native_split="train",
        turns=[
            RawTurnInput(
                speaker="Transcript",
                speaker_status="unknown",
                text="Biên bản cuộc họp giao ban tháng 10.",
            ),
            RawTurnInput(
                speaker="Transcript",
                speaker_status="unknown",
                text="Cuộc họp thống nhất giao phòng kỹ thuật hoàn thành trước ngày 25.",
            ),
        ],
    )
    broken_thread = RawConversationInput(
        source="fictional",
        source_id="broken-reply",
        source_revision="v1",
        raw_relpath="gh.json",
        raw_record_key="2",
        title="Broken thread",
        language="vi",
        native_split="train",
        turns=[
            RawTurnInput(speaker="Member_01", text="Mở issue theo dõi tiến độ."),
            RawTurnInput(
                speaker="Member_02",
                text="Trả lời bình luận đã bị xóa.",
                parent_turn_id="t99999",
            ),
        ],
    )
    eval_independent = RawConversationInput(
        source="fictional",
        source_id="test-slice-sample",
        source_revision="v1",
        raw_relpath="eval.json",
        raw_record_key="3",
        title="Hội thoại tập test độc lập Judge",
        language="vi",
        native_split="test",
        turns=[
            RawTurnInput(speaker="A", text="Tuần này nhóm mình có lịch bảo vệ thử không nhỉ?"),
            RawTurnInput(speaker="B", text="Chiều thứ năm lúc 14h trên phòng lab nhé."),
        ],
    )
    accepted, smaps, quarantined, _ = curate_candidates(
        [summary_prose, broken_thread, eval_independent],
        config=cfg,
        deduplicator=CrossSourceDeduplicator(),
        judge=judge,
    )
    # Test split sample survives Judge rejection because eval_judge_independent_ratio=1.0!
    assert [c.source_id for c in accepted] == ["test-slice-sample"]
    assert accepted[0].curation_stratum == "judge_independent_eval"
    assert validate_curated_record_gate(accepted[0], eval_independent, smaps, cfg) == []

    q_by_id = {q.source_id: q for q in quarantined}
    assert "judge_rejected" in q_by_id["summary-1"].reason_codes or (
        "summary_prose_not_verbatim_dialogue" in q_by_id["summary-1"].reason_codes
    )
    assert "schema_validation_failed" in q_by_id["broken-reply"].reason_codes


def test_downloader_rejects_readme_only_or_truncated_hf_payloads(tmp_path):
    fetch_mod = _load_fetch_module()
    (tmp_path / "README.md").write_text("# Dataset card only\n", encoding="utf-8")
    with pytest.raises(ValueError, match="README/LICENSE"):
        fetch_mod.validate_hf_payload(tmp_path, {}, ["README.md"])

    (tmp_path / "small.json").write_text(
        json.dumps([{"id": "1", "conversations": [{"from": "human", "value": "Xin chào"}]}]),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Expected at least 100"):
        fetch_mod.validate_hf_payload(
            tmp_path,
            {"record_format": "json_array_conversations", "expected_min_records": 100},
            ["README.md", "small.json"],
        )
