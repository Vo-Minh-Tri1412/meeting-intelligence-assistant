# D1 — Case coverage

Tất cả con số dưới là **technical/provisional candidates**, không phải mẫu đã được chấp nhận chấm điểm. Mọi `approved_scored_samples` và `approved_scored_duration_s` bằng 0. Matrix chi tiết 50 dòng gồm count, duration, annotation requirement, confidence và limitation: `artifacts/dataset_audit/d1/full/case_coverage.csv/json`.

| Family | Candidate có bằng chứng | Nhãn / giới hạn |
|---|---|---|
| Vietnamese ASR lexical | FPT 25.061 canonical, 104.403,513 s | Có text và không có blocker đã phát hiện; chưa nghe, chưa đủ quyền/version trace, không independent S01/S02 |
| VAD robustness | FPT 25.566 / 106.919,3725 s; mixed pilot 11 / 69,1 s | Interval utterance hoặc pseudo/preannotation; không phải activity truth được người nghe xác nhận |
| Timestamp/projection | Cùng pool timed nói trên | Kiểm hình học trong duration; không word timestamps, không chứng minh phụ âm/onset được đánh dấu đúng |
| Diarization | 0 sample được xác nhận đủ speaker-turn truth | Không có speaker ID/turn ground truth để chấm DER |
| Overlap speech | 0 sample có overlap truth | Không suy đoán overlap từ nhiều utterance hoặc mixture noise |
| Streaming segmentation I/O | FPT 747 native 16 kHz / 6.223,428 s; mixed 11 và clean 11, mỗi bộ 69,1 s | Pilot mỗi bộ 5 × 8 kHz + 6 × 16 kHz; không tự resample hoặc gọi I/O là ASR accuracy/latency |
| Batch/offline decode I/O | FPT 25.566; pilot 22 | Waveform pool decode được, gồm cả nhóm bị quarantine khỏi scoring; M4A loại khỏi số này |
| Long meeting 30–180 phút | 0 recording thực đã xác minh | FPT max 48,389625 s; pilot max 7,3 s; M4A duration/content UNKNOWN |
| Multi-speaker conversation | 0 sample có nhãn đủ tin cậy | Các category local hoặc nhiều source utterance không chứng minh số speaker/hội thoại thật |
| Noise robustness | 11 mixed pilot / 69,1 s, theo construction claim | Nhiễu tổng hợp/ghép và nguồn noise dùng chung; không thay thế noise meeting thật hoặc independence |

Format, duration distribution, sample-rate/channel distribution và transcript completeness: `audit_statistics.json` / `readiness_by_dataset.json`. FPT canonical gồm 24.819 file 48 kHz và 747 file 16 kHz, toàn bộ mono; không có native FPT 8 kHz được tìm thấy trong phạm vi này.

Region/accent, giới/tuổi, speaker/session, read/conversational domain và môi trường giữ UNKNOWN khi không có nguồn đáng tin. Cờ quiet/peak/RMS không được dùng để gán identity hoặc accent. Metadata 29 file không tạo thêm coverage audio; M4A không decode được không được tính là meeting hay sample không speech.
