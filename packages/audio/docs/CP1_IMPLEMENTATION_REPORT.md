# CP1 — Internal ASR Result Normalization

**Verdict: PASS WITH LIMITATIONS — CP1 đã triển khai và kiểm thử; chưa kích hoạt production routing.**

Ngày kiểm chứng: 2026-11-05. Phạm vi chỉ gồm module normalization nội bộ, dedicated unit tests và tài liệu bằng chứng. Không triển khai CP2–CP6.

Bằng chứng: [terminal logs](CP1_TEST_LOGS.txt), [phase-only diff](CP1_GIT_DIFF.txt). Các test dưới đây là lần chạy mới, không dùng lại checkpoint 321 PASS.

## I. Repository state

- Repo: C:/file/meeting-intelligence-assistant.
- Branch: feat/audio-vad-pipeline.
- HEAD: 6b93a1a76a9950777e01f215559cd97620274e00.
- MERGE_HEAD: e1b7fb170463a6df8b8a10be6f83b1331dbe5199; merge vẫn chưa commit.
- Trước CP1 đã có staged merge, hai file resync diff chưa stage, integration tests/docs untracked và các file cá nhân ngoài phạm vi. Không reset/clean/stage/commit/push trong CP1.
- Checkout ngoài C:/file/VAD_ASR_Diarization vẫn là source ASR đang dirty; CP1 không sửa source đó.

### Git status trước CP1 (nguyên bản)

```text
Warning: truncated output (original token count: 3815)
Total output lines: 336

C:/file/meeting-intelligence-assistant
feat/audio-vad-pipeline
6b93a1a76a9950777e01f215559cd97620274e00
e1b7fb170463a6df8b8a10be6f83b1331dbe5199
M  .gitignore
A  docs/W2-Concept/main.pdf
A  packages/audio/docs/ASR_HANDOFF.md
A  packages/audio/docs/MERGE_VAD_ASR_DIARIZATION_STATUS.txt
M  packages/audio/pyproject.toml
M  packages/audio/src/meeting_audio/__init__.py
A  packages/audio/src/meeting_audio/adapters/__init__.py
A  packages/audio/src/meeting_audio/adapters/asr/__init__.py
A  packages/audio/src/meeting_audio/adapters/asr/faster_whisper.py
A  packages/audio/src/meeting_audio/adapters/asr/whisper_cpp.py
A  packages/audio/src/meeting_audio/adapters/audio_input/__init__.py
A  packages/audio/src/meeting_audio/adapters/audio_input/pcm_stream_source.py
A  packages/audio/src/meeting_audio/adapters/diarization/__init__.py
A  packages/audio/src/meeting_audio/adapters/diarization/embedding_extractors.py
A  packages/audio/src/meeting_audio/adapters/diarization/pyannote_adapter.py
A  packages/audio/src/meeting_audio/adapters/diarization/silero_vad_adapter.py
A  packages/audio/src/meeting_audio/adapters/factory.py
A  packages/audio/src/meeting_audio/application/__init__.py
A  packages/audio/src/meeting_audio/application/benchmark.py
A  packages/audio/src/meeting_audio/application/reconciliation_fsm.py
A  packages/audio/src/meeting_audio/application/ring_buffer.py
A  packages/audio/src/meeting_audio/application/segment_handoff.py
A  packages/audio/src/meeting_audio/application/sliding_window.py
A  packages/audio/src/meeting_audio/application/speaker_registry.py
A  packages/audio/src/meeting_audio/application/streaming_pipeline.py
A  packages/audio/src/meeting_audio/application/transcript_serializer.py
AM packages/audio/src/meeting_audio/application/vad_handoff_bridge.py
A  packages/audio/src/meeting_audio/application/word_speaker_aligner.py
D  packages/audio/src/meeting_audio/domain/.gitkeep
A  packages/audio/src/meeting_audio/domain/__init__.py
A  packages/audio/src/meeting_audio/domain/audio_slice.py
A  packages/audio/src/meeting_audio/domain/pipeline_config.py
A  packages/audio/src/meeting_audio/domain/segment_state.py
A  packages/audio/src/meeting_audio/domain/speaker_result.py
A  packages/audio/src/meeting_audio/domain/speaker_turn.py
A  packages/audio/src/meeting_audio/domain/speech_segment.py
A  packages/audio/src/meeting_audio/domain/waveform_buffer.py
A  packages/audio/src/meeting_audio/domain/word_result.py
D  packages/audio/src/meeting_audio/ports/.gitkeep
A  packages/audio/src/meeting_audio/ports/__init__.py
A  packages/audio/src/meeting_audio/ports/audio_source.py
A  packages/audio/src/meeting_audio/ports/speaker_diarizer.py
A  packages/audio/src/meeting_audio/ports/speaker_embedding.py
A  packages/audio/src/meeting_audio/ports/speech_recognizer.py
A  packages/audio/tests/adapters/test_asr_diarization_adapters.py
A  packages/audio/tests/adapters/test_audio_input_adapters.py
A  packages/audio/tests/unit/test_audio_slice.py
A  packages/audio/tests/unit/test_benchmark.py
A  packages/audio/tests/unit/test_canonical_fsm_benchmark.py
A  packages/audio/tests/unit/test_canonical_streaming_torture.py
A  packages/audio/tests/unit/test_diarization_benchmark_e2e.py
A  packages/audio/tests/unit/test_domain_models.py
A  packages/audio/tests/unit/test_embedding_extractors.py
A  packages/audio/tests/unit/test_pipeline_config.py
A  packages/audio/tests/unit/test_ports_mock.py
A  packages/audio/tests/unit/test_reconciliation_fsm.py
A  packages/audio/tests/unit/test_ring_buffer.py
A  packages/audio/tests/unit/test_segment_state.py
A  packages/audio/tests/unit/test_sliding_window.py
A  packages/audio/tests/unit/test_speaker_domain_ports.py
A  packages/audio/tests/unit/test_speaker_registry.py
A  packages/audio/tests/unit/test_speaker_result.py
A  packages/audio/tests/unit/test_speech_segment.py
A  packages/audio/tests/unit/test_streaming_pipeline.py
A  packages/audio/tests/unit/test_transcript_serializer.py
AM packages/audio/tests/unit/test_vad_handoff_bridge.py
A  packages/audio/tests/unit/test_waveform_buffer.py
A  packages/audio/tests/unit/test_word_result.py
A  packages/audio/tests/unit/test_word_speaker_aligner.py
M  pyproject.toml
M  uv.lock
?? .idea/
?? docs/W2-Concept/review-draft/
?? docs/audits/
?? docs/presentations/
?? graphify-out/
?? packages/audio/docs/INTEGRATION_PHASE_CHECKPOINT.txt
?? packages/audio/docs/INTEGRATION_PHASE_EVIDENCE_REPORT.md
?? packages/audio/docs/INTEGRATION_PHASE_GIT_DIFF.txt
?? packages/audio/docs/INTEGRATION_PHASE_TEST_LOGS.txt
?? packages/audio/docs/INTEGRATION_PHASE_TEST_MATRIX.md
?? packages/audio/tests/integration/
?? tmp/

```

## II. File change inventory

| File đầy đủ | Chức năng | Lý do / tác động |
|---|---|---|
| [C:/file/meeting-intelligence-assistant/packages/audio/src/meeting_audio/application/_asr_normalization.py](C:/file/meeting-intelligence-assistant/packages/audio/src/meeting_audio/application/_asr_normalization.py) | Pure normalization và frozen internal types | Giữ exact text, optional timing, explicit coordinates, provenance và coverage. Không import ASR checkout/model và không có production caller. |
| [C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py) | 56 parametrized unit cases | Fixtures xác định, không model, không audio file. |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/CP1_IMPLEMENTATION_REPORT.md](C:/file/meeting-intelligence-assistant/packages/audio/docs/CP1_IMPLEMENTATION_REPORT.md) | Báo cáo này | Semantics, ma trận, kết quả, giới hạn. |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/CP1_TEST_LOGS.txt](C:/file/meeting-intelligence-assistant/packages/audio/docs/CP1_TEST_LOGS.txt) | Log commands/stdout/stderr/exit codes | Có cả import failure và corrected run; không dựng output. |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/CP1_GIT_DIFF.txt](C:/file/meeting-intelligence-assistant/packages/audio/docs/CP1_GIT_DIFF.txt) | Diff cho hai file mới so với empty file | git diff bình thường không hiển thị untracked files; diff sinh từ nội dung thực bằng difflib, được ghi nhãn rõ. |

Các file merge/resync trước đó không được quy thành thay đổi CP1. Module ở đường dẫn _asr_normalization, không được re-export qua meeting_audio hoặc application/__init__.py. Không thêm dependency.

## III. Before / after

Production behavior trước/sau CP1 hoàn toàn giống nhau: fallback 120ms vẫn nằm trong bridge cũ. Chỉ có API nội bộ opt-in mới.

| Input fixture | Normalized output mới |
|---|---|
| text='  Xin  chào, Việt Nam!\\n', words=None | Giữ nguyên từng ký tự; text_present=True; words=None; timing=UNTIMED; coverage=NONE; valid=True. |
| text='Xin chào', word Xin có [0.1,0.3), chào không timing, crop [10,12) | Source timing giữ nguyên; Xin session=[10.1,10.3); chào vẫn None; timing=MIXED; không tạo duration; text giữ đầy đủ. |
| Numeric timing, không explicit provenance | provenance=UNKNOWN, không suy ra MODEL từ số hoặc backend name. |
| All words numeric nhưng không character mapping | coverage=UNKNOWN, kể cả join(words) trông giống text. |
| text='Xin chào cả nhà.', chỉ word Xin có exact span [0,3) | timing=TIMED nhưng coverage=PARTIAL. |
| Projected word [10.1,10.3), SESSION_ABSOLUTE | Session timing vẫn [10.1,10.3), không cộng 10s lần nữa. |
| Timestamp NaN/Inf/đảo interval/vượt crop | Invalid snapshot + Issue có code/index/detail; original text được giữ. Không clamp để làm có vẻ hợp lệ. |

Ví dụ internal call:

```python
from meeting_audio.application._asr_normalization import (
    Coordinates, CropBounds, normalize_asr_result,
)
normalized = normalize_asr_result(
    projected_result,
    coordinates=Coordinates.SESSION_ABSOLUTE,
    crop=CropBounds(10.0, 12.0, 16000, 160000, 192000),
)
# Chưa có consumer production; valid không phải quyền publish.
```

## IV. Exact internal data contract

### Types

| Type | Fields / semantics |
|---|---|
| Coordinates | CROP_RELATIVE hoặc SESSION_ABSOLUTE, bắt buộc truyền enum; không đoán từ giá trị numeric. |
| CropBounds | start_s, end_s; optional sample_rate/start_sample/end_sample theo nhóm all-or-none. Snapshot chỉ chứa scalar immutable. |
| Provenance | MODEL / ESTIMATED / UNAVAILABLE / UNKNOWN. Explicit per-word sidecar cung cấp bằng chứng nguồn; không tự đọc backend name để gán MODEL. |
| Timing | TIMED / UNTIMED / MIXED / INVALID. Khác với text coverage và provenance. |
| Coverage | COMPLETE / PARTIAL / NONE / UNKNOWN / INVALID. |
| Issue | code, optional word_index, detail immutable. |
| NormalizedWord | text, source start_s/end_s, session_start_s/session_end_s, timing, provenance, optional confidence, optional exact text_span. |
| NormalizedResult | original_text, text_present, source_segment_id, backend_name, coordinates, crop, optional tuple words, timing, coverage, tuple issues; valid/empty properties. |

### Function

```python
normalize_asr_result(
    result: object,
    *,
    coordinates: Coordinates,
    crop: CropBounds,
    provenance: Sequence[Provenance] | None = None,
    text_spans: Sequence[tuple[int, int] | None] | None = None,
) -> NormalizedResult
```

Input là object có attributes như ASRResult/ProjectedASRResult; không nhận dictionary payload/generator word list. words hỗ trợ list/tuple/None. Không copy whole ASR module và không tạo dependency tới checkout ngoài.

### Text và validity

- Text là string được snapshot nguyên bản; không strip, join, casefold hoặc normalize Unicode.
- Text rỗng '', text attribute vắng và text=None là ba trường hợp khác nhau. Vắng/None invalid, không bị đổi thành ''. text_present phân biệt attribute vắng với có giá trị None.
- Bad result data được biểu diễn bằng issues, giữ text hợp lệ để diagnostics; không có retry/quarantine/publication infrastructure.
- Wrong API invocation (coordinate enum sai, sidecar length/type sai) raise TypeError. Đây là lỗi gọi hàm, không phải missing evidence.
- Empty successful result nghĩa text=='' và words rỗng/None và không issues; không xác định acoustic silence.
- Empty text nhưng words có content là inconsistency, không phải successful silence.

### Provenance và confidence

- Thiếu cả hai timing: UNAVAILABLE. Có số nhưng không metadata nguồn: UNKNOWN.
- MODEL và ESTIMATED chỉ có khi caller explicit; normalizer không độc lập xác minh tính trung thực của caller.
- UNAVAILABLE + numeric hoặc MODEL + missing timing là provenance contradiction và invalid.
- Missing confidence giữ None. Invalid confidence không clamp/default; trả Issue và None. Confidence error làm result invalid nhưng không đổi numeric timing thành invalid hoặc làm coverage UNKNOWN thành INVALID một cách không liên quan.

### Coverage — chính xác tới mức nào?

- Không numeric alignment: NONE.
- Có numeric nhưng không reliable exact character spans: UNKNOWN.
- Caller cung cấp spans [start,end) theo Python Unicode code-point offsets, một slot/word, theo thứ tự không overlap. Mỗi span phải khớp text[span] == word.text nguyên văn.
- COMPLETE chỉ khi những timed spans đó phủ tất cả non-whitespace characters. Whitespace vẫn được giữ nguyên trong original_text; không cần thuộc token span.
- Punctuation chưa có mapping => PARTIAL. Tokenization khác mà không có mapping => UNKNOWN.
- NFC/NFD không được fuzzy-equate: token NFC không khớp text NFD sẽ invalid span. Token và span đều NFD chính xác có thể COMPLETE.
- COMPLETE xác nhận coverage ký tự của timed tokens, không xác nhận acoustic correctness. Estimated timing có thể có COMPLETE text coverage nhưng provenance vẫn ESTIMATED.
- Invalid crop/timing/span/provenance/data làm coverage INVALID. Confidence lỗi riêng không phủ định mapping ký tự đã xác nhận.

### Coordinate invariants

- Relative timing kiểm tra against legitimate crop; source timing được giữ và session timing chỉ cộng crop.start một lần.
- Absolute input giữ nguyên session timing; không thêm offset.
- Result có crop_start_time_s/crop_end_time_s được xử lý theo projected-result convention: không được khai báo CROP_RELATIVE; crop metadata phải đồng nhất với context.
- Một custom raw payload có các projected metadata fields nằm ngoài input assumption này.
- Context sample fields phải all-or-none, integer thật, sample_rate>0, start>=0, end>start; giây phải khớp sample/rate với atol=1e-12, rtol=0.
- Không resample, không quantize word timing sang sample, không clamp.
- Word zero-length được chấp nhận như upstream ASR contract; không mở rộng. Zero-length không phải evidence rằng word chiếm speech duration.
- Wrong/missing coordinate declaration không được tự đoán. Nếu caller cố tình khai báo sai mà numeric values vẫn nằm trong bounds và không có projected metadata, không thể chứng minh lỗi chỉ từ số; đó là giới hạn thông tin upstream.

## V. Test matrix — 56 cases thực thi

Mỗi dòng là exact pytest node ID trong focused log, exit 0. Expected/check lấy từ assertions của test hiện hành; giá trị parameter nằm trong node ID. Actual PASS nghĩa assertions hoàn tất; không phải model accuracy. Toàn bộ cases dùng fixtures/result objects trong bộ nhớ.

| Test ID | Expected/check được assert | Actual | Status |
|---|---|---|---|
| [test_s01_fully_timed_with_exact_character_evidence](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:38) | assert out.valid and out.timing is Timing.TIMED ; assert out.coverage is Coverage.COMPLETE ; assert out.original_text == "Xin chào!" ; assert out.words[0].session_start_s == 10.1 ; assert out.words[1].session_end_s == 10.9 ; assert out.words[0].provenance is Provenance.MODEL | Assertions matched fixture expectations | PASS |
| [test_s02_nonempty_text_without_word_list](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:49) | assert out.original_text == text and out.words is None ; assert out.valid and not out.empty ; assert out.timing is Timing.UNTIMED and out.coverage is Coverage.NONE ; assert out.source_segment_id == 17 and out.backend_name == "fixture" | Assertions matched fixture expectations | PASS |
| [test_s03_all_words_untimed_remain_missing](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:58) | assert out.valid and out.timing is Timing.UNTIMED ; assert out.coverage is Coverage.NONE ; assert all(w.start_s is None and w.end_s is None for w in out.words) ; assert all(w.session_start_s is None and w.confidence is None for w in out.words) ; assert all(w.provenance is Provenance.UNAVAILABLE for w in out.words) | Assertions matched fixture expectations | PASS |
| [test_s04_mixed_alignment_keeps_full_original_text](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:67) | assert out.valid and out.timing is Timing.MIXED ; assert out.coverage is Coverage.PARTIAL ; assert out.original_text == "Xin chào" ; assert out.words[1].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_s05_partial_pair_is_invalid_not_unavailable[None-0.3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:77) | assert not out.valid and out.coverage is Coverage.INVALID ; assert out.timing is Timing.INVALID ; assert "PARTIAL_TIMESTAMP_PAIR" in codes(out) ; assert out.original_text == "Xin" ; assert out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_s05_partial_pair_is_invalid_not_unavailable[0.1-None]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:77) | assert not out.valid and out.coverage is Coverage.INVALID ; assert out.timing is Timing.INVALID ; assert "PARTIAL_TIMESTAMP_PAIR" in codes(out) ; assert out.original_text == "Xin" ; assert out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_s06_outside_crop_is_invalid_and_never_clamped[-0.1-0.3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:87) | assert not out.valid and out.coverage is Coverage.INVALID ; assert out.words[0].start_s == start and out.words[0].end_s == end ; assert out.words[0].session_end_s is None ; assert out.original_text == "Xin" | Assertions matched fixture expectations | PASS |
| [test_s06_outside_crop_is_invalid_and_never_clamped[1.9-2.1]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:87) | assert not out.valid and out.coverage is Coverage.INVALID ; assert out.words[0].start_s == start and out.words[0].end_s == end ; assert out.words[0].session_end_s is None ; assert out.original_text == "Xin" | Assertions matched fixture expectations | PASS |
| [test_s15_full_text_with_only_partial_word_coverage](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:95) | assert out.valid and out.timing is Timing.TIMED ; assert out.coverage is Coverage.PARTIAL ; assert out.original_text == "Xin chào cả nhà." | Assertions matched fixture expectations | PASS |
| [test_numeric_timestamps_do_not_establish_model_provenance_or_coverage](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:102) | assert out.valid and out.words[0].provenance is Provenance.UNKNOWN ; assert out.coverage is Coverage.UNKNOWN ; assert out.words[0].confidence is None | Assertions matched fixture expectations | PASS |
| [test_explicit_estimated_provenance_survives_exact_coverage](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:109) | assert out.valid and out.coverage is Coverage.COMPLETE ; assert out.words[0].provenance is Provenance.ESTIMATED | Assertions matched fixture expectations | PASS |
| [test_invalid_numeric_timing_has_explicit_diagnostics[nan-0.3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:117) | assert not out.valid and out.timing is Timing.INVALID ; assert "INVALID_TIMESTAMP_NUMBER" in codes(out) ; assert out.original_text == "Xin" and out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_invalid_numeric_timing_has_explicit_diagnostics[0.1-inf]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:117) | assert not out.valid and out.timing is Timing.INVALID ; assert "INVALID_TIMESTAMP_NUMBER" in codes(out) ; assert out.original_text == "Xin" and out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_invalid_numeric_timing_has_explicit_diagnostics[-inf-0.3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:117) | assert not out.valid and out.timing is Timing.INVALID ; assert "INVALID_TIMESTAMP_NUMBER" in codes(out) ; assert out.original_text == "Xin" and out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_invalid_numeric_timing_has_explicit_diagnostics[True-0.3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:117) | assert not out.valid and out.timing is Timing.INVALID ; assert "INVALID_TIMESTAMP_NUMBER" in codes(out) ; assert out.original_text == "Xin" and out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_invalid_numeric_timing_has_explicit_diagnostics[0.1-0.3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:117) | assert not out.valid and out.timing is Timing.INVALID ; assert "INVALID_TIMESTAMP_NUMBER" in codes(out) ; assert out.original_text == "Xin" and out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_reversed_timing_is_not_repaired](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:124) | assert "INVALID_TIMESTAMP_INTERVAL" in codes(out) ; assert out.words[0].start_s == 0.8 and out.words[0].end_s == 0.2 | Assertions matched fixture expectations | PASS |
| [test_zero_duration_point_is_supported_without_expansion](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:130) | assert out.valid and out.words[0].session_start_s == out.words[0].session_end_s == 10.1 | Assertions matched fixture expectations | PASS |
| [test_empty_success_is_not_missing_text[None]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:136) | assert out.valid and out.empty and out.text_present and out.original_text == "" | Assertions matched fixture expectations | PASS |
| [test_empty_success_is_not_missing_text[words1]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:136) | assert out.valid and out.empty and out.text_present and out.original_text == "" | Assertions matched fixture expectations | PASS |
| [test_missing_and_none_text_are_distinct_from_empty[value0-MISSING_TEXT-False]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:143) | assert not out.valid and not out.empty and out.text_present is present ; assert out.original_text is None and code in codes(out) | Assertions matched fixture expectations | PASS |
| [test_missing_and_none_text_are_distinct_from_empty[value1-INVALID_TEXT-True]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:143) | assert not out.valid and not out.empty and out.text_present is present ; assert out.original_text is None and code in codes(out) | Assertions matched fixture expectations | PASS |
| [test_unicode_normalization_is_never_applied_to_original_text](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:149) | assert out.original_text == nfd and out.original_text != nfc ; assert "INVALID_TEXT_SPAN" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_punctuation_without_alignment_prevents_complete_coverage](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:157) | assert out.valid and out.coverage is Coverage.PARTIAL and out.original_text == "Xin!" | Assertions matched fixture expectations | PASS |
| [test_whitespace_gaps_are_exactly_preserved_with_complete_lexical_coverage](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:162) | assert out.valid and out.coverage is Coverage.COMPLETE ; assert out.original_text == "  Xin \n" | Assertions matched fixture expectations | PASS |
| [test_no_fuzzy_or_join_based_coverage_inference](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:168) | assert out.valid and out.coverage is Coverage.UNKNOWN | Assertions matched fixture expectations | PASS |
| [test_invalid_character_offsets_never_confirm_coverage[spans0]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:174) | assert not out.valid and "INVALID_TEXT_SPAN" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_invalid_character_offsets_never_confirm_coverage[spans1]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:174) | assert not out.valid and "INVALID_TEXT_SPAN" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_invalid_character_offsets_never_confirm_coverage[spans2]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:174) | assert not out.valid and "INVALID_TEXT_SPAN" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_invalid_character_offsets_never_confirm_coverage[spans3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:174) | assert not out.valid and "INVALID_TEXT_SPAN" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_input_snapshot_is_deeply_detached_and_output_frozen](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:179) | assert source == before ; assert out.words[0].text == "Xin" and out.words[0].text_span == (0, 3) ; assert out.words[0].confidence == 0.7 | Assertions matched fixture expectations | PASS |
| [test_repeated_normalization_is_deterministic](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:196) | assert relative(source) == relative(source) | Assertions matched fixture expectations | PASS |
| [test_session_absolute_input_never_receives_crop_offset_twice](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:201) | assert out.valid and out.words[0].session_start_s == 10.1 ; assert out.words[0].start_s == 10.1 | Assertions matched fixture expectations | PASS |
| [test_projected_metadata_cannot_be_declared_crop_relative](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:209) | assert not out.valid and "PROJECTED_COORDINATE_MISMATCH" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_conflicting_crop_metadata_is_invalid](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:216) | assert "CROP_METADATA_MISMATCH" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_invalid_crop_or_sample_metadata_retains_text[crop0]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:226) | assert not out.valid and out.original_text == "keep me" and out.coverage is Coverage.INVALID | Assertions matched fixture expectations | PASS |
| [test_invalid_crop_or_sample_metadata_retains_text[crop1]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:226) | assert not out.valid and out.original_text == "keep me" and out.coverage is Coverage.INVALID | Assertions matched fixture expectations | PASS |
| [test_invalid_crop_or_sample_metadata_retains_text[crop2]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:226) | assert not out.valid and out.original_text == "keep me" and out.coverage is Coverage.INVALID | Assertions matched fixture expectations | PASS |
| [test_invalid_crop_or_sample_metadata_retains_text[crop3]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:226) | assert not out.valid and out.original_text == "keep me" and out.coverage is Coverage.INVALID | Assertions matched fixture expectations | PASS |
| [test_invalid_crop_or_sample_metadata_retains_text[crop4]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:226) | assert not out.valid and out.original_text == "keep me" and out.coverage is Coverage.INVALID | Assertions matched fixture expectations | PASS |
| [test_invalid_confidence_is_not_clamped_or_defaulted[nan]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:232) | assert not out.valid and "INVALID_CONFIDENCE" in codes(out) ; assert out.words[0].confidence is None ; assert out.timing is Timing.TIMED and out.coverage is Coverage.UNKNOWN | Assertions matched fixture expectations | PASS |
| [test_invalid_confidence_is_not_clamped_or_defaulted[inf]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:232) | assert not out.valid and "INVALID_CONFIDENCE" in codes(out) ; assert out.words[0].confidence is None ; assert out.timing is Timing.TIMED and out.coverage is Coverage.UNKNOWN | Assertions matched fixture expectations | PASS |
| [test_invalid_confidence_is_not_clamped_or_defaulted[-0.1]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:232) | assert not out.valid and "INVALID_CONFIDENCE" in codes(out) ; assert out.words[0].confidence is None ; assert out.timing is Timing.TIMED and out.coverage is Coverage.UNKNOWN | Assertions matched fixture expectations | PASS |
| [test_invalid_confidence_is_not_clamped_or_defaulted[1.1]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:232) | assert not out.valid and "INVALID_CONFIDENCE" in codes(out) ; assert out.words[0].confidence is None ; assert out.timing is Timing.TIMED and out.coverage is Coverage.UNKNOWN | Assertions matched fixture expectations | PASS |
| [test_invalid_confidence_is_not_clamped_or_defaulted[True]](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:232) | assert not out.valid and "INVALID_CONFIDENCE" in codes(out) ; assert out.words[0].confidence is None ; assert out.timing is Timing.TIMED and out.coverage is Coverage.UNKNOWN | Assertions matched fixture expectations | PASS |
| [test_provenance_must_be_consistent_with_timing_availability](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:239) | assert "PROVENANCE_CONTRADICTION" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_bad_invocation_metadata_raises_instead_of_guessing](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:244) |  | Assertions matched fixture expectations | PASS |
| [test_exact_crop_endpoints_are_valid_in_both_coordinate_systems](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:253) | assert raw.valid and absolute.valid ; assert raw.words[0].session_start_s == absolute.words[0].session_start_s == 10.0 ; assert raw.words[0].session_end_s == absolute.words[0].session_end_s == 12.0 | Assertions matched fixture expectations | PASS |
| [test_absolute_timing_before_crop_is_rejected_not_shifted](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:262) | assert not out.valid and "TIMESTAMP_OUTSIDE_CROP" in codes(out) ; assert out.words[0].start_s == 0.1 and out.words[0].session_start_s is None | Assertions matched fixture expectations | PASS |
| [test_exact_nfd_character_mapping_can_confirm_text_coverage](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:269) | assert out.valid and out.coverage is Coverage.COMPLETE ; assert out.original_text == text and out.words[0].text == text | Assertions matched fixture expectations | PASS |
| [test_tokenization_difference_without_character_mapping_stays_unknown](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:276) | assert out.valid and out.coverage is Coverage.UNKNOWN ; assert out.original_text == "Việt-Nam" | Assertions matched fixture expectations | PASS |
| [test_overlapping_character_spans_are_invalid](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:282) | assert not out.valid and "INVALID_TEXT_SPAN" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_declared_model_without_timestamps_is_a_provenance_error](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:288) | assert not out.valid and "PROVENANCE_CONTRADICTION" in codes(out) ; assert out.words[0].start_s is None | Assertions matched fixture expectations | PASS |
| [test_word_content_cannot_turn_empty_text_into_successful_silence](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:294) | assert not out.valid and not out.empty and out.original_text == "" ; assert "EMPTY_TEXT_WITH_WORD_CONTENT" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_invalid_word_list_is_invalid_but_original_text_survives](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:300) | assert not out.valid and out.original_text == "keep me" ; assert "INVALID_WORD_LIST" in codes(out) | Assertions matched fixture expectations | PASS |
| [test_invalid_mutable_context_is_detached_in_diagnostic_snapshot](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_asr_normalization.py:306) | assert not out.valid and out.crop.start_s is None ; assert out.original_text == "keep me" and "INVALID_CROP" in codes(out) | Assertions matched fixture expectations | PASS |

## VI. Actual terminal results

| Nhóm | Command | Actual result | Exit |
|---|---|---|---:|
| Focused final | uv run --locked --no-sync pytest packages/audio/tests/unit/test_asr_normalization.py -vv --tb=short | 56 passed in 0.37s | 0 |
| ASR contract first attempt | uv run --locked --no-sync pytest C:/file/VAD_ASR_Diarization/tests/test_asr_adapter_architecture.py -vv --tb=short | Collection error: ModuleNotFoundError ASR | 1 |
| ASR contract corrected | PYTHONPATH=C:/file/VAD_ASR_Diarization; same pytest target with -o addopts= -vv | 14 passed in 1.43s | 0 |
| Audio package | MIA_VAD_ASR_SOURCE_ROOT=C:/file/VAD_ASR_Diarization; pytest packages/audio/tests -o addopts= -q | 363 passed in 3.29s | 0 |
| Full repository | Same source-root env; pytest -o addopts= -q | 377 passed in 3.41s | 0 |
| Audio lint | uv run --locked --no-sync ruff check packages/audio --output-format concise | All checks passed! | 0 |
| Whitespace | git diff --check; git diff --cached --check | Empty output | 0 |
| Actual object compatibility probe | Actual ASRResult -> actual projector -> normalization | Mixed timing / UNKNOWN numeric / missing timing preserved; no inference | 0 |

377 includes the 56 new cases and the 8 opt-in cross-checkout integration cases; counts across rows overlap. The 14 external contract tests are a separate invocation, not part of default MIA collection. Quiet exploratory runs and earlier 47/55-case iterations are distinguished in the log.

**Audio sources:** No audio file from C:/file/VAD_ASR_Diarization/test_data was used. CP1 unit tests use deterministic result records. External ASR contract tests use their synthetic waveform fixtures/FakeASRBackend; the actual-object probe uses a zero NumPy waveform and explicit ASRResult. Existing cross-checkout integration cases use synthetic harmonics and fake acoustic decoding. No new ASR model, WER/CER/DER or real-audio accuracy result is claimed.

First diff export failed because Windows stdout default cp1252 could not print Vietnamese test source; UTF-8 export then succeeded. This was an evidence-export error, not a product test failure, and is disclosed in CP1_TEST_LOGS.txt.

## VII. Git evidence / API preservation

CP1_GIT_DIFF.txt includes the complete additions for both untracked code/test files. The normal tracked git diff --stat still shows only the earlier resync changes; untracked CP1 files are not falsely omitted from phase inventory.

44 pre-existing production/contract/dependency files were hashed, including audio source, shared contract source, package/root manifests and uv.lock. Before and after digest:

```text
2e05d3791be834dcc5361807c02e45a848e79b6ef1b2b788365e234fb9fe14ea
```

Byte identity is stronger than an argument-signature-only comparison for those files: existing public signatures, return declarations, model choices, inference strategy, ports, serializer, FSM and dependency manifests are unchanged during CP1. The new module is not re-exported. Earlier resync/test blob hashes also match their checkpoint. No existing source/test file was edited in CP1.

git diff --check and staged counterpart are clean, but do not inspect untracked files. New CP1 Python files are covered by audio Ruff; a direct whitespace scan of CP1 artifacts is recorded at final verification. No staging was performed.

## VIII. Known limitations

- No production caller is wired. CP1 does not remove the existing 120ms fallback or synthesized adapter timing. It creates a representation to support later remediation.
- Existing upstream contracts have no trustworthy timing provenance or exact character spans. Normalization therefore normally returns numeric UNKNOWN provenance / UNKNOWN coverage unless caller supplies explicit evidence.
- Caller-provided MODEL/span evidence is validated structurally/exactly, not against acoustic waveform truth.
- Missing alignment and invalid alignment are separate; invalid results are diagnostic snapshots and do not authorize publication.
- Only completed structural ASRResult/ProjectedASRResult shapes are in scope. Inference failure/retry, dict/wire payloads, source/window identity validation, speaker state and lifecycle are later checkpoints.
- Source segment ID/backend strings are retained when supported; no CP2 identity/ordering/dedup semantics are added.
- Text coverage does not establish tokenization quality, phonetic alignment or multi-speaker accuracy. Python code-point spans are not UTF-8 byte offsets or UTF-16 client offsets.
- Valid crop/sample metadata is frozen. Invalid mutable context is detached and recorded diagnostically; raw non-finite/type-invalid timing becomes None in numeric fields with explicit INVALID state and raw repr diagnostic, rather than valid-looking zero.
- Result bounds/provenance may still be unknowable if a caller lies about a raw payload that lacks distinguishing metadata. Explicit coordinate declaration prevents default guessing, not information-theoretically impossible verification.
- The unfinished merge and external dirty checkout remain. No release/deployment readiness statement is made.

## IX. Phase recommendation

**PASS WITH LIMITATIONS for CP1 only.** Acceptance criteria are demonstrated by the focused tests, actual contract/projector regression, package/full-suite runs and protected-file comparison. Upstream provenance/coverage gaps remain explicitly UNKNOWN rather than fabricated.

Stop after CP1. Await architecture review; no automatic CP2 work, port extension, routing, FSM change, model inference or commit/push.

Documents/source inspected before editing: INTEGRATION_PHASE_CHECKPOINT.txt, current bridge, existing crop/ASR contracts and projector, test_asr_adapter_architecture.py, test_speech_segment.py, public WordResult/TranscriptSegment, manifests and Git state.

