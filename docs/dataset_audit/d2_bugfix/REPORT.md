# D2 bugfix — Playback và giao diện review

## Kết luận đã xác minh

Mẫu đầu **`test_data:mp3/FPTOpenSpeechData_Set002_V0.1_010570.mp3` giải mã thành tín hiệu hoàn toàn bằng 0**: cả libsndfile khi đọc file/HTTP bytes và decoder trình duyệt đều cho peak=0, RMS=0. Đây là nguyên nhân đủ giải thích không có tiếng dù thanh tiến độ chạy. Không tạo tiếng giả, tăng gain hoặc thay file để che kết quả này.

Đặc tính đo được: 59.757 byte; SHA-256 `961a4946d0b9012e1e166fe4239c8a91d19435f7806dc41d604783565982d2d9`; mono, 48.000 Hz, 358.272 sample, duration decoded **7,464 s**. Mức RMS tương ứng −∞ dBFS, không phải giá trị hữu hạn. `real_before.json` ban đầu có floor hiển thị −400 dBFS; số đó không phải mức tín hiệu đo được. Kết quả chính `real_after.json` ghi `null` cho dBFS của tín hiệu zero, kèm giải thích.

Backend trả đúng bytes nguồn, không phải HTML/JSON: HTTP 200, Content-Type `audio/mpeg`, Content-Length 59757, Accept-Ranges bytes; SHA trùng manifest. Byte range 11–111 trả HTTP 206 và đúng 101 byte tương ứng. Browser decode không có lỗi; peak/RMS vẫn bằng 0. Vì thế **không quy lỗi MIME, đường dẫn hoặc thiết bị âm thanh cho riêng mẫu đầu**. Chưa có người dùng xác nhận nghe bằng loa/tai nghe; không dùng playback state để tuyên bố điều đó.

## Phạm vi thực tế: 20 starter + 3 alias

Đã đo toàn bộ 20 starter hiện tại, không chỉ fixtures. Trong 20 này có **5 tín hiệu zero, 15 tín hiệu khác zero**. Không suy rộng ra toàn dataset, không tự gán verdict hoặc đổi trạng thái readiness D1.

| Vị trí | Dataset-relative ID | Duration decoded (s) | Peak / RMS |
|---|---|---:|---|
| 1 | `test_data:mp3/FPTOpenSpeechData_Set002_V0.1_010570.mp3` | 7,464 | 0 / 0 |
| 5 | `test_data:mp3/FPTOpenSpeechData_Set002_V0.1_003661.mp3` | 4,656 | 0 / 0 |
| 9 | `test_data:mp3/FPTOpenSpeechData_Set002_V0.1_003591.mp3` | 6,384 | 0 / 0 |
| 13 | `test_data:mp3/FPTOpenSpeechData_Set002_V0.1_006718.mp3` | 3,696 | 0 / 0 |
| 17 | `test_data:mp3/FPTOpenSpeechData_Set002_V0.1_003579.mp3` | 4,104 | 0 / 0 |

Mẫu đối chứng vị trí 4, `Set001_V0.1_001456.mp3`: 7,2 s, source peak ~0,98361, RMS ~−17,40 dBFS. Browser decode có tín hiệu khác zero; UI native được thử play/pause/seek/replay/volume. Các no-speech **candidate** `011477`, `010753`, `008210`, `011841` đều được đo; có năng lượng tín hiệu không tự chứng minh có lời nói. Không chép lời hay chứng nhận no-speech bằng phép đo này.

Ba file thật `test_data:mp3/FPTOpenSpeechData_Set001_V0.1_001456.mp3 1`, `...mp3 2`, `...mp3 3` cũng được kiểm tra riêng, giữ ID/path thật từ inventory. Trên instance diagnostic tách biệt, allowlist chỉ thêm chính ba record inventory này; queue/app mặc định không được mở rộng sang arbitrary paths.

**Lỗi tương thích MIME riêng đã tái hiện:** code D2 trước sửa trả `application/octet-stream` cho đuôi có số; bản sửa trả `audio/mpeg`. Legacy HTTP được chạy từ snapshot code trước bugfix để đối chiếu, không chỉ suy luận từ tên hàm. Cả ba alias trả đúng hash/byte/range và được browser decode thành tín hiệu khác zero. Lỗi MIME này không phải nguyên nhân mẫu đầu vì mẫu đầu có đuôi `.mp3` bình thường và MIME trước sửa đã đúng.

Tổng cộng decoder browser xử lý **23/23** nguồn thật không báo decode error; năm zero giống kết quả libsndfile. Đây là chứng cứ tín hiệu/codec, không phải chứng cứ người dùng nghe được âm thanh qua thiết bị Windows.

## Thay đổi nhỏ trong phạm vi D2

| File | Thay đổi / lý do |
|---|---|
| `apps/dataset_review/app.py` | MIME nhận biết `.mp3 1/2/3` và alias dạng số; giữ endpoint/token/Range/hash guard |
| `apps/dataset_review/catalog.py` | Thêm trường output private `audio_indicators` lấy các số D1 đã có; không tạo phép đo/phân loại mới, không đổi context hash review |
| `static/app.js` | Trạng thái tải/sẵn sàng/phát/pause/ended/error; phản ứng `loadedmetadata` cho preload metadata; volume/mute; cảnh báo zero/quiet dựa D1; không tự chọn reference khi xung đột, A/B phải chọn rõ bản trong UI |
| `static/index.html`, `style.css` | Player và reference cạnh nhau ở desktop, liên tiếp ở màn hình nhỏ; hướng dẫn nghe trước khi kết luận; controls âm lượng có label; A/B/C/D và notes giữ nguyên |
| `scripts/verify_d2_playback_bugfix.py` | Diagnostic local, read-only: đo thật, so legacy/fixed HTTP, probe decoder browser; không lưu verdict thật |
| `tests/integration/test_d2_playback_bugfix.py` | Regression MIME, byte/range, indicators, UI states và explicit reference selection |

`audio_indicators` là bổ sung tương thích ngược của API nội bộ D2.1; client cũ bỏ qua được, client mới có fallback khi field chưa có. Store/schema/record/revision không thay đổi; không có migration. Context hash vẫn tính từ audio/reference như trước, không làm review cũ lỗi thời chỉ do thêm indicators. Hành vi UI mới không chọn sẵn reference xung đột là lựa chọn đối chiếu, không tự chọn verdict. Review đã lưu vẫn khôi phục reference từng chọn.

Không transcode vì browser decode được nguồn thử; không thêm dependency, heuristic VAD, ASR/diarization/model hoặc production route. Không đổi starter order/identity, không thay audio silent bằng mẫu khác. RMS/quiet là chỉ báo kỹ thuật; không tự coi mẫu quiet/no-speech là vô dụng.

## Kiểm thử và giới hạn

- **49 pass**: 7 case bugfix + 17 D2 + 12 D1 + 3 foundation + 10 contracts, không skipped. Ruff pass, Node syntax pass. XML và raw logs lưu trong phase bugfix, không ghi đè kết quả D2 cũ.
- Real-data/source/hash/HTTP/Range: 23 nguồn. Browser `OfflineAudioContext.decodeAudioData` đo peak/RMS trên từng nguồn, không nối graph ra loa và không thu âm hệ thống. Native player thử mẫu đầu và mẫu đối chứng; pause/seek/replay, volume 0→100%, mute/unmute được thao tác.
- Browser fixtures riêng: kiểm A/B/C/D, chặn A/B khi chưa chọn reference xung đột, custom tiếng Việt/xuống dòng/khoảng trắng, save→refresh→export JSONL đúng nguyên văn; corrupt media hiện “Không phát được”. Metadata zero trong fixture UI là mock chỉ để test renderer; không dùng fixture làm bằng chứng silence của dữ liệu thật.
- Snapshot 188 file trước bugfix: chỉ đúng 5 file implementation đã nêu thay đổi; 183 file khác, gồm artifacts D1/D2 cũ, giữ hash. 23 file nguồn đã rehash sau kiểm tra, không mismatch. Review thật trước/sau kiểm tra: 0; backup đọc-only và kiểm bảo toàn record có trong artifacts local.
- Chưa xác nhận vật lý loa/tai nghe hoặc Volume mixer Windows; không khẳng định người dùng nghe được. Không kiểm mọi file/codec hoặc chạy toàn corpus audit mới. Ca D1 PCM disagreement vẫn là rủi ro D1, không bị che bằng chuyển mã.

## Vận hành sau sửa

Phiên launcher của người dùng đã có sẵn ở cổng 8765 **không bị dừng hoặc ghi review bởi agent**. Chỉ các server test 8767/8768 được dừng. Muốn nhận đủ backend mới: lưu phần đang nhập, Ctrl+C ở cửa sổ launcher cũ, chạy lại `scripts/start_dataset_review_d2.cmd`, rồi refresh trình duyệt. Xem `MANUAL_CHECK.md` để kiểm tra mẫu 1 và mẫu đối chứng 4.

Tài liệu đã đọc: task bugfix; D2 implementation report/selection; API/catalog/HTML/JS thực tế; root config/inventory/annotation D1 liên quan và các test D2 hiện có. Báo cáo D2 cũ giữ nguyên như checkpoint lịch sử; bằng chứng time/readyState trước đó chỉ xác minh transport/decode, không chứng minh audible playback.

Git và diff riêng bugfix: `GIT_STATE.json`, `BUGFIX_ONLY_DIFF.txt`, `OUTPUT_MANIFEST.json`. Không stage/commit/push/merge/reset/clean. Dừng ở sửa lỗi và báo cáo, không bắt đầu annotation hoặc model evaluation.
