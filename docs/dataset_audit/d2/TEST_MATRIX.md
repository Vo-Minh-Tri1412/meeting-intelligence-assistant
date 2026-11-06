# D2 — Ma trận kiểm thử

## Lệnh kiểm thử

```powershell
uv run --locked --no-sync py -m pytest tests/integration/test_d2_dataset_review.py tests/integration/test_d1_dataset_audit.py tests/integration/test_environment.py packages/contracts/tests -q -o addopts='' --junitxml=docs/dataset_audit/d2/TEST_RESULTS.xml
uv run --locked --no-sync ruff check apps/dataset_review tests/integration/test_d2_dataset_review.py
node --check apps/dataset_review/static/app.js
```

Chạy trong `C:\file\meeting-intelligence-assistant`. Stdout/stderr đầy đủ ở `artifacts/dataset_audit/d2/tests.*.log`, tóm lược raw trong `TEST_LOGS.txt`. Không sync/install hoặc chạy ASR benchmark.

## Fixtures và automation

| Nhóm | Bằng chứng |
|---|---|
| D1 join + sampling | 24 WAV/invalid fixture tổng hợp, TXT và annotation; join hai reference; missing reference; stable seed, 20 sample, 5/5/5/5, không trùng SHA |
| Audio | Byte response giống file manifest; HTTP 206, suffix range, invalid range 416; invalid media giữ nguyên byte, lưu C được |
| A/B/C/D | Bốn case parameterized; lưu, restart app, đọc lại, sửa revision, một record/sample; stale revision 409 |
| OTHER | Thiếu/rỗng/whitespace-only bị từ chối; không có review do mở/nghe mẫu; thiếu reference không được xác nhận A |
| Unicode/export | Dấu tiếng Việt, NFD, xuống dòng và khoảng trắng; JSON/JSONL giữ nguyên; CSV escaping công thức và BOM |
| Stale | Đổi byte audio hoặc reference fixture: review lỗi thời, save context cũ 409; audio khác SHA D1 bị chặn; export có stale flag |
| Transaction | Trigger SQLite gây lỗi sau insert review nhưng trước cập nhật vị trí: rollback cả transaction; retry thành công |
| Security | Traversal/unknown ID/static escape không đọc được; Host/Origin/CSRF; CSP; DOM `textContent`, không `innerHTML`; junction Windows thật trong temp, symlink-mode giả lập và file-handle race giả lập |
| Read-only | Fixture source/audit hash không đổi sau save; cấm database trong source/D1; unreadable file lưu hash basis rõ ràng |
| Hai bộ mẫu | Starter/full dùng cùng review, không tạo duplicate record |
| Repository regressions | D1 audit tooling; API health/foundation không kích hoạt inference; contracts hiện có |

**Kết quả: 17 case D2 + 12 case D1 + 3 foundation + 10 contracts = 42 pass**, không skipped. XML lưu kết quả từng case.

## Real-data read-only smoke

Server thật ở loopback dùng manifest D1. GET tất cả 160 mục: **0 lỗi đọc reference, 0 reference khác D1, 0 audio SHA khác D1; 0 review thật**. Không có POST review thật. `live_readonly_smoke.json` lưu kết quả và starter selection. Đây là join/hash verification, không phải nghe xác nhận nội dung của 160 mẫu.

## Browser smoke qua CUA

Không có Playwright package trong repo/môi trường Python; không cài thêm. Dùng browser CUA có Playwright facade để thao tác trang thực:

- Queue thật: mở 20 mẫu; phát MP3 liên kết manifest, media `readyState=4`, duration 7,464 s, không media error; đổi tốc độ; chuyển sang bộ 160. Không chọn/lưu verdict thật.
- Server fixture riêng: D trống bị validation chặn; nhập tiếng Việt/xuống dòng/khoảng trắng; chuyển A vẫn giữ nội dung D; popup chưa lưu → Ở lại; lưu D, A, B, C, rồi D; refresh còn nội dung/review; JSONL download thành công.
- HTML giả trong reference hiển thị như text, không tạo thẻ img. Điều hướng đến missing transcript có thông báo; file invalid có lỗi playback và lưu C/ghi chú được.
- Có một lần `waitFor` gặp DOM detached khi đổi bộ; quan sát lại trạng thái rồi điều hướng bằng snapshot từng bước, hoàn tất kiểm tra. Không coi lỗi đồng bộ công cụ này là case test pass hoặc giấu nó thành browser unit test.
- **Mọi verdict browser đều thuộc fixture tổng hợp trong thư mục temp riêng**, không phải người dùng review dataset. Ảnh `UI_FIXTURE.png` cũng là fixture. Chỉnh lời validation sang tiếng Việt sau smoke; cú pháp JS đã được kiểm lại.

## Giới hạn

Không kiểm định acoustic correctness, quyền sử dụng, WER/CER/DER, mọi browser/codec, hoặc bảo mật đa người dùng/Internet. Không rehash lại toàn bộ 60.249 nguồn trong D2; GET full queue so hash 160 audio và reference đang dùng, đồng thời bảo vệ hash các file repo/output D1 có trước D2. Không có dữ liệu thật được chấm A/B/C/D tự động.
