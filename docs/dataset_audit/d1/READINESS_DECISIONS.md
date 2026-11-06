# D1 — Quy tắc readiness và phạm vi cho phép

Nguồn machine-readable cuối: `artifacts/dataset_audit/d1/full/readiness_decisions.jsonl`, `readiness_by_dataset.json`, `audited_inventory.jsonl`. Các tệp không có tiền tố `audited_` hoặc `final_` là lớp kết quả cơ sở, chưa ghép cảnh báo codec và xung đột reference. Không lấy số lượng “conditional” trong `summary.json` để thay cho quyết định cuối.

`unique_usable_duration_s` là duration decode được sau dedup, gồm cả nội dung quarantine; không phải duration đã được phê duyệt scoring. Count cuối: B 25.534 file (25.505 audio + 29 metadata), C 83 audio canonical, D 34.631 bản sao, E 1 M4A, A 0.

## Quy tắc

| Loại | Điều kiện D1 | Cách sử dụng |
|---|---|---|
| A — ACCEPTED FOR CONTROLLED EVALUATION | Cần kỹ thuật hợp lệ, nhãn tin cậy độc lập, nguồn/quyền đáp ứng mục đích đã nêu | **0 sample**: không có bằng chứng nghe độc lập và receipt quyền đủ để cấp A |
| B — CONDITIONALLY USABLE | Decode được; chưa đủ tin cậy nhãn/quyền; không có blocker cụ thể cần quarantine | Chẩn đoán decode, batch/chunk I/O; accuracy chỉ là ứng viên sau review. Không tự cấp quyền benchmark |
| C — QUARANTINED | Cảnh báo phục hồi codec, cùng byte khác PCM/reference, template chưa điền, nhãn no-speech chưa xác nhận, nghi mismatch 011477 hoặc interval sai | Không vào scored evaluation; có thể phân tích kỹ thuật có gắn cờ |
| D — EXCLUDED | Decode xác nhận invalid, hoặc bản sao byte trùng được loại khỏi tập sample độc lập | Không xóa file. D của duplicate không có nghĩa waveform hỏng hay quyền bị từ chối |
| E — NOT VERIFIED | Decoder hiện có không xác minh được hoặc không đủ bằng chứng | Giữ nguyên, ghi rõ dependency/nguồn/nhãn cần bổ sung |

Quiet/noise, peak overshoot của MP3, Unicode NFD và tên extension khác chuẩn chỉ là chỉ báo cần xem xét; không tự coi audio vô dụng. Gaps trong nhãn speech-only có thể là silence hợp lệ. Prediction duration là độ dài segment, không phải độ dài file; công cụ phân biệt hai ý nghĩa này. Interval FPT nhiều đoạn và scientific notation được giữ riêng, không nội suy word timestamp.

Mỗi dataset có các chiều riêng: technical integrity, annotation completeness, annotation trustworthiness, licensing, contamination, relevance, reproducibility và speaker/session independence. Không cộng thành điểm chất lượng chung. Dataset metadata có thể parse được nhưng không phải một corpus audio được chấp nhận.

## Quyết định theo tập

- **FPT local:** dùng có điều kiện cho kiểm tra kỹ thuật sau dedup; reference chưa xác minh bằng nghe. Nhóm byte trùng nhưng khác text và nhóm codec cảnh báo phải cách ly. WER/CER độc lập của S01/S02 bị chặn bởi công bố overlap training ở mức corpus. Mọi kết quả chẩn đoán sau này phải ghi hạn chế này.
- **Pilot mixed:** kỹ thuật decode được, nhưng reference template chưa hoàn thiện; quarantine khỏi scored evaluation. Kiểm tra chunk ở 8/16 kHz và hình học projection có thể dùng dưới trạng thái provisional. Không chuyển prediction hoặc energy pseudo-label thành human truth.
- **Pilot clean:** waveform dẫn xuất phục vụ I/O/đối chiếu theo timeline; thiếu transcript gắn trực tiếp và thiếu speaker turns. Chưa phù hợp chấm lexical accuracy hoặc DER.
- **M4A không rõ nguồn:** NOT VERIFIED. Không biết duration khi decoder không hỗ trợ; không coi là corrupt hoặc meeting thật từ filename.
- **Metadata/notes:** giữ làm bằng chứng nguồn, không tăng số sample audio.

## Gate cho phase actual-model tiếp theo

Chưa có subset nào được D1 tự động phê duyệt benchmark. Sau review và kiểm quyền, có thể xem xét: (1) FPT canonical không có blocker để chẩn đoán trong miền đã thấy; (2) các no-speech đã được người nghe xác nhận để đánh giá hallucination; (3) pilot 8/16 kHz có reference hoàn thiện cho integration/segmentation. Không dùng những tập này thay cho corpus meeting nhiều speaker, overlap hoặc 30–180 phút. Không nối các clip ngắn rồi gọi đó là bằng chứng meeting thực.

**Bước tiếp theo chính — PROPOSED:** giải quyết review queue 160 mẫu cùng bằng chứng nguồn/quyền, ưu tiên codec và cùng audio khác reference. Kết quả review phải lưu reviewer, ngày, file hash, source-line của từng reference, verdict và lý do; chỉ sửa nhãn trong phase được cho phép sau này. D1 dừng sau báo cáo, không tự bắt đầu evaluation.
