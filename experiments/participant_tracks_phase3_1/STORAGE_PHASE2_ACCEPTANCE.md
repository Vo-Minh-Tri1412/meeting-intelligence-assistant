# Master Phase 2 — Báo cáo triển khai và nghiệm thu

**Storage, reader và hai nhánh ASR đã chạy trong worktree tích hợp. Quyết định rollout là BLOCKED.** Hai điều kiện chưa đạt trong lần chạy sáu Chrome có prewarm là capture liên tục trên cả sáu mic và đủ FINAL trực tiếp để kết luận p95. Khôi phục sau mất ổ cần thử trên thiết bị độc lập. WER/CER chưa đo.

Checkout `codex/participant-tracks-phase3-1-integration`, HEAD `f8b3d8ef9b3ea1a5873aa16399424271663563ef`. Ban đầu có 72 mục đã sửa/chưa được theo dõi. Các thay đổi Phase 2 nằm trong working tree. Các tiến trình thử dùng thư mục mới và cấu hình cục bộ. Số đo baseline, 50 phút và các vòng tối ưu thuộc các bước khác nhau trên working tree này. Danh sách SHA trong summary nhận diện mã nguồn lúc kết thúc; nó không tái tạo được từng bản dirty trung gian. Máy thử Windows 10.0.26200, i7-1185G7, 8 logical CPU, RAM 34.048.368.640 byte, Node 24.22.1, SQLite 3.53.4, Zstd 1.5.7. Python dùng venv đã cung cấp, sherpa-onnx 2.0.1. Không có lần đo GPU.

[Hợp đồng lưu trữ và hướng dẫn vận hành](STORAGE_PHASE2.md) · [Số đo từng workload và SHA-256 các file nguồn khi chốt báo cáo](private_evidence/storage-1795317207048/summary.json) · [Các phép đo gốc](private_evidence/storage-1795317207048)

## Kết quả từng phase

| Phase | Verdict | Implementation, phép thử và giới hạn |
|---|---|---|
| 0 · Baseline | PASS cho các workload đã ghi | `store.persistChunk`, `StreamingWorker.pump`, `Track.process`, AudioWorklet/controller và hai harness ghi riêng thời gian queue, validate/hash, file sync, index/commit, client ACK, dispatch, Python read/verify/resample/VAD/PARTIAL/FINAL, journal và quan sát. Chạy baseline 145 test Node/React trước khi đổi layout. Replay native sáu nguồn 16 kHz/22 s tái hiện p95 gộp 5,93 s. Ma trận có 1/2/4/6 nguồn, capture, replay, full, cold/warm, 16/48 kHz, silence/speech và tải nền. Từng phép đo có phạm vi riêng. CPU/core là toàn máy. Phần dispatch trừ thời gian Python còn bao gồm IPC, scheduling, khởi tạo và chi phí đo. Không có counter thiết bị cho độ sâu hàng đợi ổ vật lý. |
| 1 · Unified Reader | PASS trên fixture đối chiếu | `sourceReader.js`, `clockWindow`, `readSource.mjs`, `batch_source.py`, playback và ZIP chọn đúng nguồn. Kiểm tra seek ngẫu nhiên, 206 kể cả giữa header/sample, lịch sử WAV/chunk, gap, digest, quyền và ML cursor. Sáu nguồn có 17/17 crop S02 khớp SHA-256, ID nguồn, offset và text. S01 khớp 88/88 revision theo track. S02 giữ bước lượng tử PCM16. Phụ thuộc Phase 2: immutable range và metadata đủ để tái tạo byte gốc. |
| 2 · Segmented capture | PASS cho các thử nghiệm phần mềm liệt kê | `SegmentIndex`, `appendSegment`, `sealInWorker`, `recoverRuns`, worklet và luồng grant hiện hành. SQLite index trên đĩa, PCM sync trước commit, kiểm tra retry, headroom và graph gaps. Test tiến trình dừng ở rotation, append, sau fsync, trước/sau index, trước/sau publish. Bài khác ép ENOSPC, tranh chấp retry, hết quota, restart và rút một đoạn PCM. Hai lần tăng tốc bốn giờ và một lần 50 phút có pacing đều khớp hash. Có bài vượt 100.000 sequence. Kiểm chứng process crash khác với power cut trên NTFS. |
| 3 · Derivatives, S01, shadow | FAIL theo gate sáu Chrome đầy đủ | WAV/RF64 và ZIP theo yêu cầu, scratch S02 được thu hồi, ZIP giữ lease tới khi HTTP kết thúc. File handle theo segment, shared-worker prewarm tùy chọn và replay kiểm tra journal. Các benchmark store và Chrome có cải thiện lớn ở tải đã đo. Chrome sáu nguồn vẫn có gap, quần thể FINAL trực tiếp rỗng trong lần warm so sánh. Archive shadow xác minh được mọi byte trên các fixture thử. Compression chạy offline với ngân sách CPU/I/O và giữ raw. |
| 4 · Archive và backup | BLOCKED đối với destructive GC | `archiveTrack`, `loadGeneration`, `store.pin`, khóa store offline và công cụ backup/restore. Test dừng ở candidate/verified/published, chống overwrite, giữ generation cũ, đọc archive-only trên bản sao thử, phát hiện corrupt và fallback sang raw đã xác minh. Diễn tập backup AES-GCM, SQLite online backup, restore đủ sáu track, kiểm tra journal, cursor key và frozen metadata. Sai khóa/thiếu payload đều bị từ chối. Restore diễn ra trên cùng ổ. GC raw bị khóa độc lập với kết quả thử cùng ổ. |
| 5 · Format và pilot | BLOCKED đối với nghiệm thu thực địa | Thử codec trên bản sao của 12 s audio Chrome fixture. So byte, thời gian encode/decode, nhịp sample, S01 và S02. Sáu nguồn codec chạy được qua hai model. Không có nhãn chuẩn, người nói độc lập, 2/6 mic vật lý với acoustic reference, hay chứng cứ cross-network. Chưa đo được WER/CER, false-negative VAD có nhãn hoặc độ chính xác biên từ. Bảng dưới không cấp phép đổi codec lưu chính. |

## Dung lượng, thời lượng và tính liên tục

| Kiểm chứng | Kết quả |
|---|---|
| Native socket, cùng 72 mic-giây, trước/sau | Cùng 4.608.000 byte Float32. Allocation trong thư mục capture giảm từ 24.067.184 xuống 5.352.560 byte, khoảng 77,8%. Dedupe hard link theo file ID. Chưa nén, không tính bản tải về của client. Các checkpoint, kết quả và index vẫn nằm trong số sau. |
| 50 phút wall-clock, 1 nguồn tổng hợp mono 8 kHz | 3.000,007 s capture, 30.000 chunk, 67 segment, 24.000.000 sample, 96.000.000 byte, durable store ACK p95 6,21 ms. Cùng hash khi đọc hết. Peak RSS Node 89.516 KiB. |
| Bốn giờ tăng tốc, mono 8 kHz | 14.400 chunk, 320 segment, 460.800.000 byte khớp hash. Thu trong 63,20 s. |
| 100 ms/chunk tăng tốc | 100.010 chunk trong một epoch, 320.032.000 byte, 223 segment, khớp hash. |
| Bốn giờ tăng tốc, stereo 48 kHz | 5.529.600.000 byte, 240 segment, 691.200.000 frame; đọc hết khớp hash. Capture 57,92 s, cả kiểm tra 95,15 s. Seek p95 0,90 ms trên 100 vị trí thử. Batch tạo scratch PCM16 2.764.800.044 byte, seek khớp ba frame kể cả frame cuối và thu hồi scratch. Không chạy nhận dạng bốn giờ. |
| So segment 30/60 s trên cùng 180 s input | 6/3 file, ACK p95 1,47/1,27 ms, seek p95 1,61/1,64 ms. 45 s là mặc định cấu hình của pilot. Các số seek không phải upper bound trên ổ khác. |
| Một worker S01 bị cưỡng bức dừng | Giữ 768.000 byte đã nhận; sau native replay khớp 17 revision, 2 FINAL. Không có row bắc cầu qua [96.000,97.600). Source cursor cuối 193.600, watermark liên tục dừng ở 96.000. |
| ZIP và backup | ZIP native mới 9.788.457 byte; auditor mở 276 tham chiếu trong 63 entry, 0 lỗi. Một phép lấy mẫu export riêng thấy đỉnh 17.756.160 byte allocated cho store thử và 9.527.296 byte cho transient export. Sau thử còn 6.672.384 byte. Khoảng cách lớn nhất giữa các mẫu 1,16 s. Đỉnh tuyệt đối giữa hai mẫu chưa biết. |
| Restore fixture đã seal | 169 file, backup mã hóa 7.957.337 byte. Restore 2,57 s; 3,99 s tính cả kiểm tra byte nguồn và journal. RPO cho phần đuôi đang thu, RTO khi mất cả ổ và footprint backup ngoài máy chưa đo. |

## S01 và giới hạn hiệu năng

Các số store-to-journal bắt đầu ở mẫu cuối của hypothesis theo clock của harness. Các số Chrome dùng clock fit và thời điểm harness quan sát revision, với uncertainty ghi theo epoch. Chỉ lấy revision khi capture đang mở. FINAL có thể xuất hiện ở EOF sau đó. ACK tại server và RTT đo trên client là hai phép đo riêng.

| Workload | Layout lịch sử | Segmented |
|---|---:|---:|
| 6 × 48 kHz warm, 120 s paced · PARTIAL p95 | 40,20 s | 1,22 s |
| Cùng workload · FINAL p95 | 40,62 s | 1,46 s |
| Durable store ACK p95/p99 | 9,45 / 20,20 ms | 11,48 / 18,68 ms |
| Thời gian Python đọc input, cộng qua cả lượt | 69,61 s | 0,51 s |
| Native CPU và peak RSS | 117,13 CPU-s / 345,0 MB | 113,33 CPU-s / 346,3 MB |
| Sáu Chrome warm cùng fixture · PARTIAL p95 | 36,83 s (254 quan sát) | 0,91 s (555 quan sát) |
| Cùng Chrome · client ACK RTT p95/p99 | 19,5 / 63,1 ms | 7,8 / 20,5 ms |
| Cùng Chrome · đọc file / xử lý PARTIAL trước lần capture cuối | 28,71 / 25,24 s | 0,33 / 27,62 s |
| Cùng Chrome · track hoàn chỉnh / 6 | 1 / 6 | 4 / 6 |

Chi phí mở/đọc nhiều file là nguyên nhân đã đo được. Sau thay đổi, native PARTIAL và VAD chiếm tỷ lệ lớn hơn. Mô hình, thứ tự đưa mẫu, crop FINAL và số process model dùng chung được giữ nguyên. Cold start vẫn đáng kể. Bài bốn Chrome cold có dispatch đầu 10,74 s và PARTIAL p95 8,21 s. Một lần sáu Chrome trước khi kiểm soát prewarm có p95 gộp 46,79 s. Khi đo 6 nguồn warm 120 s ở mức store, backlog cuối khoảng 0,1 s trên từng track. Chưa xác lập capacity quảng bá cho Browser + ASR + mic thật. Số lượng listener độc lập với số active mic.

Bài hai nguồn có Batch đồng thời ghi ACK p95 7,70 ms, p99 32,86 ms; Batch hoàn thành trong 135,15 s với peak child commit 1,10 GB. Phép export cùng hai nguồn trước khi bổ sung pacing ghi 34,65/90,20 ms. Sau khi thêm ngân sách đọc/ghi và nhường thời gian khi ACK tăng, lượt lặp ghi 5,01/6,89 ms; ZIP 9.496.425 byte dựng trong 6,60 s (`pressure-export-paced.json`). Đây là các lần chạy trên máy chia sẻ, không phải latency đảm bảo.

## Format experiments

Một đoạn Chrome fixture mono 48 kHz, dài 12 s; encode/decode với FFmpeg trên máy thử. Dung lượng quy đổi có tính overhead container đo được. Sáu đầu vào giải mã đều có đúng số frame theo rate của chúng. Mỗi bản có một crop S02 [0,192.000) trên thang 16 kHz. PCM16, FLAC và Opus không được dùng thay thế byte gốc thu từ browser.

| Biểu diễn | Byte/mic-giờ quy đổi | Kết quả S02 so với Float32 trên đoạn này |
|---|---:|---|
| Float32 48 kHz | 691.200.000 | Đối chứng |
| PCM16 48 kHz | 345.600.000 | Cùng text, khác native-input hash |
| PCM16 16 kHz | 115.200.000 | Cùng text, khác native-input hash |
| FLAC của PCM16 48 kHz | 87.043.800 | Cùng text, khác native-input hash |
| Opus 24 kb/s | 12.446.700 | Khác text và native-input hash |
| Opus 32 kb/s | 15.984.900 | Cùng text, khác native-input hash |

Trên sáu track native 16 kHz riêng, Zstd giữ nguyên Float32, tổng 2.465.628 byte nén trên 4.608.000 byte nguồn (~53,5%). Tỷ lệ từng track từ 47,4% đến 66,5%. Kết quả codec có thời gian encode/decode và bitrate đo riêng trong `format-table.json`. Không có bản chép lời tham chiếu để phân xử text nào đúng. Trong sáu replay paced riêng của PCM đã giải mã (mỗi lượt 1 track, 18 s, S01 đã warm), PARTIAL p95 theo thứ tự bảng là 121 / 116 / 90 / 90 / 88 / 91 ms. Không có FINAL trực tiếp trong các cửa sổ đó. Lần đo không bao gồm encoder trên thiết bị. Bản ghi từ mic thật có nhiễu, tiếng nhỏ và thiết bị độc lập chưa được khảo sát.

## Test, sự cố và checkpoint

- Bộ Node/React toàn repository chạy serial. Một lần chạy đồng thời tải nặng trượt cửa sổ undo 60 ms của test task-trash; lần chạy serial cuối đạt **161/161** trong 33,92 s (`acceptance-final-node.txt`), gồm ghi dở segment và mất tiến trình giữa SQLite transaction. Test storage chuyên biệt còn kiểm tra archive-only và thu hồi transient ZIP sau restart.
- Bộ Python nêu trong `PRIMARY_ACCEPTANCE.md` cùng test scratch mới đạt **134/134**, 94,64 s trong `acceptance-python.txt`. Một lượt trước có race trong fixture async-offline khi thread native chưa kịp đặt event; test hiện chờ tín hiệu thực và giữ assertion về thứ tự. Có test riêng cho scratch lock và retention.
- Browser harness đã bắt được graph jump thực trong renderer giả lập. Capture giờ ghi khoảng trống và tiếp tục ở đúng graph frame. Một lần Chrome poll trước khi DOM có body đã được sửa ở harness. Một lỗi rename EPERM khi chạy fixture codec dẫn đến retry metadata có giới hạn và chạy lại trên thư mục mới. Các log thất bại được giữ lại.
- Frontend build dùng output temp riêng. Bộ native canonical cuối đối chiếu với fixture `native_socket_smoke-1795292158878` và lưu ở `native_socket_smoke-1795351477049`. Bài codec native nằm ở `native_socket_smoke-1795334175005`. Hai lượt Chrome warm so sánh là `browser-1795333792275` và `browser-1795333945341`. Cả hai có gap.
- Quyền host/moderator, ML bearer theo meeting, ML window/cursor, grant tạm thời, reconnect, epoch, đồng bộ có uncertainty, Batch individual và merge có điều kiện nằm trong các bộ integration hiện hành. Merge trên native run vẫn là `BLOCKED_UNVALIDATED_SYNCHRONIZATION`. Backend phát triển và máy thử không xác nhận runtime production.
- Các file production trọng tâm trong `apps/backend/multitrack/` là `store.js`, `segmentIndex.js`, `sourceReader.js`, `sealTrack.js`, `readSource.mjs`, `archive.js`, `storeOwner.js`, `streaming.js`, `recovery.js`, `clockWindow.js`, `snapshots.js`, `service.js`, `jobs.js` và `zip.js`. Đường mic đổi ở `apps/frontend/public/audio/multitrack-capture-worklet.js` và `apps/frontend/src/hooks/multiTrackCapture.js`; đường native đổi ở `apps/api/src/meeting_api/multitrack_stream.py`, `experiments/participant_tracks_phase3/batch.py`, `resumable_batch.py` và `batch_source.py`. Scripts công cụ, benchmark, test và báo cáo cùng nằm trong thư mục phase. Bộ crash test ở `apps/backend/tests/multitrack-storage.test.mjs`.
- Tài liệu nền đã đối chiếu gồm `PRIMARY_ACCEPTANCE.md`, `MULTITRACK_PRIMARY.md` và `REPRODUCTION.md`. Từng JSON từng chunk, báo cáo Chrome, artifact native và log xấu/tốt được tách riêng. Có thể tiếp tục từ gate vật lý mà không phải chạy lại Phase 0, trừ khi model, source hay máy tham chiếu thay đổi.
- Gate tiếp theo cần thiết bị và người vận hành là hai rồi sáu mic độc lập, acoustic reference với uncertainty, buổi thu thật 50–60 phút, kiểm tra FINAL lúc đang họp, nguồn backup độc lập và restore sau mất thiết bị. Không có quyết định push, merge, deploy, bật rollout hay đổi fidelity trong phase này.
