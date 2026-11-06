# D1 — Provenance, quyền sử dụng và contamination

Ngày đối chiếu: 2026-11-06. Chỉ truy vấn trang công khai; không tải dataset/checkpoint, không gửi audio hoặc transcript địa phương ra ngoài.

## 1. Nguồn FPT và bản sao địa phương

**VERIFIED — công bố nguồn:** [Mendeley FOSD v4](https://data.mendeley.com/datasets/k9sxg2twv4/4), DOI `10.17632/k9sxg2twv4.4`, ngày 31-07-2020, Duc Chung Tran tổng hợp. Mô tả 25.921 MP3 tiếng Việt (~30 giờ), transcript UTF-8 và start/end, từ ba bộ FPT năm 2018.

Trang có FPT Public License (kể cả thương mại; giữ thông báo bản quyền/quyền và ghi thay đổi), đồng thời gắn CC BY 4.0. **LICENSE REVIEW REQUIRED:** chưa có receipt/checksum xác nhận version local; không tự đồng nhất hai thông báo, cấp quyền phân phối lại hoặc áp quyền FPT cho M4A.

**VERIFIED — local:** tên file và transcript được đối chiếu, SHA-256 được tính toàn bộ, alias được phát hiện theo byte/PCM. **UNVERIFIED:** version phát hành chính xác, quy trình thu âm từng clip, accent/nhân khẩu học, speaker/session, tính đúng nội dung transcript. Nhãn `clean_speech`/`natural_conversation` trong benchmark là lựa chọn heuristic của script local, không chứng minh môi trường thu âm hay hội thoại thật.

## 2. Pilot dẫn xuất

**VERIFIED — local:** `pilot_manifest.csv`, `generate_clean_ground_truth.py`, guideline và các CSV được kiểm tra. Bộ mixed/clean được tạo từ utterance FPT và vật liệu nhiễu; source utterance, seed, sample rate và split nằm trong manifest. Không có receipt riêng cho mọi thành phần nhiễu hoặc phê duyệt human annotation trong bằng chứng được audit.

`annotation_template.csv` còn placeholder. `clean_ground_truth.csv` là nhãn năng lượng do script tạo; `preannotation_silero.csv` là preannotation mô hình; prediction CSV là đầu ra VAD. Cả ba không trở thành nhãn người nghe chỉ vì tên file chứa “ground truth” hoặc “annotation”. Quyền của dẫn xuất cần theo dõi các thành phần và thông báo thay đổi. Trạng thái: **LICENSE REVIEW REQUIRED**, accuracy **NOT VERIFIED**.

## 3. Recording không rõ nguồn và metadata benchmark

M4A được nhận diện độc lập với FPT: publisher, ngôn ngữ, người nói, nội dung, thời lượng khi không decode được, quyền sử dụng và contamination đều **UNKNOWN**. Không nghe hoặc trích nội dung riêng tư; không gọi recording này là meeting thật chỉ từ tên file. Metadata dev/test là dẫn xuất chọn mẫu local, không phải split chính thức của FPT. Gắn nguồn bằng reference base của `ASR_Benchmark`, không ghép đường dẫn tương đối theo phỏng đoán.

## 4. Model thực tế và contamination

Đối chiếu external `ASR/backends/sherpa_streaming.py` (family S01), `sherpa_offline.py` (S02 và S01 offline), cùng `ASR_Benchmark/Research/MODEL_REGISTRY.md`. Đây là model family của backend dự án; audit không chạy model và không khẳng định checkpoint đang được MIA nạp ở runtime. MIA Phase 4 đã ghi thiếu các dependency model thực tế.

| Model / phạm vi | Bằng chứng công khai | Phân loại và hệ quả |
|---|---|---|
| S01 streaming, `hynt/Zipformer-30M-RNNT-Streaming-6000h` | [Model card — Training Data](https://huggingface.co/hynt/Zipformer-30M-RNNT-Streaming-6000h#-training-data) nêu FPT | **CONFIRMED ở mức corpus theo công bố nhà phát hành**; membership của từng file local **UNKNOWN**. Không dùng FPT/pilot dẫn xuất để tuyên bố generalization độc lập. |
| S02, `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` | [Model card — Training Data](https://huggingface.co/hynt/ZipFormer-150M-CR-CTC-RNNT-6000h#-training-data) nêu FPT | Cùng kết luận corpus-level; chưa có training-file manifest/hash đối chiếu local. |
| S01 offline, `hynt/Zipformer-30M-RNNT-6000h` | [Model card](https://huggingface.co/hynt/Zipformer-30M-RNNT-6000h) nêu FPT | Cùng ràng buộc FPT; không mở rộng kết luận sang model khác chỉ vì cùng kiến trúc. |
| PhoWhisper / Whisper | [README chính thức VinAI](https://github.com/VinAIResearch/PhoWhisper) nêu fine-tuning 844 giờ; bằng chứng đã đọc không cung cấp mapping FPT theo file | **UNKNOWN**, không phải “không contamination”. Truy cập paper OpenReview không xác minh được trong lượt audit; không suy diễn thành danh sách training đầy đủ. |

Model card S01/S02 gắn CC BY-NC-ND 4.0; đó là quyền của model, không phải giấy phép dataset. Không lấy giấy phép model để kết luận quyền audio hoặc ngược lại. Các tuyên bố training có thể thay đổi theo revision; chưa pin được revision và hash checkpoint local đối chiếu trực tiếp với card.

## 5. Quy tắc quyết định

Không có corpus nào được ghi “zero contamination”. Không có sample nào được chấp nhận để chấm điểm accuracy chỉ từ metadata. FPT có thể phục vụ kiểm tra chẩn đoán trong miền đã thấy sau khi giải quyết reference/quyền, nhưng kết quả phải ghi rõ overlap training theo công bố. Pilot có thể kiểm tra I/O, chunk, projection hình học theo reference tạm; không chứng minh DER, overlap speech hoặc chất lượng nội dung.

**PROPOSED:** ưu tiên nghe và xác nhận reference trong review queue; đồng thời tìm tập có nguồn/quyền và speaker/session độc lập để đánh giá generalization. Chưa có hành động tải dữ liệu hay bắt đầu evaluation trong D1.
