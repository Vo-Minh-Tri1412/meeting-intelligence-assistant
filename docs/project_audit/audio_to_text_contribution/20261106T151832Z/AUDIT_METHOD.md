# Phương pháp, tiêu chí và giới hạn audit

## Cách thực hiện

Snapshot main/engine lúc bắt đầu; đọc Git branch/ref/commit/index/worktree mà không switch/reset/merge. Sao lưu raw status/patch/hash, 75 source/doc/test files và AST symbol ranges vào thư mục audit mới. So current filesystem bytes/AST với cached c4597c7; không dùng `git diff otherbranch` đơn thuần cho untracked files vì index có thể báo “deleted” dù file thực vẫn tồn tại. Đọc nguồn pipeline/adapters/tests và các report CP1–E5; đếm JUnit, SQL/raw JSON cùng edit totals, metadata D1/D2. Không gọi model, decode audio mới, tạo nhãn, chạy test suite hay truy cập mạng. [E03](EVIDENCE_INDEX.md#e03) [E04](EVIDENCE_INDEX.md#e04) [E05](EVIDENCE_INDEX.md#e05) [E06](EVIDENCE_INDEX.md#e06) [E37](EVIDENCE_INDEX.md#e37) [E38](EVIDENCE_INDEX.md#e38) [E40](EVIDENCE_INDEX.md#e40) [E45](EVIDENCE_INDEX.md#e45)

Tệp `evidence/inspect_evidence.py` chỉ import standard library và dùng AST/JSON/XML/SQLite mode=ro/Git read-only; không import production model/module để thực thi. Một lỗi dấu ngoặc ban đầu của script audit được sửa trong chính thư mục audit; log lỗi ban đầu được giữ. Đây không phải sửa source dự án hoặc một test/inference campaign. Bytecode writes được tắt ở các script audit bằng `py -B`. [E03](EVIDENCE_INDEX.md#e03) [E38](EVIDENCE_INDEX.md#e38) [E40](EVIDENCE_INDEX.md#e40)

## Chuẩn diễn giải

VERIFIED STATIC/HISTORY = code/commit/diff có thể định vị; OBSERVED IN EXISTING ARTIFACTS = record phù hợp invocation source/hash/UID và phạm vi; UNVERIFIED = chưa đủ execution/GT/ownership evidence; DESIGN ONLY = đề xuất chưa có implementation. “Đọc lại được record” không phải độc lập chạy lại model, xác nhận mọi transcript đúng, hoặc chứng thư định danh người thực hiện. AI-generated reports chỉ là claim; bảng đối chiếu ENGINE_TECHNICAL_AUDIT.md nêu hỗ trợ và phần bị giới hạn. [E01](EVIDENCE_INDEX.md#e01) [E04](EVIDENCE_INDEX.md#e04) [E06](EVIDENCE_INDEX.md#e06) [E37](EVIDENCE_INDEX.md#e37) [E38](EVIDENCE_INDEX.md#e38) [E40](EVIDENCE_INDEX.md#e40) [E41](EVIDENCE_INDEX.md#e41) [E42](EVIDENCE_INDEX.md#e42) [E43](EVIDENCE_INDEX.md#e43) [E44](EVIDENCE_INDEX.md#e44) [E47](EVIDENCE_INDEX.md#e47) [E48](EVIDENCE_INDEX.md#e48)

Maturity dùng criteria: design có, code có, component tests có hồ sơ, backend/adjacent thật có trace, real meeting/GT có hay chưa, acceptance đầy đủ có hay chưa. Không suy tiến độ từ testcount/LOC/commitcount; không đưa numerical grade hoặc % contribution. Một file có thể vừa incoming do Tài vừa có local integration chưa rõ người; một role được giao không chứng minh sole authorship. [E01](EVIDENCE_INDEX.md#e01) [E02](EVIDENCE_INDEX.md#e02) [E04](EVIDENCE_INDEX.md#e04) [E05](EVIDENCE_INDEX.md#e05) [E06](EVIDENCE_INDEX.md#e06)

## Độ độc lập và giới hạn

Audit này là đối chiếu kỹ thuật từ nguồn được đọc lại, do AI thực hiện trong ngữ cảnh đã hỗ trợ các phase trước; không giả là chứng nhận bởi một human reviewer bên ngoài. Vì vậy báo cáo cũ không tự chứng minh chính nó: các counter/code paths/commit diffs được lưu để người hướng dẫn có thể kiểm tra độc lập. Không kiểm danh tính ngoài Git, hoạt động ngoài repository, tổng giờ công, nội dung thảo luận riêng hoặc deadline. [E01](EVIDENCE_INDEX.md#e01) [E03](EVIDENCE_INDEX.md#e03) [E04](EVIDENCE_INDEX.md#e04) [E06](EVIDENCE_INDEX.md#e06) [E38](EVIDENCE_INDEX.md#e38) [E40](EVIDENCE_INDEX.md#e40)

Các local refs mới hơn trong repo engine không đồng nghĩa đã merge/deploy vào MIA worktree. Prototype project1 có API audio thật về mặt source, nhưng không là evidence current MIA browser E2E. DVC registry ở cached main không là một corpus speaker-time/audio đã sẵn có. “Không tìm thấy trong scope” không phải khẳng định mọi nơi đều không có dữ liệu. [E03](EVIDENCE_INDEX.md#e03) [E06](EVIDENCE_INDEX.md#e06) [E07](EVIDENCE_INDEX.md#e07) [E45](EVIDENCE_INDEX.md#e45) [E51](EVIDENCE_INDEX.md#e51)

Chưa đủ bằng chứng để kết luận: sole intellectual authorship, phân chia đóng góp người–AI, người review cụ thể38 records, ai chịu lỗi riêng ở interfaces chưa có versioned agreement, hoặc đã vi phạm deadline. Các giới hạn này không xóa những implementation gaps cụ thể và cũng không phủ nhận các contributions đã có provenance. [E01](EVIDENCE_INDEX.md#e01) [E02](EVIDENCE_INDEX.md#e02) [E04](EVIDENCE_INDEX.md#e04) [E05](EVIDENCE_INDEX.md#e05) [E06](EVIDENCE_INDEX.md#e06) [E23](EVIDENCE_INDEX.md#e23) [E30](EVIDENCE_INDEX.md#e30) [E31](EVIDENCE_INDEX.md#e31) [E36](EVIDENCE_INDEX.md#e36) [E45](EVIDENCE_INDEX.md#e45) [E46](EVIDENCE_INDEX.md#e46)

## Bảo toàn

Kiểm tra cuối dùng BASELINE.json (file hashes), Git HEAD/MERGE_HEAD, staged/unstaged patch hash và status. Các source snapshots/ranges/IDs được kiểm bằng script QC; không chạy pytest để làm audit có vẻ “đã test lại”. Kết quả cụ thể trong GIT_STATE.md và `evidence/FINAL_CONTROL.json`. Không stage/commit/push hoặc sửa dữ liệu/model/review/report lịch sử. [E03](EVIDENCE_INDEX.md#e03) [E05](EVIDENCE_INDEX.md#e05) [E06](EVIDENCE_INDEX.md#e06)
