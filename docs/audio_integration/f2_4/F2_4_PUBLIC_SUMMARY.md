# F2.4 — Offline clustering diagnostic

On the development interview, neither average-linkage hierarchical nor spectral clustering showed an acceptable trade-off against the F2.3 candidate. Known-two-speaker spectral clustering with nonoverlapping anchors produced 72.720 s correct, 29.400 s incorrect and 21.840 s unknown, versus 77.980 / 2.645 / 43.335 s for the existing candidate. The reference is partial and these are in-sample diagnostic figures, not DER or independent acceptance.

The offline implementation gate therefore remains closed. No new production adapter or public speaker policy was enabled. Relevant F1, F2.2, F2.3, FSM and contract regressions: 83 passed, 0 failed, 0 skipped. No new neural or ASR inference was performed in F2.4.
