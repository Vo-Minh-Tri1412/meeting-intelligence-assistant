# D2 — Release gate cho công cụ local

**PASS FOR LOCAL OWNER REVIEW — chưa phải dataset readiness hoặc production rollout.**

| Điều kiện | Kết quả / bằng chứng |
|---|---|
| App local tách production | PASS: entrypoint riêng, bind 127.0.0.1; không sửa route/inference/contracts |
| D1 actual joins | PASS: 160 mục, 0 ref-read error, 0 ref/audio mismatch trong read-only smoke |
| Starter manageable | PASS: 20 unique audio, 5/5/5/5, seed/method/IDs/category/SHA được lưu |
| Audio thực phát được | PASS có giới hạn: một MP3 manifest thật được browser phát; không khẳng định mọi codec/file phát được |
| A/B/C/D + custom | PASS: API fixtures và browser synthetic actions; D không rỗng, text giữ nguyên, đổi lựa chọn không mất custom |
| Explicit save, restart/edit, export | PASS: SQLite fixture restart/revision; browser refresh và download JSONL; CSV formula-safe, JSON raw |
| Uncertain/missing/invalid | PASS: cho C/D; lỗi playback hiển thị và lưu được; không substitute audio |
| Stale + transaction + security | PASS: source/ref/revision conflict; rollback trigger; traversal, native Windows junction, mocked symlink/handle race, Origin/Host/CSRF/CSP |
| Regressions | PASS: 42 cases, không skip; Ruff và JS syntax pass |
| Preserve prior work/data | PASS: snapshot/Git evidence; D1/source giữ nguyên, không stage/commit/push |
| Human review hoàn thành | **NOT STARTED**: review thật 0; mọi verdict kiểm thử thuộc synthetic fixtures/temp |
| Dataset accepted for scoring / model evaluation | **NOT AUTHORIZED BY D2**: không benchmark hoặc đổi quyết định D1 |

Các giới hạn không bị che: không xác minh nội dung lời nói của 160 mẫu; codec phụ thuộc browser; chưa hỗ trợ môi trường nhiều người dùng/LAN; draft chưa bấm Lưu không được bảo đảm qua crash; manifest cấu trúc thay đổi cần restart; rights/contamination của dataset tiếp tục theo D1. Một người review không tự trở thành certified ground truth.

Server kiểm thử được dừng khi kết thúc; người dùng nhấp đúp launcher để bắt đầu phiên thật. Việc bắt đầu human review là hành động của người dùng, không được agent tự thực hiện tiếp.
