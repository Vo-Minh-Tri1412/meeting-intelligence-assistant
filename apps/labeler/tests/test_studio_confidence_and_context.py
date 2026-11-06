"""End-to-end tests for dual AI confidence, ContextSnapshot, review queue, and provenance."""

import hashlib
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from meeting_intelligence.ml.data import read_samples, validate_splits
from meeting_labeler.curation.dedup import CrossSourceDeduplicator
from meeting_labeler.curation.gate import (
    RawConversationInput,
    RawTurnInput,
    curate_candidates,
    write_curated_outputs,
)
from meeting_labeler.curation.schema import CurationConfig
from meeting_labeler.exporter import export_snapshot
from meeting_labeler.importers import import_registry
from meeting_labeler.models import AISuggestion, Anchor, Conversation, EvidenceRef, Turn
from meeting_labeler.server import create_app


def _fictional_conversation(conv_id="conv-1", speaker_status="verified_source") -> Conversation:
    return Conversation(
        id=conv_id,
        source="fictional",
        source_id=conv_id,
        source_revision="rev-1",
        derivation_version="curated-v1",
        group_id=f"fam:{conv_id}",
        canonical_family_id=f"fam:{conv_id}",
        title="Họp điều phối sprint",
        language="vi",
        split="train",
        meeting_date="2026-10-30",
        turns=[
            Turn(
                id="t00000",
                speaker="Minh",
                speaker_status=speaker_status,
                text="Deadline module thanh toán đang là thứ Sáu tuần này.",
            ),
            Turn(
                id="t00001",
                speaker="Lan",
                speaker_status=speaker_status,
                text="Dời lịch phần đó sang thứ Ba tuần sau trừ phần kiểm thử của Khoa nhé. ĐOẠN_SAU_ẨN",
            ),
            Turn(
                id="t00002",
                speaker="Khoa",
                speaker_status=speaker_status,
                text="LƯỢT_TƯƠNG_LAI không được phép vào context.",
            ),
        ],
    )


def test_dual_confidence_review_queue_and_non_inheritance_on_human_edit(tmp_path):
    # High call_confidence (0.96), but uncertain between fast and deep (effort_confidence=0.52)
    def fake_suggest(conversation, anchor, settings):
        suggestion = AISuggestion(
            label="deep",
            call_confidence=0.96,
            effort_confidence=0.52,
            reason="Cần cập nhật deadline có ngoại lệ.",
            uncertainty_reason="Chưa chắc phần của Khoa là task riêng hay subtask.",
            evidence_refs=[
                EvidenceRef(turn_id="t00000", quote="Deadline module thanh toán"),
                EvidenceRef(turn_id="t00001", quote="trừ phần kiểm thử của Khoa"),
            ],
            context_sufficiency="sufficient",
        )
        return suggestion, "gemini-3.5-flash-lite"

    app = create_app(root=tmp_path, database=tmp_path / "studio.sqlite3", ai_suggest=fake_suggest)
    conv = _fictional_conversation()
    app.state.store.import_conversation(conv)
    client = TestClient(app)

    # Anchor before " ĐOẠN_SAU_ẨN"
    end_pos = conv.turns[1].text.index(". ĐOẠN_SAU_ẨN") + 1
    anc = Anchor(turn_id="t00001", start=0, end=end_pos)

    res = client.post(f"/api/conversations/{conv.id}/ai", json=anc.model_dump())
    assert res.status_code == 200
    ai_row = res.json()
    assert ai_row["origin"] == "ai"
    assert ai_row["ai_meta"]["call_confidence"] == 0.96
    assert ai_row["ai_meta"]["effort_confidence"] == 0.52
    assert ai_row["needs_review"] is True
    assert "low_effort_confidence" in ai_row["review_reasons"]

    snap = ai_row["context_snapshot"]
    assert snap["included_turn_ids"] == ["t00000"]
    assert snap["omitted_prior_turn_count"] == 0
    assert snap["excluded_future_turn_count"] == 1
    assert snap["excluded_suffix_char_count"] == len(conv.turns[1].text) - end_pos
    assert snap["source_revision"] == "rev-1"
    assert snap["derivation_version"] == "curated-v1"
    assert len(snap["content_sha256"]) == 64

    # Appears in "Cần xem kỹ" queue
    queue = client.get("/api/conversations?status=needs_review").json()
    assert queue["total"] == 1 and queue["items"][0]["id"] == conv.id
    assert client.get("/api/catalog").json()["needs_review"] == 1

    # Now Human reviews and edits/confirms -> active record MUST clear AI confidence!
    human_res = client.put(
        f"/api/conversations/{conv.id}/annotations",
        json={
            **anc.model_dump(),
            "expected_revision": 1,
            "label": "deep",
            "actor": "Võ Minh Trí",
            "reason": "Xác nhận cần suy luận sâu do ngoại lệ của Khoa.",
        },
    )
    assert human_res.status_code == 200
    human_row = human_res.json()
    assert human_row["origin"] == "human"
    assert human_row["ai_meta"] is None
    assert human_row["context_snapshot"] is None
    assert human_row["needs_review"] is False
    assert human_row["reviewed_from_event_id"] == ai_row["event_id"]

    # Queue clears once the sole low-confidence AI anchor is resolved by a human
    assert client.get("/api/conversations?status=needs_review").json()["total"] == 0

    # History retains the original AI confidence and ContextSnapshot untouched!
    detail = client.get(f"/api/conversations/{conv.id}").json()
    history = detail["history"]
    assert len(history) == 2
    human_ev, ai_ev = history[0], history[1]
    assert human_ev["origin"] == "human" and human_ev["ai_meta"] is None
    assert ai_ev["origin"] == "ai"
    assert ai_ev["event_id"] == human_row["reviewed_from_event_id"]
    assert ai_ev["ai_meta"]["call_confidence"] == 0.96
    assert ai_ev["ai_meta"]["effort_confidence"] == 0.52
    assert ai_ev["context_snapshot"]["content_sha256"] == snap["content_sha256"]


@pytest.mark.parametrize("label", ["non", "fast", "deep"])
def test_missing_ai_confidence_requires_human_review(tmp_path, label):
    app = create_app(
        root=tmp_path,
        database=tmp_path / "missing-confidence.sqlite3",
        ai_suggest=lambda *args: (
            AISuggestion(label=label, reason="Phản hồi không kèm độ tự tin."),
            "fixture-model",
        ),
    )
    conversation = _fictional_conversation()
    app.state.store.import_conversation(conversation)
    client = TestClient(app)
    response = client.post(
        f"/api/conversations/{conversation.id}/ai",
        json={"turn_id": "t00000", "start": 0, "end": 20},
    )
    assert response.status_code == 200
    row = response.json()
    assert row["needs_review"] is True
    assert "missing_call_confidence" in row["review_reasons"]
    if label != "non":
        assert "missing_effort_confidence" in row["review_reasons"]
    assert client.get("/api/conversations?status=needs_review").json()["total"] == 1


def test_ai_contradiction_and_unverified_speaker_enter_needs_review_queue(tmp_path):
    # AI cites a future turn t00002 that was excluded from prefix context -> contradiction!
    def contradictory_suggest(conversation, anchor, settings):
        return (
            AISuggestion(
                label="fast",
                call_confidence=0.92,
                effort_confidence=0.90,
                reason="Trích nhầm lượt tương lai.",
                evidence_refs=[EvidenceRef(turn_id="t00002", quote="LƯỢT_TƯƠNG_LAI")],
            ),
            "gemini-3.5-flash-lite",
        )

    app = create_app(
        root=tmp_path, database=tmp_path / "contra.sqlite3", ai_suggest=contradictory_suggest
    )
    conv_unknown_spk = _fictional_conversation("conv-unverified", speaker_status="unknown")
    app.state.store.import_conversation(conv_unknown_spk)
    client = TestClient(app)

    # Already in needs_review on import due to unverified speaker
    assert client.get("/api/conversations?status=needs_review").json()["total"] == 1

    res = client.post(
        f"/api/conversations/{conv_unknown_spk.id}/ai",
        json={"turn_id": "t00000", "start": 0, "end": 20, "expected_revision": 0},
    )
    assert res.status_code == 200
    body = res.json()
    assert "ai_contradiction" in body["review_reasons"]
    assert "unverified_speaker" in body["review_reasons"]
    assert "evidence_turn_outside_prefix_context" in body["ai_meta"]["contradiction_flags"]


def test_end_to_end_provenance_from_raw_through_gate_to_studio_and_router_export(tmp_path):
    # 1. Prepare fictional raw corpus + receipt
    raw_dir = tmp_path / "data/raw/intelligence/pilot_src"
    raw_dir.mkdir(parents=True)
    raw_payload = raw_dir / "raw.json"
    raw_payload.write_text('{"fixture": true}\n', encoding="utf-8")
    raw_sha = hashlib.sha256(raw_payload.read_bytes()).hexdigest()

    entry = {
        "kind": "huggingface",
        "target": "data/raw/intelligence/pilot_src",
        "revision": "commit-123",
        "push_allowed": True,
        "training_allowed": True,
    }
    receipt_path = raw_dir / "receipt.json"
    receipt_path.write_text(
        json.dumps({"schema_version": "1.0", "dataset": "pilot_src", "source": entry, "sha256": {"raw.json": raw_sha}}),
        encoding="utf-8",
    )

    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    (configs_dir / "datasets.toml").write_text(
        '[datasets.pilot_src]\nkind="huggingface"\ntarget="data/raw/intelligence/pilot_src"\n'
        'revision="commit-123"\npush_allowed=true\ntraining_allowed=true\n',
        encoding="utf-8",
    )
    curation_toml = configs_dir / "curation.toml"
    curation_toml.write_text('schema_version="1.0"\nderivation_version="curated-v1"\n', encoding="utf-8")

    accepted_rel = "data/processed/intelligence/curated_v1/pilot_src/accepted/accepted_manifest.json"
    (configs_dir / "annotation.toml").write_text(
        f'schema_version="1.0"\n[sources.pilot_src]\nformat="curated_accepted"\n'
        f'language="vi"\naccepted_manifest="{accepted_rel}"\n',
        encoding="utf-8",
    )

    # 2. Run Curation + Mandatory Script Gate across all 3 splits (+ 1 quarantined summary record)
    distinct_dialogues = [
        (
            "train",
            0,
            "Nhờ @khanh_dev rà soát lại API thanh toán giỏ hàng trước sáng thứ Ba tuần tới.",
            "Ok Minh, mình sẽ chạy bộ test tích hợp cổng thanh toán và gửi báo cáo lúc 10h.",
        ),
        (
            "train",
            1,
            "Chiều mai phòng thiết kế có buổi duyệt giao diện màn hình đăng nhập mới đúng không?",
            "Đúng rồi, buổi duyệt bắt đầu lúc 14h30 tại phòng họp tầng 3 tòa nhà B.",
        ),
        (
            "validation",
            0,
            " Tuần này server staging hay bị đầy ổ cứng do log debug, ai phụ trách dọn giúp nhé.",
            "Để em cấu hình logrotate tự động nén file cũ mỗi đêm từ tối hôm nay luôn ạ.",
        ),
        (
            "validation",
            1,
            "Khách hàng bên đối tác vận chuyển muốn dời buổi demo sang sáng thứ Năm ngày 28.",
            "Vậy để mình cập nhật lại thư mời trên lịch chung cho cả nhóm kỹ thuật nắm thông tin.",
        ),
        (
            "test",
            0,
            "Bản tài liệu hướng dẫn cài đặt môi trường Docker trên Windows đã viết xong chưa?",
            "Mình vừa đẩy nhánh cập nhật README rồi, nhờ mọi người cài thử trên máy sạch giúp.",
        ),
        (
            "test",
            1,
            "Cuối tháng này hạn nộp báo cáo tiến độ học phần Tư duy Tính toán là ngày mấy nhỉ?",
            "Theo thông báo của giảng viên trên Moodle thì hạn chót là 23h59 Chủ nhật tuần sau.",
        ),
    ]
    cands = [
        RawConversationInput(
            source="pilot_src",
            source_id=f"m-{split}-{idx}",
            source_revision="commit-123",
            raw_relpath="raw.json",
            raw_record_key=f"{split}:{idx}",
            title=f"Họp nhóm {split} {idx}",
            language="vi",
            native_split=split,  # type: ignore[arg-type]
            turns=[
                RawTurnInput(speaker="Minh", text=turn_a),
                RawTurnInput(speaker="Khánh", text=turn_b),
            ],
        )
        for split, idx, turn_a, turn_b in distinct_dialogues
    ]
    cands.append(
        RawConversationInput(
            source="pilot_src",
            source_id="m-quarantined-summary",
            source_revision="commit-123",
            raw_relpath="raw.json",
            raw_record_key="bad:0",
            title="Biên bản tổng hợp không phải hội thoại",
            language="vi",
            native_split="train",
            turns=[
                RawTurnInput(
                    speaker="Transcript",
                    speaker_status="unknown",
                    text="Biên bản cuộc họp tổng kết quý 3 của bộ phận vận hành.",
                ),
                RawTurnInput(
                    speaker="Transcript",
                    speaker_status="unknown",
                    text="Cuộc họp thống nhất cắt giảm chi phí máy chủ thử nghiệm.",
                ),
            ],
        )
    )
    cfg = CurationConfig()
    accepted, smaps, quarantined, stats = curate_candidates(
        cands, config=cfg, deduplicator=CrossSourceDeduplicator()
    )
    assert len(accepted) == 6
    assert len(quarantined) == 1
    assert "summary_prose_not_verbatim_dialogue" in quarantined[0].reason_codes

    out_dir = tmp_path / "data/processed/intelligence/curated_v1/pilot_src"
    manifest_path = write_curated_outputs(
        out_dir,
        source="pilot_src",
        raw_receipt_path=receipt_path,
        curation_config_path=curation_toml,
        config=cfg,
        push_allowed=True,
        accepted=accepted,
        source_maps=smaps,
        quarantined=quarantined,
        stats=stats,
    )

    # 3. Studio refuses tampered curated payload, succeeds on verified manifest
    app = create_app(
        root=tmp_path,
        database=tmp_path / "e2e.sqlite3",
        ai_suggest=lambda *a: (
            AISuggestion(label="fast", call_confidence=0.91, effort_confidence=0.88, reason="Rõ lịch"),
            "gemini-3.5-flash-lite",
        ),
    )
    conv_jsonl = manifest_path.parent / "conversations.jsonl"
    original_bytes = conv_jsonl.read_bytes()
    conv_jsonl.write_bytes(original_bytes + b" ")
    with pytest.raises(ValueError, match="integrity check failed"):
        import_registry(app.state.store, tmp_path)
    conv_jsonl.write_bytes(original_bytes)

    imported = import_registry(app.state.store, tmp_path)
    assert imported["pilot_src"] == {"total": 6, "new": 6}

    # 4. Label train (non, fast, deep) + validation + test via AI -> Human review, then Export
    client = TestClient(app)
    listed = client.get("/api/conversations?source=pilot_src").json()["items"]
    labels_cycle = {"train": ["non", "deep"], "validation": ["fast", "deep"], "test": ["non", "fast"]}
    per_split_idx = {"train": 0, "validation": 0, "test": 0}

    for item in listed:
        cid = item["id"]
        split = item["split"]
        chosen = labels_cycle[split][per_split_idx[split]]
        per_split_idx[split] += 1
        detail = client.get(f"/api/conversations/{cid}").json()["conversation"]
        end_len = len(detail["turns"][1]["text"])
        assert client.post(
            f"/api/conversations/{cid}/ai",
            json={"turn_id": "t00001", "start": 0, "end": end_len, "expected_revision": 0},
        ).status_code == 200
        assert client.put(
            f"/api/conversations/{cid}/annotations",
            json={
                "turn_id": "t00001",
                "start": 0,
                "end": end_len,
                "expected_revision": 1,
                "label": chosen,
                "actor": "Reviewer",
                "reason": f"Reviewed {chosen}",
            },
        ).status_code == 200

        if split == "train" and per_split_idx[split] == 1:
            t0_len = len(detail["turns"][0]["text"])
            assert client.post(
                f"/api/conversations/{cid}/ai",
                json={"turn_id": "t00000", "start": 0, "end": t0_len, "expected_revision": 0},
            ).status_code == 200
            assert client.put(
                f"/api/conversations/{cid}/annotations",
                json={
                    "turn_id": "t00000",
                    "start": 0,
                    "end": t0_len,
                    "expected_revision": 1,
                    "label": "fast",
                    "actor": "Reviewer",
                    "reason": "Reviewed fast",
                },
            ).status_code == 200

    snap_out = export_snapshot(app.state.store, tmp_path, human_only=True, register_dvc=False)
    export_dir = Path(snap_out["path"])

    router_rows = read_samples(export_dir / "router.jsonl")
    split_summary = validate_splits(router_rows, {"pilot_src"})
    assert split_summary["train"]["samples"] == 3

    # Provenance chain intact end-to-end and human router rows carry no AI confidence
    for row in router_rows:
        ann = row.annotation
        assert ann["origin"] == "human"
        assert "ai_meta" not in ann
        assert ann["derivation_version"] == "curated-v1"
        assert ann["reviewed_from_event_id"] is not None
        assert len(ann["source_map_sha256"]) == 64
        assert len(ann["accepted_manifest_sha256"]) == 64
