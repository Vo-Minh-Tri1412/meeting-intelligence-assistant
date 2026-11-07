# D1 — Ma trận kiểm thử và tái lập

## Lệnh

Chạy từ `C:\file\meeting-intelligence-assistant`, với dependency đã có trong môi trường, không sync/install:

```powershell
uv run --locked --no-sync py -m pytest tests/integration/test_d1_dataset_audit.py -q -o addopts=''
uv run --locked --no-sync ruff check scripts/audit_datasets_d1.py scripts/verify_decoder_diagnostics_d1.py scripts/finalize_dataset_audit_d1.py tests/integration/test_d1_dataset_audit.py
uv run --locked --no-sync scripts/audit_datasets_d1.py --config artifacts/dataset_audit/d1/local_roots.json --output artifacts/dataset_audit/d1/full --workers 4
uv run --locked --no-sync scripts/verify_decoder_diagnostics_d1.py --audit-dir artifacts/dataset_audit/d1/full
uv run --locked --no-sync scripts/verify_decoder_diagnostics_d1.py --audit-dir artifacts/dataset_audit/d1/full --repeatability-only
uv run --locked --no-sync scripts/finalize_dataset_audit_d1.py --audit-dir artifacts/dataset_audit/d1/full
```

Config local giữ absolute roots; source code chỉ nhận cấu hình. Chạy core lần hai với cùng code/tool versions sẽ rehash nguồn và tái dùng decode theo content hash. Tệp inventory/review được sắp xếp xác định; thời gian chạy trong summary/environment không phải dữ liệu so sánh byte-determinism. Thay code/tool version vô hiệu hóa cache một cách bảo thủ.

## Tiny-fixture integration tests

| Test | Bằng chứng bảo vệ |
|---|---|
| `test_d1_corrupt_missing_unicode_annotations_and_duplicates` | WAV lỗi, thiếu target, Unicode NFD, interval đảo, exact duplicate, SHA nguồn không đổi |
| `test_d1_deterministic_inventory_and_safe_incremental_decode` | Inventory/review giống byte giữa hai lượt; cache tái sử dụng; đổi byte của fixture chỉ decode lại một nhóm |
| `test_d1_refuses_output_inside_source_and_scoped_paths` | Chặn output lồng nguồn và reference thoát scope |
| `test_d1_no_text_self_validation_or_invented_speaker` | Không nâng reference thành verified, không bịa speaker, không tự gán accepted |
| `test_d1_structural_timing_and_strict_encoding` | Timestamp âm/ngoài duration, encoding không hợp lệ |
| `test_d1_serial_decoder_reports_failure_and_success` | Decoder thành công và lỗi được phân loại riêng, đếm đúng sample |
| `test_d1_finalizer_quarantines_codec_warnings_without_accepting_labels` | Cảnh báo codec dẫn đến quarantine; mọi approved scored count vẫn bằng 0 |
| `test_d1_detects_identical_audio_across_manifest_splits` | Same content dev/test được báo trong split audit |
| `test_d1_negative_utterance_time_and_malformed_rttm_do_not_abort` | Parser giữ dấu âm, malformed RTTM thành structured failure thay vì hủy toàn lượt |
| `test_d1_windows_reparse_directory_is_inventory_only` | Mô phỏng thuộc tính reparse Windows: chỉ inventory link, không đi theo junction |
| `test_d1_multi_interval_exponents_and_segment_duration_are_not_corrupt` | Timestamp FPT nhiều interval và số mũ; duration của predicted segment không bị nhầm thành duration toàn file |
| `test_d1_cache_replay_does_not_hide_historical_pcm_disagreement` | So lịch sử PCM, fresh decode ×3, rehash before/after và quarantine khi cùng byte khác PCM |

Kết quả cuối và stdout/stderr thực tế nằm trong `TEST_LOGS.txt` cùng thư mục và log lớn ở `artifacts/dataset_audit/d1/`. Đây là test công cụ audit, không phải test độ chính xác ASR/VAD/diarization. Không chạy lại benchmark của các phase cũ.

## Phạm vi full-data

- Toàn bộ file trong các root khai báo: hash theo block 1 MiB, không theo symlink/junction.
- Mỗi byte-content audio khác nhau: đọc toàn bộ sample theo block; alias tái dùng đúng SHA-256, không dùng size/mtime để đoán duplicate.
- MP3: thêm lượt serial bắt C stderr riêng từng content, tránh gán nhầm cảnh báo giữa worker.
- Annotation thực có: TXT utterance, CSV, JSONL, JSON metadata. Không có corpus RTTM/CTM/SRT/VTT thực để xác nhận chất lượng annotation các định dạng đó. RTTM lỗi chỉ được kiểm bằng fixture.
- Re-audit: rehash toàn bộ nguồn, so manifest/review, kiểm cache và trạng thái nguồn. Chặn output lồng vào source.
- So cache qua ba lượt: một nhóm PCM khác nhau; kiểm riêng ba fresh serial decode cũng không đồng nhất. Canonical được quarantine; chi tiết `decode_repeatability.json`. Cache replay giống byte không phải bằng chứng fresh decode bất biến.
- Snapshot bảo vệ source/tests/config trước D1 và kiểm lại cuối phase; không stage hoặc thay đổi merge.

## Giới hạn

Chưa nghe đối chiếu audio–text; không xác nhận accent/domain/speaker từ âm lượng hoặc filename. Không có ffmpeg/ffprobe trên PATH; codec ngoài soundfile có thể NOT VERIFIED. Header/truncation kiểm được trong giới hạn decoder hiện có, không phải kiểm định mọi bitstream. Chỉ số RMS/quiet/clipping là heuristic. Near-duplicate dùng energy-shape shortlist, không chứng minh không còn bản gần trùng.

Lượt audit đầu bị dừng ở cập nhật annotation do thiếu SQLite index; index đã bổ sung và full audit chạy lại. Log phiên đầu có phần output tool bị truncate, không được gọi là raw log hoàn chỉnh. Lượt hoàn chỉnh ghi stdout/stderr vào file riêng. Không có inference, huấn luyện hoặc chấm WER/CER/DER trong D1.
