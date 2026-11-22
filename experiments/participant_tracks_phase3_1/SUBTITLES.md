# Presentation-only subtitle splitting

Each card represents exactly one raw source segment. The pilot shows the original source sample range, the source segment and track IDs, and the existing speaker attribution. Track ownership is displayed separately. A null speaker stays UNKNOWN / UNVERIFIED. There is no speaker inference or combining records across speakers.

The frontend picks token boundaries with punctuation and readable lengths, then slices the exact raw string, preserving whitespace and repeats. A future semantic proposer can supply an ordered array of integer token offsets. Invalid or rewriting proposals are ignored. There is no AI call in this implementation.

There are no per-line timestamps, new TranscriptSegment records, subtitle alignment sidecars, or changes to native, merge, or ZIP code. The original source files and any previous exports retain their provenance.

The frontend regression test covers punctuation, long rows, repeats, whitespace, and accepted/rejected offsets. The existing merge integration verifies that clock revisions still operate on raw transcript files.
