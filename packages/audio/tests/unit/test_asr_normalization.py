"""CP1 pure fixtures; no acoustic inference or live routing."""

from copy import deepcopy
from dataclasses import FrozenInstanceError
from types import SimpleNamespace as Record
from unicodedata import normalize

import pytest

from meeting_audio.application._asr_normalization import (
    Coordinates,
    Coverage,
    CropBounds,
    Provenance,
    Timing,
    normalize_asr_result,
)

CROP = CropBounds(10.0, 12.0, 16000, 160000, 192000)


def word(text="Xin", start=0.1, end=0.3, confidence=None):
    return Record(text=text, start_s=start, end_s=end, confidence=confidence)


def result(text="Xin", words=None):
    return Record(text=text, words=words, segment_id=17, backend_name="fixture")


def relative(value, **kwargs):
    return normalize_asr_result(value, coordinates=Coordinates.CROP_RELATIVE, crop=CROP, **kwargs)


def codes(output):
    return {issue.code for issue in output.issues}


def test_s01_fully_timed_with_exact_character_evidence():
    out = relative(result("Xin chào!", [word(), word("chào!", 0.4, 0.9)]),
                   provenance=[Provenance.MODEL] * 2, text_spans=[(0, 3), (4, 9)])
    assert out.valid and out.timing is Timing.TIMED
    assert out.coverage is Coverage.COMPLETE
    assert out.original_text == "Xin chào!"
    assert out.words[0].session_start_s == 10.1
    assert out.words[1].session_end_s == 10.9
    assert out.words[0].provenance is Provenance.MODEL


def test_s02_nonempty_text_without_word_list():
    text = "  Xin  chào, Việt Nam!\n"
    out = relative(result(text))
    assert out.original_text == text and out.words is None
    assert out.valid and not out.empty
    assert out.timing is Timing.UNTIMED and out.coverage is Coverage.NONE
    assert out.source_segment_id == 17 and out.backend_name == "fixture"


def test_s03_all_words_untimed_remain_missing():
    out = relative(result("Xin chào", [word(start=None, end=None), word("chào", None, None)]))
    assert out.valid and out.timing is Timing.UNTIMED
    assert out.coverage is Coverage.NONE
    assert all(w.start_s is None and w.end_s is None for w in out.words)
    assert all(w.session_start_s is None and w.confidence is None for w in out.words)
    assert all(w.provenance is Provenance.UNAVAILABLE for w in out.words)


def test_s04_mixed_alignment_keeps_full_original_text():
    out = relative(result("Xin chào", [word(), word("chào", None, None)]),
                   text_spans=[(0, 3), (4, 8)])
    assert out.valid and out.timing is Timing.MIXED
    assert out.coverage is Coverage.PARTIAL
    assert out.original_text == "Xin chào"
    assert out.words[1].session_start_s is None


@pytest.mark.parametrize("start,end", [(None, 0.3), (0.1, None)])
def test_s05_partial_pair_is_invalid_not_unavailable(start, end):
    out = relative(result(words=[word(start=start, end=end)]))
    assert not out.valid and out.coverage is Coverage.INVALID
    assert out.timing is Timing.INVALID
    assert "PARTIAL_TIMESTAMP_PAIR" in codes(out)
    assert out.original_text == "Xin"
    assert out.words[0].session_start_s is None


@pytest.mark.parametrize("start,end", [(-0.1, 0.3), (1.9, 2.1)])
def test_s06_outside_crop_is_invalid_and_never_clamped(start, end):
    out = relative(result(words=[word(start=start, end=end)]))
    assert not out.valid and out.coverage is Coverage.INVALID
    assert out.words[0].start_s == start and out.words[0].end_s == end
    assert out.words[0].session_end_s is None
    assert out.original_text == "Xin"


def test_s15_full_text_with_only_partial_word_coverage():
    out = relative(result("Xin chào cả nhà.", [word()]), text_spans=[(0, 3)])
    assert out.valid and out.timing is Timing.TIMED
    assert out.coverage is Coverage.PARTIAL
    assert out.original_text == "Xin chào cả nhà."


def test_numeric_timestamps_do_not_establish_model_provenance_or_coverage():
    out = relative(result(words=[word()]))
    assert out.valid and out.words[0].provenance is Provenance.UNKNOWN
    assert out.coverage is Coverage.UNKNOWN
    assert out.words[0].confidence is None


def test_explicit_estimated_provenance_survives_exact_coverage():
    out = relative(result(words=[word()]), provenance=[Provenance.ESTIMATED], text_spans=[(0, 3)])
    assert out.valid and out.coverage is Coverage.COMPLETE
    assert out.words[0].provenance is Provenance.ESTIMATED


@pytest.mark.parametrize("start,end", [(float("nan"), 0.3), (0.1, float("inf")),
                                     (float("-inf"), 0.3), (True, 0.3), ("0.1", 0.3)])
def test_invalid_numeric_timing_has_explicit_diagnostics(start, end):
    out = relative(result(words=[word(start=start, end=end)]))
    assert not out.valid and out.timing is Timing.INVALID
    assert "INVALID_TIMESTAMP_NUMBER" in codes(out)
    assert out.original_text == "Xin" and out.words[0].session_start_s is None


def test_reversed_timing_is_not_repaired():
    out = relative(result(words=[word(start=0.8, end=0.2)]))
    assert "INVALID_TIMESTAMP_INTERVAL" in codes(out)
    assert out.words[0].start_s == 0.8 and out.words[0].end_s == 0.2


def test_zero_duration_point_is_supported_without_expansion():
    out = relative(result(words=[word(start=0.1, end=0.1)]))
    assert out.valid and out.words[0].session_start_s == out.words[0].session_end_s == 10.1


@pytest.mark.parametrize("words", [None, []])
def test_empty_success_is_not_missing_text(words):
    out = relative(result("", words))
    assert out.valid and out.empty and out.text_present and out.original_text == ""


@pytest.mark.parametrize("value,code,present", [(Record(words=None), "MISSING_TEXT", False),
                                              (result(None), "INVALID_TEXT", True)])
def test_missing_and_none_text_are_distinct_from_empty(value, code, present):
    out = relative(value)
    assert not out.valid and not out.empty and out.text_present is present
    assert out.original_text is None and code in codes(out)


def test_unicode_normalization_is_never_applied_to_original_text():
    nfc = "chào"
    nfd = normalize("NFD", nfc)
    out = relative(result(nfd, [word(nfc)]), text_spans=[(0, len(nfd))])
    assert out.original_text == nfd and out.original_text != nfc
    assert "INVALID_TEXT_SPAN" in codes(out)


def test_punctuation_without_alignment_prevents_complete_coverage():
    out = relative(result("Xin!", [word()]), text_spans=[(0, 3)])
    assert out.valid and out.coverage is Coverage.PARTIAL and out.original_text == "Xin!"


def test_whitespace_gaps_are_exactly_preserved_with_complete_lexical_coverage():
    out = relative(result("  Xin \n", [word()]), text_spans=[(2, 5)])
    assert out.valid and out.coverage is Coverage.COMPLETE
    assert out.original_text == "  Xin \n"


def test_no_fuzzy_or_join_based_coverage_inference():
    out = relative(result("Xin", [word()]), text_spans=[None])
    assert out.valid and out.coverage is Coverage.UNKNOWN


@pytest.mark.parametrize("spans", [[(0, 4)], [(1, 3)], [(-1, 2)], [(True, 3)]])
def test_invalid_character_offsets_never_confirm_coverage(spans):
    out = relative(result(words=[word()]), text_spans=spans)
    assert not out.valid and "INVALID_TEXT_SPAN" in codes(out)


def test_input_snapshot_is_deeply_detached_and_output_frozen():
    source = result(words=[word(confidence=0.7)])
    before = deepcopy(source)
    spans = [[0, 3]]
    out = relative(source, text_spans=spans)
    assert source == before
    source.words[0].text = "changed"
    source.words.clear()
    spans[0][0] = 2
    assert out.words[0].text == "Xin" and out.words[0].text_span == (0, 3)
    assert out.words[0].confidence == 0.7
    with pytest.raises(FrozenInstanceError):
        out.original_text = "changed"
    with pytest.raises(FrozenInstanceError):
        out.words[0].start_s = 42


def test_repeated_normalization_is_deterministic():
    source = result(words=[word()])
    assert relative(source) == relative(source)


def test_session_absolute_input_never_receives_crop_offset_twice():
    projected = result(words=[word(start=10.1, end=10.3)])
    projected.crop_start_time_s, projected.crop_end_time_s = 10.0, 12.0
    out = normalize_asr_result(projected, coordinates=Coordinates.SESSION_ABSOLUTE, crop=CROP)
    assert out.valid and out.words[0].session_start_s == 10.1
    assert out.words[0].start_s == 10.1


def test_projected_metadata_cannot_be_declared_crop_relative():
    projected = result(words=[word(start=10.1, end=10.3)])
    projected.crop_start_time_s = 10.0
    out = relative(projected)
    assert not out.valid and "PROJECTED_COORDINATE_MISMATCH" in codes(out)


def test_conflicting_crop_metadata_is_invalid():
    source = result(words=[word(start=10.1, end=10.3)])
    source.crop_start_time_s = 9.0
    out = normalize_asr_result(source, coordinates=Coordinates.SESSION_ABSOLUTE, crop=CROP)
    assert "CROP_METADATA_MISMATCH" in codes(out)


@pytest.mark.parametrize("crop", [CropBounds(float("nan"), 12), CropBounds(12, 10),
                                 CropBounds(10, 12, 16000, 0, 32000),
                                 CropBounds(10, 12, 16000), CropBounds(10, 12, 0, 1, 2)])
def test_invalid_crop_or_sample_metadata_retains_text(crop):
    out = normalize_asr_result(result("keep me"), coordinates=Coordinates.CROP_RELATIVE, crop=crop)
    assert not out.valid and out.original_text == "keep me" and out.coverage is Coverage.INVALID


@pytest.mark.parametrize("confidence", [float("nan"), float("inf"), -0.1, 1.1, True])
def test_invalid_confidence_is_not_clamped_or_defaulted(confidence):
    out = relative(result(words=[word(confidence=confidence)]))
    assert not out.valid and "INVALID_CONFIDENCE" in codes(out)
    assert out.words[0].confidence is None
    assert out.timing is Timing.TIMED and out.coverage is Coverage.UNKNOWN


def test_provenance_must_be_consistent_with_timing_availability():
    out = relative(result(words=[word()]), provenance=[Provenance.UNAVAILABLE])
    assert "PROVENANCE_CONTRADICTION" in codes(out)


def test_bad_invocation_metadata_raises_instead_of_guessing():
    with pytest.raises(TypeError, match="explicit"):
        normalize_asr_result(result(), coordinates="session", crop=CROP)
    with pytest.raises(TypeError, match="provenance"):
        relative(result(words=[word()]), provenance=[])
    with pytest.raises(TypeError, match="text_spans"):
        relative(result(words=[word()]), text_spans=[])


def test_exact_crop_endpoints_are_valid_in_both_coordinate_systems():
    raw = relative(result(words=[word(start=0.0, end=2.0)]))
    absolute = normalize_asr_result(result(words=[word(start=10.0, end=12.0)]),
                                    coordinates=Coordinates.SESSION_ABSOLUTE, crop=CROP)
    assert raw.valid and absolute.valid
    assert raw.words[0].session_start_s == absolute.words[0].session_start_s == 10.0
    assert raw.words[0].session_end_s == absolute.words[0].session_end_s == 12.0


def test_absolute_timing_before_crop_is_rejected_not_shifted():
    out = normalize_asr_result(result(words=[word(start=0.1, end=0.3)]),
                               coordinates=Coordinates.SESSION_ABSOLUTE, crop=CROP)
    assert not out.valid and "TIMESTAMP_OUTSIDE_CROP" in codes(out)
    assert out.words[0].start_s == 0.1 and out.words[0].session_start_s is None


def test_exact_nfd_character_mapping_can_confirm_text_coverage():
    text = normalize("NFD", "Việt Nam")
    out = relative(result(text, [word(text)]), text_spans=[(0, len(text))])
    assert out.valid and out.coverage is Coverage.COMPLETE
    assert out.original_text == text and out.words[0].text == text


def test_tokenization_difference_without_character_mapping_stays_unknown():
    out = relative(result("Việt-Nam", [word("Việt"), word("Nam", 0.4, 0.6)]))
    assert out.valid and out.coverage is Coverage.UNKNOWN
    assert out.original_text == "Việt-Nam"


def test_overlapping_character_spans_are_invalid():
    out = relative(result("Xin Xin", [word(), word(start=0.4, end=0.6)]),
                   text_spans=[(0, 3), (0, 3)])
    assert not out.valid and "INVALID_TEXT_SPAN" in codes(out)


def test_declared_model_without_timestamps_is_a_provenance_error():
    out = relative(result(words=[word(start=None, end=None)]), provenance=[Provenance.MODEL])
    assert not out.valid and "PROVENANCE_CONTRADICTION" in codes(out)
    assert out.words[0].start_s is None


def test_word_content_cannot_turn_empty_text_into_successful_silence():
    out = relative(result("", [word()]))
    assert not out.valid and not out.empty and out.original_text == ""
    assert "EMPTY_TEXT_WITH_WORD_CONTENT" in codes(out)


def test_invalid_word_list_is_invalid_but_original_text_survives():
    out = relative(result("keep me", {"bad": "list"}))
    assert not out.valid and out.original_text == "keep me"
    assert "INVALID_WORD_LIST" in codes(out)


def test_invalid_mutable_context_is_detached_in_diagnostic_snapshot():
    invalid_start = [10.0]
    out = normalize_asr_result(result("keep me"), coordinates=Coordinates.CROP_RELATIVE,
                               crop=CropBounds(invalid_start, 12.0))
    invalid_start.append(20.0)
    assert not out.valid and out.crop.start_s is None
    assert out.original_text == "keep me" and "INVALID_CROP" in codes(out)
