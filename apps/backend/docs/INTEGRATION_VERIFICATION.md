# PR #12 integration follow-up — 2026-11-06

The follow-up preserves the original web implementation and resolves its merge/lockfile
conflict against current main in one additional commit.

- Frontend npm/CI/schema paths now use `apps/frontend`; generated types were relocated and
  the lockfile preserves both UI and contract-generation dependencies.
- Nine Node tests cover forbidden room entry/SDP relay, authorized peer isolation, the
  two-party room limit, lookup failure, wrong-password rejection, slot-claim races and
  absent/failing Redis. Native bcrypt hash/compare also passed locally.
- The expired-session browser probe now stops on `/login` with local auth removed. It
  made two development-mode workspace requests over 1.2 seconds, versus the previous 64-request loop.
- Socket reconnection rejoins after local media preparation. Server room membership is
  checked against the persisted owner/participant; packet relay uses only the joined room.
- Full Python suite: 269 passed, 7 optional-model/Torch skips. Frontend contract checking
  and production build, Ruff and payload/layout guards passed.
- README links and SVG XML were checked. Screenshots use fixture accounts/API responses
  and synthetic video streams; they are layout evidence, not physical-device call validation.

Real MongoDB integration and cross-network physical audio/video calls were not part of this
offline test run. Browser-call audio → Python ASR/Gemini and task/calendar execution remain
separate work, as documented in the shared implementation-status matrix.
