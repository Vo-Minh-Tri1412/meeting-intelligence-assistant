"""Deterministic unit tests for Tai's ASR/diarization evaluation diagnostics."""
from __future__ import annotations

from scripts.tai_evaluation_diagnostics import (
    classify_evaluation_record,
    detect_overlapping_turns,
    find_boundary_leakage,
)


def test_classify_garbage_angle_bracket_token():
    tags = classify_evaluation_record(
        gt_text="thuần túy FC thuần túy",
        pred_text="<",
        duration_s=0.80,
        manual_percentage=0.0,
    )
    assert "s02_trailing_garbage_token" in tags
    assert "short_turn_under_1_2s" in tags


def test_classify_representative_quan_cases_live_0035_and_live_0309():
    tags_0035 = classify_evaluation_record(
        gt_text="hôm nay hôm nay tôi cam ăn thử thách",
        pred_text="HÔM NAY HÔM NAY TÔI CHO ĂN THỬ THÁCH",
        duration_s=1.334,
        manual_percentage=88.89,
    )
    assert "proper_noun_or_domain_term" in tags_0035

    tags_0309 = classify_evaluation_record(
        gt_text="chưa đúng không vâng em chỉ vào xem SAO",
        pred_text="CHƯA ĐÚNG KHÔNG VÀ EM CHỈ CÓ XEM SAO",
        duration_s=3.000,
        manual_percentage=77.78,
    )
    assert "backchannel_turn_substitution" in tags_0309


def test_classify_youtube_subtitle_hallucination_on_pause():
    tags = classify_evaluation_record(
        gt_text="Ừm... Thực sự là em cũng chưa nghĩ đến một con số nào khi đến đây ạ.",
        pred_text="ĐĂNG KÝ KÊNH",
        duration_s=8.23,
        manual_percentage=0.0,
    )
    assert "subtitle_hallucination" in tags


def test_find_boundary_leakage_across_adjacent_turns():
    records = [
        {
            "card_id": "pv_0029",
            "gt_text": "Trước khi được vào làm PG cố định cho bên Unilever thì em đã được đào tạo qua trong một tuần về cách giao tiếp,",
            "pred_text": "TRƯỚC KHI ĐƯỢC LÀM PC CỐ ĐỊNH CHO BÊN NHÀ CŨNG NHƯ THÌ EM ĐÃ ĐƯỢC ĐÀO TẠO QUA CHO MỘT ĐỢT VỀ CÁCH GIAO TIẾP RỒI LÀ VỀ CÁC CHI TIẾT VỀ SẢN PHẨM",
        },
        {
            "card_id": "pv_0030",
            "gt_text": "rồi là về các chi tiết về sản phẩm, các chương trình diễn ra theo từng tuần.",
            "pred_text": "BÂY GIỜ CHƯƠNG TRÌNH DIỄN RA THEO TỪNG TUẦN",
        },
    ]
    leaks = find_boundary_leakage(records, min_shared_tokens=2)
    assert len(leaks) == 1
    assert leaks[0]["from_card_id"] == "pv_0030"
    assert leaks[0]["into_card_id"] == "pv_0029"
    assert {"chi", "tiết", "sản", "phẩm"}.issubset(set(leaks[0]["leaked_tokens"]))


def test_detect_overlapping_turns_includes_8rtc7():
    segments = [
        {
            "id": "b6G30",
            "start": 292.923,
            "end": 296.980,
            "speaker": "S3",
            "text": "đấy là cái khác thôi còn đâu là ý là livestream của anh hiếu",
        },
        {
            "id": "8RTC7",
            "start": 293.857,
            "end": 294.952,
            "speaker": "S1",
            "text": "không anh",
        },
    ]
    overlaps = detect_overlapping_turns(segments)
    assert len(overlaps) == 1
    assert overlaps[0]["first_id"] == "b6G30"
    assert overlaps[0]["second_id"] == "8RTC7"
    assert overlaps[0]["cross_speaker"] is True
