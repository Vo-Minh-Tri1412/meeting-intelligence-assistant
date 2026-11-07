# Audit engine VAD, ASR, diarization và lifecycle

## Những gì source thực sự cung cấp

VAD có trích đặc trưng multi-band, noise estimation, scoring và state machine; causal streaming và offline non-causal là hai chế độ riêng, không được xem tương đương. Streaming orchestration nối bốn tầng đã có, non-causal dùng bidirectional noise fusion. Điều này là implementation, không tự chứng minh speech/noise accuracy trên mọi điều kiện/8–16kHz. Current E2 chỉ kiểm causal route ở input16k đã frozen; không từ đó kết luận non-causal hay mọi codec được nghiệm thu. [E06](EVIDENCE_INDEX.md#e06) [E34](EVIDENCE_INDEX.md#e34) [E35](EVIDENCE_INDEX.md#e35) [E38](EVIDENCE_INDEX.md#e38) [E39](EVIDENCE_INDEX.md#e39)

Native S01 tạo session stateful, nhận chunks và finalize; S02 transducer offline trả full text/optional timing. Coordinator điều phối VAD crop, S01 preview, S02 authoritative và optional refinement, có source cursor và query/listener contract. Đó là lớp tích hợp các model pretrained, không phải huấn luyện Zipformer/PhoWhisper hay thay backbone. Byte identity của hai backends hiện tại được nối tới snapshot cached của tài khoản engine. [E06](EVIDENCE_INDEX.md#e06) [E14](EVIDENCE_INDEX.md#e14) [E15](EVIDENCE_INDEX.md#e15) [E16](EVIDENCE_INDEX.md#e16) [E17](EVIDENCE_INDEX.md#e17)

Diarization thực chạy trong campaign là code spectral embedding/registry do branch incoming mang vào, không phải neural Pyannote model. `PretrainedSpeakerEmbeddingExtractor.extract` dùng embed_fn nếu caller cung cấp, ngược lại fallback; model_name và _inference_model=None không triển khai loader tự động. Handoff cho phép fallback/custom backend nên không thể chỉ từ việc fallback hiện diện kết luận vi phạm một cam kết neural tại thời điểm viết. Tuy vậy claim “neural model đã hoạt động mặc định” không được source hỗ trợ. [E04](EVIDENCE_INDEX.md#e04) [E22](EVIDENCE_INDEX.md#e22) [E23](EVIDENCE_INDEX.md#e23) [E24](EVIDENCE_INDEX.md#e24) [E38](EVIDENCE_INDEX.md#e38)

## Evidence thực thi được đối chiếu độc lập trong hồ sơ

| Hồ sơ | Audit đọc lại được | Cách diễn giải hợp lệ |
|---|---|---|
| E1 | SQLite1041 unique/model; 3123 SUCCESS records; manifest SHA/UID và aggregate normalized counts khớp | Có hồ sơ inference native thật hợp lý và nhất quán với worker; audit không chạy lại model |
| E1 Tier B | S01 WER9.85%, S02 4.78%, PhoWhisper2.90% từ tổng edit counts | Provisional-reference syllable/token metric; không là independent meeting generalization |
| E1 zero | 5/model; S01 nonempty0, S02/PhoWhisper nonempty5 mỗi model | Standalone ASR có thể hallucinate trên zero; không đồng nghĩa VAD-public route leak |
| E2–E5 | 24 COMPLETED traces, 471 S01 accept API calls, 17 S02 calls, 17 final units | Cases/accept calls không phải số meeting độc lập hoặc số kernel forwards |
| E2 zeros | 5 VAD-crop0, S02call0, public0; S01 vẫn continuous và textempty | Gate đã bảo vệ known zero cases ở tested route |
| E3 | Default spectral path trong trace, public named speakers0/17 | Không có genuine neural execution hoặc valid real-speaker DER certification |
| E4 | 48.384s real FPT diagnostic, valid payload/finalization | Engine/app in-process path đạt limited evidence; full 5SP/meeting/browser chưa đạt |

Các dòng trên: [E37](EVIDENCE_INDEX.md#e37) [E38](EVIDENCE_INDEX.md#e38) [E39](EVIDENCE_INDEX.md#e39) [E40](EVIDENCE_INDEX.md#e40) [E45](EVIDENCE_INDEX.md#e45) [E52](EVIDENCE_INDEX.md#e52). Không cần tiêu thụ compute để chạy lại chúng trong audit tài liệu.

## Integration và reliability

CP1 giữ original text/missing timing và buộc khai báo coordinates/provenance. Phase2 bổ sung full-text observations, candidate FSM transaction, source/revision/epoch identity, cache acquisition và outbox. Phase3 nối listener/query, app attachment và retention/retry. Phase4 thêm ownership-scoped close/ACK/pruning và recovery gates. Source và recorded tests hỗ trợ các thành phần này dưới điều kiện ghi rõ; chúng không biến legacy timed-word port, remote ACK hay refinement revision closure thành đã giải quyết toàn bộ. Đây là integration/shared work trong worktree chưa commit, không tự suy ra tên cá nhân. [E05](EVIDENCE_INDEX.md#e05) [E18](EVIDENCE_INDEX.md#e18) [E19](EVIDENCE_INDEX.md#e19) [E20](EVIDENCE_INDEX.md#e20) [E21](EVIDENCE_INDEX.md#e21) [E40](EVIDENCE_INDEX.md#e40) [E41](EVIDENCE_INDEX.md#e41) [E42](EVIDENCE_INDEX.md#e42) [E43](EVIDENCE_INDEX.md#e43) [E44](EVIDENCE_INDEX.md#e44)

Native producer giữ S01 fallback qua `effective_text`, nhưng current completed binding chỉ lấy offline_final/promoted. Vì vậy giữ fallback trong producer khác với publish fallback/partial ra MIA. Chưa có bằng chứng current MIA public S01 preview hay degraded S02-drop flow đã được nghiệm thu. Phân biệt đây là nối chức năng chưa hoàn tất/contract chưa chốt, không tự gọi nó vi phạm điều khoản v0.1 vì v0.1 chỉ cho phép partial display chứ không bắt mọi route phải publish partial. [E14](EVIDENCE_INDEX.md#e14) [E20](EVIDENCE_INDEX.md#e20) [E28](EVIDENCE_INDEX.md#e28)

`DualTrackASRCoordinator.close` set closed rồi gọi flush; flush thấy closed trả[]. Control-flow này không tự flush tail. Current binding gọi preflush rõ ràng trước close và các trace EOF cho thấy đường này final hóa. Do đó không được dùng claim report cũ “close flushes” để bảo đảm direct-caller behavior, cũng không quy điều này cho serializer SP5. Audit không tái hiện runtime mới hoặc sửa producer. [E20](EVIDENCE_INDEX.md#e20) [E36](EVIDENCE_INDEX.md#e36) [E38](EVIDENCE_INDEX.md#e38) [E47](EVIDENCE_INDEX.md#e47)

## Ma trận maturity theo tiêu chí, không dùng phần trăm

| Thành phần | Design | Code | Component tests | Backend/adjacent thực | Real meeting/GT | Trạng thái |
|---|---|---|---|---|---|---|
| VAD causal/multi-band | Có | Có | Hồ sơ/test source có | Causal route trên24 variants | Chưa được chứng nhận đầy đủ | INTEGRATED — LIMITED VALIDATION |
| VAD non-causal | Có | Có | Hồ sơ có, không rerun | Không phải mode được MVP campaign chạy | Chưa | IMPLEMENTED/TESTED, scope hạn chế |
| S01/S02 | Có | Có | Source/tests/records | Native records E1 và E2/E4 | Không độc lập training/meeting | INTEGRATED — LIMITED VALIDATION |
| Spectral diarizer/registry | Có | Có | Synthetic/numerical | Có17 calls trong native completed route | Không speaker GT | PARTIALLY INTEGRATED; accuracy BLOCKED |
| Default neural loader | Ý định/tên backend | Injectable hook, chưa loader mặc định | Không có acceptance neural ở campaign | Không nạp model | Không | IMPLEMENTATION GAP / UNVERIFIED QUALITY |
| Reliable reconciliation | Có | Có | Fixture/contract records | Có, output17 unknown | Không real-speaker correctness | INTEGRATED — LIMITED VALIDATION |
| DTW attention alignment | Proposed | Placeholder rỗng | Không | Không | Không | DESIGN ONLY |
| Whole Audio→Text/5SP | Có | Hai đường một phần | Nhiều component/fixture records | Native completed route có, full5SP chưa | Không đủ | PARTIALLY INTEGRATED — NOT ACCEPTED FOR MVP |

Nguồn quyết định: [E10](EVIDENCE_INDEX.md#e10) [E12](EVIDENCE_INDEX.md#e12) [E14](EVIDENCE_INDEX.md#e14) [E15](EVIDENCE_INDEX.md#e15) [E16](EVIDENCE_INDEX.md#e16) [E19](EVIDENCE_INDEX.md#e19) [E20](EVIDENCE_INDEX.md#e20) [E22](EVIDENCE_INDEX.md#e22) [E23](EVIDENCE_INDEX.md#e23) [E24](EVIDENCE_INDEX.md#e24) [E33](EVIDENCE_INDEX.md#e33) [E34](EVIDENCE_INDEX.md#e34) [E35](EVIDENCE_INDEX.md#e35) [E38](EVIDENCE_INDEX.md#e38) [E39](EVIDENCE_INDEX.md#e39) [E40](EVIDENCE_INDEX.md#e40) [E45](EVIDENCE_INDEX.md#e45) [E49](EVIDENCE_INDEX.md#e49). “Component tested” cần recorded test đúng phạm vi; “integrated” cần đường adjacent thực; “accepted” còn cần meeting, speaker, delivery và các acceptance gates. Không quy đổi thành % completion.

## Kiểm tra các claim lịch sử

| Claim | Kết quả đối chiếu | Giới hạn/bất nhất |
|---|---|---|
| Incoming ring/window/FSM/serializer/registry tồn tại | VERIFIED static/history | Không là full real-model delivery |
| Diarization test đạt DER target | VERIFIED trong synthetic source/test scope | Sóng sin và deterministic recognizer, không người nói thật |
| Pretrained/pyannote model đã tự nạp default | NOT SUPPORTED | Default extract trả fallback; injection là khả năng khác |
| CP1/Phase2 giữ full untimed text | VERIFIED scoped | Legacy120ms/word-only adapters vẫn còn ở đường khác |
| Phase3 WebSocket integration | LIMITED verified contract test | Fake acoustic models/turns, không genuine browser audio |
| Phase4 bounded retention và speaker experiment | CONDITIONAL / SYNTHETIC | Flag ownership/refinement, adverse labels; không rollout mặc định |
| External “MVP READY”, “production-grade coordinator” | ASR-engine scope có code/records; full-MIA interpretation không được chứng minh | Chưa có meeting/speaker GT, full5SP, lifecycle production |
| Native concurrency work | Test code và stress artifacts có thật, có guard model | Không phủ nhận work; không chứng nhận full5SP concurrency, fixture helper có tone fallback |
| E1 3123 predictions/WER | VERIFIED artifact consistency | Không independent rerun, không generalization winner |
| E2 known-zero public safety | VERIFIED trong tested opt-in completed route | Không mọi route/noise/acoustic truth |
| E3 speaker labels unknown/default fallback | VERIFIED source+trace | Không tự chứng minh diarizer sai hay đúng bao nhiêu |
| E4 full engine diagnostic | VERIFIED 48.384s partial | Không 5–10min meeting hoặc toàn5SP/browser |
| Audio README “No ASR implementation ... yet” | Stale foundation description khi dùng để mô tả toàn current worktree | Phải chỉ rõ revision/context, không phủ nhận code mới |
| DVC QMSum registry giải quyết speaker GT hiện tại | NOT ESTABLISHED | Pointer không là media+annotation đã có/được quyền dùng trong current MIA |

Nguồn: [E04](EVIDENCE_INDEX.md#e04) [E06](EVIDENCE_INDEX.md#e06) [E12](EVIDENCE_INDEX.md#e12) [E18](EVIDENCE_INDEX.md#e18) [E19](EVIDENCE_INDEX.md#e19) [E20](EVIDENCE_INDEX.md#e20) [E23](EVIDENCE_INDEX.md#e23) [E24](EVIDENCE_INDEX.md#e24) [E32](EVIDENCE_INDEX.md#e32) [E33](EVIDENCE_INDEX.md#e33) [E37](EVIDENCE_INDEX.md#e37) [E38](EVIDENCE_INDEX.md#e38) [E39](EVIDENCE_INDEX.md#e39) [E40](EVIDENCE_INDEX.md#e40) [E41](EVIDENCE_INDEX.md#e41) [E42](EVIDENCE_INDEX.md#e42) [E43](EVIDENCE_INDEX.md#e43) [E44](EVIDENCE_INDEX.md#e44) [E45](EVIDENCE_INDEX.md#e45) [E47](EVIDENCE_INDEX.md#e47) [E48](EVIDENCE_INDEX.md#e48) [E51](EVIDENCE_INDEX.md#e51). Audio README và prototype source/doc được lưu snapshot E07/E54/E57 và SOURCE_INDEX; không lấy từ tên thư mục để suy tác giả.

## Dẫn chiếu bổ sung

Handoff cho phép fallback: [E53](EVIDENCE_INDEX.md#e53). README foundation: [E54](EVIDENCE_INDEX.md#e54). Default feature flags: [E55](EVIDENCE_INDEX.md#e55). Placeholder DTW rỗng: [E56](EVIDENCE_INDEX.md#e56). Prototype ASR engine: [E57](EVIDENCE_INDEX.md#e57). Transcript stream semantics: [E58](EVIDENCE_INDEX.md#e58). Các nguồn này giới hạn cách diễn giải, không tự chứng minh runtime acceptance.
