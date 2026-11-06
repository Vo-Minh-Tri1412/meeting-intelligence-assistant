# Chỉ mục bằng chứng

Mốc snapshot: 06/11/2026, 22:18:32 Asia/Saigon (15:18:32 UTC). Audit không chạy inference hay test mới.

**MIA** = `C:/file/meeting-intelligence-assistant`; **ENGINE** = `C:/file/VAD_ASR_Diarization`; **PROTO** = `C:/file/project1`; **AUDIT** = thư mục versioned chứa báo cáo này. Đường dẫn dưới đây tương đối theo root tương ứng. Snapshot source giữ nguyên byte, số dòng gốc và SHA trong `evidence/SOURCE_INDEX.json`. Với Git, luôn giữ revision; không thay branch để đọc.

<a id="e01"></a>
## E01

- **Nguồn:** `AUDIT:evidence/TASK_REQUEST.txt`; dòng **73–99**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Phân công 5SP là thỏa thuận được người yêu cầu audit báo cáo; audit chỉ đọc và viết tài liệu.
- **Giới hạn:** Không thay thế biên bản phân công gốc, deadline hay chứng từ nghiệm thu.

<a id="e02"></a>
## E02

- **Nguồn:** `MIA:docs/TEAM.md`; dòng **1–17**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Team 1 gồm Nguyễn Minh Quân và Nguyễn Tấn Tài, phụ trách live audio/ASR; các team khác có phần riêng.
- **Giới hạn:** Phân công không chứng minh tác giả từng dòng hoặc mức độ hoàn thành.
- **Git/diff:** c99d1888f0bb345dbdeb823b794756b5e427e9c3.
- **Bản đọc cố định:** `evidence/source/MIA/docs/TEAM.md.txt` (cùng số dòng với source gốc).

<a id="e03"></a>
## E03

- **Nguồn:** `AUDIT:evidence/MIA_status.txt`; dòng **1–140**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Working tree có merge/staged/untracked trước audit; không đánh giá chỉ bằng HEAD.
- **Giới hạn:** Status không chứng minh tác giả; xem BASELINE.json và patch/hash đối chiếu.

<a id="e04"></a>
## E04

- **Nguồn:** `AUDIT:evidence/HISTORIES.json`; dòng **1–535**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Commit của Nguyen Tan Tai/JinnXD cho ring, slicer, ports, FSM, serializer, pipeline, adapters, registry và aligner.
- **Giới hạn:** Git author metadata không chứng minh tác giả trí tuệ duy nhất hay giờ công; không dùng số commit làm điểm.
- **Git/diff:** f71d409,43237a7,7539b24,2051ecc,f7134d1,9831dcd,3ad2904,9645b3a,f16b09b,c404ac7,1d9aadf,9b93a5b,eee75c9; patch được lưu trong evidence/.

<a id="e05"></a>
## E05

- **Nguồn:** `AUDIT:evidence/MIA_CURRENT_UNSTAGED.patch`; dòng **1–411**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Bảy file có sửa đổi cục bộ sau phần staged; FSM/slicer/pipeline/bridge có nguồn đóng góp pha trộn.
- **Giới hạn:** Patch không có author commit; không tự gán người cho các thay đổi chưa commit.

<a id="e06"></a>
## E06

- **Nguồn:** `AUDIT:evidence/ENGINE_SNAPSHOT_COMPARISON.json`; dòng **1–368**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Mã engine hiện chưa tracked vẫn có provenance từ snapshot c4597c7; backend S01/S02 trùng byte snapshot.
- **Giới hạn:** So sánh AST bỏ import chỉ là so định nghĩa cú pháp, không chứng minh mọi hành vi runtime giống nhau hoặc sole authorship.
- **Git/diff:** ENGINE 1c32dd0,b4862d4; cached ae932f6,bbf4d5f,c4597c7 (minhquannp2211/minhquannp2211-design); HISTORIES.json.

<a id="e07"></a>
## E07

- **Nguồn:** `PROTO:speaker_recognition_mquan/app.py`; dòng **101–141, 147–186**.
- **Symbol/selector:** `predict_speech, websocket_stream`.
- **Hỗ trợ:** Có prototype FastAPI /predict và /ws/stream riêng; ZipformerASREngine là ASR, không phải diarization.
- **Giới hạn:** Không có replay trong audit, không chứng minh đã tích hợp MIA TranscriptSegment hay validated meeting.
- **Git/diff:** PROTO 4b331e7a757c8770dffc499958f68dc8497e7753; author minhquannp2211.
- **Bản đọc cố định:** `evidence/source/PROTO/speaker_recognition_mquan/app.py.txt` (cùng số dòng với source gốc).

<a id="e08"></a>
## E08

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/ring_buffer.py`; dòng **33–58, 94–149, 153–184**.
- **Symbol/selector:** `RingBuffer.__init__, RingBuffer.write, RingBuffer.read`.
- **Hỗ trợ:** Ring buffer hữu hạn; write trả số sample mất, dịch con trỏ khi overflow; read giữ thứ tự.
- **Giới hạn:** Callback là báo mất audio, không phải cơ chế block writer/lossless congestion control.
- **Git/diff:** f71d409;9831dcd;3ad2904.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/ring_buffer.py.txt` (cùng số dòng với source gốc).

<a id="e09"></a>
## E09

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/adapters/audio_input/pcm_stream_source.py`; dòng **31–89, 92–146**.
- **Symbol/selector:** `PcmStreamAudioSource, WavFileAudioSource`.
- **Hỗ trợ:** Nguồn PCM và WAV hiện hữu; WAV loader đọc PCM toàn file trước khi chia chunk.
- **Giới hạn:** Không có bằng chứng current MIA microphone/network ingress nối cả engine; giới hạn ring không giới hạn toàn bộ bộ nhớ WAV loader.
- **Git/diff:** f3168c1;3ad2904.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/adapters/audio_input/pcm_stream_source.py.txt` (cùng số dòng với source gốc).

<a id="e10"></a>
## E10

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/domain/pipeline_config.py`; dòng **6–64**.
- **Symbol/selector:** `PipelineConfig`.
- **Hỗ trợ:** Default 16kHz, ring30s, window2s/stride1.5s/overlap0.5s và stability3.
- **Giới hạn:** Defaults có code không đồng nghĩa cấu hình này đã được dùng trong đường completed-result E4.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/domain/pipeline_config.py.txt` (cùng số dòng với source gốc).

<a id="e11"></a>
## E11

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/sliding_window.py`; dòng **69–91, 93–100, 118–134**.
- **Symbol/selector:** `SlidingWindowSlicer.peek_next_slice, SlidingWindowSlicer.commit_slice, SlidingWindowSlicer.drain_tail`.
- **Hỗ trợ:** Peek/commit stride, đánh dấu discontinuity và tail theo thời lượng thật; private preview phục vụ transaction.
- **Giới hạn:** Window chồng lấn đúng thiết kế; không mặc nhiên phù hợp producer continuous exactly-once.
- **Git/diff:** 43237a7;1421de0;3ad2904; phần local xem E05.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/sliding_window.py.txt` (cùng số dòng với source gốc).

<a id="e12"></a>
## E12

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/streaming_pipeline.py`; dòng **113–145, 216–227, 163–189**.
- **Symbol/selector:** `StreamingPipeline._process_samples_locked, StreamingPipeline._acquire_slice, StreamingPipeline._close_meeting_locked`.
- **Hỗ trợ:** Có dispatch asyncio.gather, commit sau xử lý và flush tail hiện tại.
- **Giới hạn:** Có gather trong source không chứng minh genuine ASR+diarizer chạy đồng thời; port word-only khác đường E4.
- **Git/diff:** f7134d1;ef76501; local Phase2/4 E05.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/streaming_pipeline.py.txt` (cùng số dòng với source gốc).

<a id="e13"></a>
## E13

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/ports/speech_recognizer.py`; dòng **16–29**.
- **Symbol/selector:** `SpeechRecognizerPort.transcribe`.
- **Hỗ trợ:** Port legacy yêu cầu list[WordResult], không chứa full text độc lập với word list.
- **Giới hạn:** Đây là giới hạn contract hiện tại, không đủ chứng cứ kết luận người tạo port vi phạm thỏa thuận lúc đó.
- **Git/diff:** 426abc1.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/ports/speech_recognizer.py.txt` (cùng số dòng với source gốc).

<a id="e14"></a>
## E14

- **Nguồn:** `ENGINE:ASR/coordinator.py`; dòng **142–163, 217–339, 399–435**.
- **Symbol/selector:** `UtteranceRecord.effective_text, DualTrackASRCoordinator.__init__, DualTrackASRCoordinator.feed_audio`.
- **Hỗ trợ:** Producer có hai track, cursor liên tục, S02 authoritative và S01 fallback ở effective_text.
- **Giới hạn:** Không chứng minh S01 fallback/preview đã publish ra MIA; không nhận lại nguyên window overlap.
- **Git/diff:** cached bbf4d5f/c4597c7; so nội dung E06.
- **Bản đọc cố định:** `evidence/source/ENGINE/ASR/coordinator.py.txt` (cùng số dòng với source gốc).

<a id="e15"></a>
## E15

- **Nguồn:** `ENGINE:ASR/backends/sherpa_streaming.py`; dòng **394–475, 493–576, 777–802**.
- **Symbol/selector:** `SherpaZipformerStreamingSession.accept_audio_chunk, SherpaZipformerStreamingSession.finalize, SherpaZipformerStreamingBackend.create_session`.
- **Hỗ trợ:** Native S01 streaming session, accept/finalize và backend cấp session thực.
- **Giới hạn:** Tích hợp model pretrained không phải tự huấn luyện hoặc sáng tạo model Zipformer.
- **Git/diff:** c4597c7; byte-equal E06.
- **Bản đọc cố định:** `evidence/source/ENGINE/ASR/backends/sherpa_streaming.py.txt` (cùng số dòng với source gốc).

<a id="e16"></a>
## E16

- **Nguồn:** `ENGINE:ASR/backends/sherpa_offline.py`; dòng **511–577**.
- **Symbol/selector:** `SherpaZipformerOfflineBackend.transcribe`.
- **Hỗ trợ:** S02 offline transducer thực, audio guard, trả text và có thể không có word timing.
- **Giới hạn:** words=None hợp lệ trong contract engine, không phải lỗi mô hình tự nó.
- **Git/diff:** c4597c7; byte-equal E06.
- **Bản đọc cố định:** `evidence/source/ENGINE/ASR/backends/sherpa_offline.py.txt` (cùng số dòng với source gốc).

<a id="e17"></a>
## E17

- **Nguồn:** `ENGINE:ASR/contracts.py`; dòng **97–133, 171–218**.
- **Symbol/selector:** `ASRResult, ProjectedASRResult`.
- **Hỗ trợ:** ASRResult và ProjectedASRResult giữ full text, optional alignment/crop metadata.
- **Giới hạn:** Không tự tương thích port word-only MIA.
- **Git/diff:** c4597c7; byte-equal E06.
- **Bản đọc cố định:** `evidence/source/ENGINE/ASR/contracts.py.txt` (cùng số dòng với source gốc).

<a id="e18"></a>
## E18

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/_asr_normalization.py`; dòng **121–269**.
- **Symbol/selector:** `normalize_asr_result`.
- **Hỗ trợ:** Normalizer bảo toàn text, khai báo hệ tọa độ và xử lý timing/provenance/coverage thiếu.
- **Giới hạn:** Source local chưa commit; phase provenance không xác định một cá nhân tác giả.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/_asr_normalization.py.txt` (cùng số dòng với source gốc).

<a id="e19"></a>
## E19

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/_observation_reliability.py`; dòng **156–193, 196–211, 226–332, 335–450, 469–540**.
- **Symbol/selector:** `_runs, _stable_speakers, apply_observation, ResultTranscriptRouter, CompletedSegmentBridge.accept_completed`.
- **Hỗ trợ:** Full-text route, transaction/router, speech/speaker support và bridge diarizer đã có code.
- **Giới hạn:** Đường khác legacy window dispatch; thiếu timing/coverage và hỗ trợ độc lập có thể giữ speaker unknown.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/_observation_reliability.py.txt` (cùng số dòng với source gốc).

<a id="e20"></a>
## E20

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/_coordinator_binding.py`; dòng **91–128, 208–245, 254–270, 346–364**.
- **Symbol/selector:** `CoordinatorBinding._collect, CoordinatorBinding.feed, CoordinatorBinding._flush, CoordinatorBinding.close`.
- **Hỗ trợ:** Binding chỉ lấy offline_final/promoted, preflush trước close, giữ input/outbox và xử lý epoch.
- **Giới hạn:** Không tự publish S01 partial/fallback và không cung cấp remote ACK/durable restart.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/_coordinator_binding.py.txt` (cùng số dòng với source gốc).

<a id="e21"></a>
## E21

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/_producer_retention.py`; dòng **12–24, 27–77**.
- **Symbol/selector:** `revision_closed, prune_owned_producer`.
- **Hỗ trợ:** Revision-close và pruning chỉ trong ownership/lifecycle được bật, có gate với refinement.
- **Giới hạn:** Không phải cleanup mặc định áp dụng cho mọi producer; E4 dùng producer_lifecycle=False.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/_producer_retention.py.txt` (cùng số dòng với source gốc).

<a id="e22"></a>
## E22

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/speaker_registry.py`; dòng **42–79, 143–195**.
- **Symbol/selector:** `OnlineSpeakerRegistry.__init__, OnlineSpeakerRegistry.assign`.
- **Hỗ trợ:** Cosine-centroid, EMA, ID trong session, unknown khi mơ hồ.
- **Giới hạn:** ID ổn định về mặt state không chứng minh nhận đúng người thật.
- **Git/diff:** c404ac7.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/speaker_registry.py.txt` (cùng số dòng với source gốc).

<a id="e23"></a>
## E23

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/adapters/diarization/embedding_extractors.py`; dòng **107–122, 178–195, 197–215**.
- **Symbol/selector:** `AcousticSpectralEmbeddingExtractor.extract, PretrainedSpeakerEmbeddingExtractor.__init__, PretrainedSpeakerEmbeddingExtractor.extract`.
- **Hỗ trợ:** Default extractor dùng spectral fallback; nhánh neural chỉ chạy khi có embed_fn; không có loader model tự động.
- **Giới hạn:** Fallback là implementation có thật và được handoff cho phép; không được gọi là đã nạp neural chỉ vì tên lớp/model_name.
- **Git/diff:** f16b09b.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/adapters/diarization/embedding_extractors.py.txt` (cùng số dòng với source gốc).

<a id="e24"></a>
## E24

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/adapters/diarization/pyannote_adapter.py`; dòng **23–89, 134–162, 200–224**.
- **Symbol/selector:** `segment_slice_into_turns, PyannoteDiarizer.__init__, PyannoteDiarizer.diarize_turns`.
- **Hỗ trợ:** Default PyannoteDiarizer dùng extractor/registry hiện có, subwindow turns và energy gate.
- **Giới hạn:** model_name string không nạp pyannote pipeline; cần tách raw turn và public label.
- **Git/diff:** 1d9aadf.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/adapters/diarization/pyannote_adapter.py.txt` (cùng số dòng với source gốc).

<a id="e25"></a>
## E25

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/word_speaker_aligner.py`; dòng **1–154**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Có temporal attribution/word grouping làm contribution thực, ngoài phạm vi ring/slicer.
- **Giới hạn:** Không thay thế reliable word alignment hay speaker reference thật.
- **Git/diff:** 9b93a5b.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/word_speaker_aligner.py.txt` (cùng số dòng với source gốc).

<a id="e26"></a>
## E26

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/reconciliation_fsm.py`; dòng **116–158, 256–277, 299–302, 336–345**.
- **Symbol/selector:** `ReconciliationFSM.process_all, ReconciliationFSM._check_speaker_change, ReconciliationFSM._accept_reliable_observation, ReconciliationFSM._finalize_reliable_content`.
- **Hỗ trợ:** FSM legacy và private reliable entrypoints cùng tồn tại; threshold3/ID/revision được quản lý.
- **Giới hạn:** File mixed authorship: phần incoming khác các hook local; không gán toàn file cho một người.
- **Git/diff:** 7539b24;cc9c6ba;04613f6;985eef6; local E05.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/reconciliation_fsm.py.txt` (cùng số dòng với source gốc).

<a id="e27"></a>
## E27

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/transcript_serializer.py`; dòng **1–29**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Serializer tạo TranscriptSegment đúng v0.1.0 từ snapshot.
- **Giới hạn:** Không đồng nghĩa đã có mạng audio/browser ACK.
- **Git/diff:** 2051ecc.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/transcript_serializer.py.txt` (cùng số dòng với source gốc).

<a id="e28"></a>
## E28

- **Nguồn:** `MIA:packages/contracts/src/meeting_contracts/models/transcript.py`; dòng **8–33**.
- **Symbol/selector:** `TranscriptSegment`.
- **Hỗ trợ:** Public schema cho phép speaker unknown và quy định các trường/kiểu dữ liệu.
- **Giới hạn:** Schema hợp lệ chưa chứng nhận transcript đúng nội dung hoặc speaker đúng.
- **Git/diff:** d035ad8429f8ae4f21fdfb99b0d412bdeadd85fe; FOUNDATION_HISTORY.json.
- **Bản đọc cố định:** `evidence/source/MIA/packages/contracts/src/meeting_contracts/models/transcript.py.txt` (cùng số dòng với source gốc).

<a id="e29"></a>
## E29

- **Nguồn:** `MIA:apps/api/src/meeting_api/_audio_integration.py`; dòng **11–52, 55–69**.
- **Symbol/selector:** `attach_completed_audio, release_completed_audio`.
- **Hỗ trợ:** Opt-in attach dùng router/bridge/binding và gửi dict transcript tới room recipient.
- **Giới hạn:** Không tạo PCM ingress/client protocol; callback success không phải remote application ACK.
- **Bản đọc cố định:** `evidence/source/MIA/apps/api/src/meeting_api/_audio_integration.py.txt` (cùng số dòng với source gốc).

<a id="e30"></a>
## E30

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/adapters/asr/faster_whisper.py`; dòng **17–50, 74–87, 89–115**.
- **Symbol/selector:** `_parse_backend_words, FasterWhisperRecognizer._ensure_model, FasterWhisperRecognizer.transcribe`.
- **Hỗ trợ:** Legacy adapter chỉ giữ seg.words; thiếu numeric alignment được default/clamp; load exception trả None rồi [].
- **Giới hạn:** Hành vi source xác nhận; không có chứng cứ đây là nguyên nhân thất bại của native E2 (route khác).
- **Git/diff:** 9645b3a.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/adapters/asr/faster_whisper.py.txt` (cùng số dòng với source gốc).

<a id="e31"></a>
## E31

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/adapters/asr/whisper_cpp.py`; dòng **37–46, 48–84**.
- **Symbol/selector:** `WhisperCppRecognizer._ensure_model, WhisperCppRecognizer.transcribe`.
- **Hỗ trợ:** Legacy whisper.cpp chia đều token theo segment time, confidence cố định .85; load failure cũng bị chuyển thành [].
- **Giới hạn:** Đây là timing ước lượng, không được quảng bá là model alignment; current native campaign không dùng adapter này.
- **Git/diff:** 9645b3a.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/adapters/asr/whisper_cpp.py.txt` (cùng số dòng với source gốc).

<a id="e32"></a>
## E32

- **Nguồn:** `MIA:packages/audio/src/meeting_audio/application/benchmark.py`; dòng **44–82, 85–155**.
- **Symbol/selector:** `compute_optimal_speaker_mapping, compute_der`.
- **Hỗ trợ:** WER/DER/RTF scorer có code, DER hỗ trợ mapping/collar/overlap.
- **Giới hạn:** Scorer hiện hữu khác với có corpus diarization thật được nghiệm thu; mapping brute-force không chứng minh meeting-scale performance.
- **Git/diff:** 99e9af5;985eef6;eee75c9.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/src/meeting_audio/application/benchmark.py.txt` (cùng số dòng với source gốc).

<a id="e33"></a>
## E33

- **Nguồn:** `MIA:packages/audio/tests/unit/test_diarization_benchmark_e2e.py`; dòng **31–45, 48–71, 74–125**.
- **Symbol/selector:** `_synth_speaker_waveform, _TimelineWordRecognizer, test_multi_speaker_diarization_meets_der_and_rtf_targets`.
- **Hỗ trợ:** Test DER nhiều speaker dùng sóng sin tổng hợp và recognizer deterministic; có giá trị numerical/contract.
- **Giới hạn:** Không phải chứng nhận real-meeting DER <20% hoặc ASR latency thực.
- **Git/diff:** eee75c9.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/tests/unit/test_diarization_benchmark_e2e.py.txt` (cùng số dòng với source gốc).

<a id="e34"></a>
## E34

- **Nguồn:** `ENGINE:VAD/pipeline/streaming.py`; dòng **53–89, 178–249, 251–345**.
- **Symbol/selector:** `VADStreamingSession.__init__, VADStreamingSession.process_chunk, VADStreamingSession.flush`.
- **Hỗ trợ:** Causal VAD orchestration 4 tầng hiện hữu, streaming lifecycle.
- **Giới hạn:** Không suy ra độ chính xác phân loại từ tính nhất quán số học.
- **Git/diff:** b4862d4; c4597c7.
- **Bản đọc cố định:** `evidence/source/ENGINE/VAD/pipeline/streaming.py.txt` (cùng số dòng với source gốc).

<a id="e35"></a>
## E35

- **Nguồn:** `ENGINE:VAD/pipeline/noncausal.py`; dòng **148–226, 229–350, 395–397**.
- **Symbol/selector:** `fuse_bidirectional_noise, process_noncausal_audio, VADNonCausalRunner.causal`.
- **Hỗ trợ:** Có bidirectional noise fusion và offline non-causal runner.
- **Giới hạn:** E2–E5 chỉ chạy route causal; không lấy kết quả ấy chứng nhận non-causal.
- **Git/diff:** c4597c7.
- **Bản đọc cố định:** `evidence/source/ENGINE/VAD/pipeline/noncausal.py.txt` (cùng số dòng với source gốc).

<a id="e36"></a>
## E36

- **Nguồn:** `ENGINE:ASR/coordinator.py`; dòng **1055–1106, 1207–1248**.
- **Symbol/selector:** `DualTrackASRCoordinator.flush, DualTrackASRCoordinator.close`.
- **Hỗ trợ:** close set _is_closed trước flush; flush đóng thì return[]; cần explicit EOF.
- **Giới hạn:** Kết luận control-flow tĩnh, không tái hiện runtime mới. Binding preflush (E20) bảo vệ đường đã thử.
- **Git/diff:** cached c4597c7 + current source.
- **Bản đọc cố định:** `evidence/source/ENGINE/ASR/coordinator.py.txt` (cùng số dòng với source gốc).

<a id="e37"></a>
## E37

- **Nguồn:** `MIA:scripts/e1_benchmark/run.py`; dòng **24–40, 43–59, 95–182**.
- **Symbol/selector:** `load_backend, recognize, run`.
- **Hỗ trợ:** Worker E1 gọi backend native/default loaders, đóng băng PCM, checkpoint theo UID và model signature.
- **Giới hạn:** Đọc source/record không tương đương một phiên thực thi độc lập mới; mock trong pytest tách riêng.
- **Bản đọc cố định:** `evidence/source/MIA/scripts/e1_benchmark/run.py.txt` (cùng số dòng với source gốc).

<a id="e38"></a>
## E38

- **Nguồn:** `AUDIT:evidence/ARTIFACT_RECONCILIATION.json`; dòng **1–228**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Đối chiếu read-only SQL 1,041/model, tổng 3,123; aggregate normalized edit counts khớp E1; các trace zero/speaker/E4 khớp báo cáo.
- **Giới hạn:** Không chạy lại inference; raw records không phải chứng thư xác thực người chạy hoặc nguồn huấn luyện.

<a id="e39"></a>
## E39

- **Nguồn:** `MIA:scripts/audio_mvp_validation/run.py`; dòng **55–115, 118–204, 207–248**.
- **Symbol/selector:** `make_tracers, execute, run`.
- **Hỗ trợ:** E2–E5 worker gọi super backend thật và app opt-in, recipient in-process; không phải full legacy 5SP.
- **Giới hạn:** Diarizer là spectral default; recipient recorder không chứng minh browser/network audio. Executed source archive chỉ khác import blank line.
- **Bản đọc cố định:** `evidence/source/MIA/scripts/audio_mvp_validation/run.py.txt` (cùng số dòng với source gốc).

<a id="e40"></a>
## E40

- **Nguồn:** `AUDIT:evidence/EXISTING_TEST_RECORDS.json`; dòng **1–228**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Các JUnit hiện có được đếm lại; E2–E5 95+63 và log5=163, E1 134+19 follow-up; Phase2 59, Phase3 41, Phase4 32/509.
- **Giới hạn:** Không cộng suite lặp thành số test độc lập; đây là hồ sơ lịch sử, không phải test được audit chạy mới.

<a id="e41"></a>
## E41

- **Nguồn:** `MIA:packages/audio/docs/CP1_IMPLEMENTATION_REPORT.md`; dòng **152–178**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Claim CP1 opt-in normalization, giữ text/missing timing, 56 fixture cases.
- **Giới hạn:** Phải đối chiếu E18/source/tests; không có model inference từ test normalizer.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/docs/CP1_IMPLEMENTATION_REPORT.md.txt` (cùng số dòng với source gốc).

<a id="e42"></a>
## E42

- **Nguồn:** `MIA:packages/audio/docs/INTEGRATION_PHASE2_IMPLEMENTATION_REPORT.md`; dòng **36–62**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Claim route reliable full text, 59 focused cases; public legacy port chưa migrate.
- **Giới hạn:** Đây là report AI-assisted/uncommitted, không phải tên người thực hiện; scoped bằng E18–20 và E40.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/docs/INTEGRATION_PHASE2_IMPLEMENTATION_REPORT.md.txt` (cùng số dòng với source gốc).

<a id="e43"></a>
## E43

- **Nguồn:** `MIA:packages/audio/docs/INTEGRATION_PHASE3_RELEASE_GATE.md`; dòng **1–37**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Claim app attach/WebSocket contract và các gate production còn thiếu.
- **Giới hạn:** Test source dùng fake acoustic models/turns; không đổi thành genuine browser audio E2E.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/docs/INTEGRATION_PHASE3_RELEASE_GATE.md.txt` (cùng số dòng với source gốc).

<a id="e44"></a>
## E44

- **Nguồn:** `MIA:packages/audio/docs/INTEGRATION_PHASE4_RELEASE_GATE.md`; dòng **1–28**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Claim conditional lifecycle/ACK/pruning và nguy cơ experimental speaker confirmation.
- **Giới hạn:** No-refinement/ownership opt-in, fixtures và chưa production; E4 thực dùng lifecycleFalse.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/docs/INTEGRATION_PHASE4_RELEASE_GATE.md.txt` (cùng số dòng với source gốc).

<a id="e45"></a>
## E45

- **Nguồn:** `AUDIT:evidence/DATA_METADATA_AUDIT.json`; dòng **1–40**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** D1 metadata: không có speaker_annotation_available=True; longest eligible ~48.39s; D2 hiện38 records.
- **Giới hạn:** Không phải chứng minh toàn máy không có meeting; không nghe lại hoặc tạo GT mới; reviewer identity thiếu.

<a id="e46"></a>
## E46

- **Nguồn:** `MIA:apps/dataset_review/store.py`; dòng **20–91**.
- **Symbol/selector:** `Store`.
- **Hỗ trợ:** Review storage/provenance/revision và export có implementation.
- **Giới hạn:** Dữ liệu review không có định danh người review đáng tin để chia công từng cá nhân; OTHER không tự thành GT transcript.
- **Bản đọc cố định:** `evidence/source/MIA/apps/dataset_review/store.py.txt` (cùng số dòng với source gốc).

<a id="e47"></a>
## E47

- **Nguồn:** `ENGINE:VAD/report/tầng 4/PHASE_7C_5_4_4_ASR_MVP_HARDENING_REPORT.md`; dòng **11–37**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Report cũ dùng verdict MVP READY WITH DOCUMENTED LIMITATIONS cho VAD/ASR engineering.
- **Giới hạn:** Không đủ cho full MIA 5SP/diarization/meeting MVP; nhãn production-grade cần scope rõ.
- **Bản đọc cố định:** `evidence/source/ENGINE/VAD/report/tầng 4/PHASE_7C_5_4_4_ASR_MVP_HARDENING_REPORT.md.txt` (cùng số dòng với source gốc).

<a id="e48"></a>
## E48

- **Nguồn:** `ENGINE:tests/test_asr_native_concurrency.py`; dòng **79–104, 112–166, 174–222**.
- **Symbol/selector:** `_load_real_speech_fixture, test_real_s01_streaming_concurrent_sessions_shared_backend, test_real_s02_offline_concurrent_transcriptions_shared_backend`.
- **Hỗ trợ:** Có test native concurrency với model-availability guard; helper có fallback tone nếu không có fixture speech.
- **Giới hạn:** Không phủ nhận native-runtime tests; nhưng không là bằng chứng ASR+diarization đồng thời trên meeting có nhãn.
- **Bản đọc cố định:** `evidence/source/ENGINE/tests/test_asr_native_concurrency.py.txt` (cùng số dòng với source gốc).

<a id="e49"></a>
## E49

- **Nguồn:** `MIA:docs/W2-Concept/sections/audio_asr.tex`; dòng **275–301**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Attention/DTW alignment được đánh dấu proposed; khác token dedup/FSM đã có.
- **Giới hạn:** ENGINE:Diarization/DTW.py hiện rỗng; không có cơ sở gọi DTW tested.
- **Bản đọc cố định:** `evidence/source/MIA/docs/W2-Concept/sections/audio_asr.tex.txt` (cùng số dòng với source gốc).

<a id="e50"></a>
## E50

- **Nguồn:** `AUDIT:evidence/FOUNDATION_HISTORY.json`; dòng **1–3**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Public transcript boundary có commit Vo Minh Tri; không gán công định nghĩa schema cho mọi người dùng serializer.
- **Giới hạn:** Không đánh giá các nhóm khác ngoài phần liên quan; author metadata không là sole intellectual authorship.
- **Git/diff:** d035ad8429f8ae4f21fdfb99b0d412bdeadd85fe;c99d1888f0bb345dbdeb823b794756b5e427e9c3.

<a id="e51"></a>
## E51

- **Nguồn:** `AUDIT:evidence/CACHED_data_raw_intelligence_qmsum.dvc.txt`; dòng **1–7**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Cache main có registry QMSum; cần phân biệt metadata/DVC với media+speaker-time reference thật.
- **Giới hạn:** Không fetch/pull DVC; không coi con trỏ này là dữ liệu diarization đủ điều kiện trong current MIA.
- **Git/diff:** cached ENGINE:mia-target/main 0c063ffd4134f24abba11f1cbb658c4e99729f89.

<a id="e52"></a>
## E52

- **Nguồn:** `AUDIT:evidence/REVIEWED_TEXT_CHECK.json`; dòng **1–72**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Từ raw trace: 14 positive variants, 11 exact normalized matches, 14 matching first/last tokens.
- **Giới hạn:** Các biến thể không độc lập; không phải natural quiet corpus hay chứng nhận onset/offset âm học.

<a id="e53"></a>
## E53

- **Nguồn:** `MIA:packages/audio/docs/ASR_HANDOFF.md`; dòng **1–61**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Handoff mô tả fallback/custom speaker backend; không mặc định xem fallback là vi phạm cam kết neural.
- **Giới hạn:** Tài liệu không chứng minh neural model đã nạp hay được nghiệm thu.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/docs/ASR_HANDOFF.md.txt` (cùng số dòng với source gốc).

<a id="e54"></a>
## E54

- **Nguồn:** `MIA:packages/audio/docs/README.md`; dòng **1–10**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** README foundation có mô tả chưa có ASR; phải giới hạn theo revision/scope.
- **Giới hạn:** Không dùng tài liệu foundation để phủ nhận source mới ở worktree.
- **Bản đọc cố định:** `evidence/source/MIA/packages/audio/docs/README.md.txt` (cùng số dòng với source gốc).

<a id="e55"></a>
## E55

- **Nguồn:** `MIA:apps/api/src/meeting_api/settings.py`; dòng **1–54**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Các feature flags audio/experimental/lifecycle mặc định được khai báo rõ trong settings.
- **Giới hạn:** Default setting không chứng minh mọi deployment sử dụng cùng giá trị.
- **Bản đọc cố định:** `evidence/source/MIA/apps/api/src/meeting_api/settings.py.txt` (cùng số dòng với source gốc).

<a id="e56"></a>
## E56

- **Nguồn:** `ENGINE:Diarization/DTW.py`; dòng **file rỗng, không có số dòng hợp lệ**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Placeholder DTW hiện rỗng, SHA-256 được lưu ở SOURCE_INDEX.
- **Giới hạn:** Không có dòng hoặc symbol hợp lệ; không khẳng định mọi thuật toán alignment nơi khác đều vắng mặt.
- **Bản đọc cố định:** `evidence/source/ENGINE/Diarization/DTW.py.txt` (cùng số dòng với source gốc).

<a id="e57"></a>
## E57

- **Nguồn:** `PROTO:speaker_recognition_mquan/asr_engine.py`; dòng **15–93**.
- **Symbol/selector:** `ZipformerASREngine`.
- **Hỗ trợ:** Wrapper Zipformer/Sherpa nhận chunks trong prototype; đây là ASR chứ không là speaker recognition.
- **Giới hạn:** Source có thực không thay thế runtime acceptance của MIA.
- **Git/diff:** 4b331e7a757c8770dffc499958f68dc8497e7753.
- **Bản đọc cố định:** `evidence/source/PROTO/speaker_recognition_mquan/asr_engine.py.txt` (cùng số dòng với source gốc).

<a id="e58"></a>
## E58

- **Nguồn:** `MIA:docs/contracts/TRANSCRIPT.md`; dòng **1–71**.
- **Symbol/selector:** `toàn tài liệu/JSON hoặc đoạn có anchor như range nêu trên`.
- **Hỗ trợ:** Transcript v0.1 quy định schema, stream identity/revisions và partial/final semantics.
- **Giới hạn:** Contract không tự cung cấp transport audio, durable delivery hoặc remote application ACK.
- **Bản đọc cố định:** `evidence/source/MIA/docs/contracts/TRANSCRIPT.md.txt` (cùng số dòng với source gốc).

## Nguồn raw cho số liệu tổng hợp

E38 đọc `MIA:artifacts/asr_benchmark/e1/20261106T103524Z/{S01,S02,PhoWhisper}_results.sqlite` bằng URI mode=ro, `SELECT record FROM predictions`; mỗi UID phải khớp source/ref/prepared SHA trong `manifest.jsonl` (1–1041). Tổng edit counts đọc `scores.jsonl` (1–3015), không tính lại inference. Script đối chiếu: `evidence/inspect_evidence.py::main`.

Trace MVP: `MIA:artifacts/audio_mvp_validation/e2_e5/20261106T122751Z/traces/E2_00_digital_zero.json` đến `E2_04_digital_zero.json`, selector `$.crops`, `$.s02_invocations`, `$.public_payloads`; toàn bộ 24 trace dùng `$.integrity.latest`, `$.diarizer_identity`. Clip E4: `E4_23_longest_eligible_real_clip.json`, selector `$.duration_s`, `$.elapsed_s`, `$.public_payloads`. Chúng có hash được bảo toàn trong baseline/control; không dựa chỉ vào kết luận của Markdown.
