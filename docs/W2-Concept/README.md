# Shared English project report

This report is for the entire six-person project team.
It contains a common overview and three module sections.

| Section | Source | Owners | Status |
|---|---|---|---|
| 1: Project overview | sections/overview.tex | Shared review | Problem, teams and detailed system design |
| 2: Audio and ASR | sections/audio_asr.tex | Nguyễn Minh Quân, Nguyễn Tấn Tài | CT/concept draft; MVP implementation/test evidence needs updating |
| 3: ML and LLM | sections/ml_llm.tex | Võ Minh Trí, Trần Hải Thiên | Six-page CT and mathematical design |
| 4: Workspace and web application | sections/workspace_ui.tex | Nguyễn Hoàng Long, Tô Phúc Thành | Draft concept and review-first design |

Each pair edits its own file and can add subsections/files as needed.
Module sections should eventually explain the four Computational Thinking steps, implementation
choices, actual validation results and both members' individual completion reports.
The main file combines all parts. Coordinate changes to metadata, shared styles and the overview.

## Cover and metadata

metadata.tex holds all six names/IDs, course, date and the official submission group number.
Internal team numbers are not the official group number. Set that value before submission.
sections/title.tex preserves the cover style and shows all three module teams.
The university logo is from the supplied template; the diagrams are editable TikZ vectors.
Cross-module diagrams live in figures/ and are included by sections/overview.tex.

## Build

Use a TeX distribution containing XeLaTeX and latexmk. From this folder:

    latexmk -jobname=project-report -interaction=nonstopmode -halt-on-error main.tex

Preview: output/pdf/project-report.pdf. Build products are ignored by Git.
If a Windows PDF viewer locks that file, close that preview or use a different jobname.
The report-preview GitHub workflow also compiles the source and offers a PDF artifact.

The shared overview occupies six body pages. Section 3 is limited to six body pages and is
split into six focused sources under sections/intelligence/. Its wrapper records start/end
labels so the page span can be checked after compilation. Each module begins on a fresh page.

Keep diagrams with their explanations and inspect the rendered PDF after edits; a short
paragraph overflow must not create a nearly empty page. Sections 2 and 4 contain concept
drafts; their owners must align implementation/completion claims with current code and tests.
References are shared in refs.bib and appear at the end of the full report.
The completed group report remains subject to the course limit of 30 pages.

Section 3 connects CT to transcript abstraction, context-aware features, masked two-head
learning, chain-rule derivatives, routing risk, BM25 retrieval, causal attention, controlled
tool execution and stateful evaluation. TF-IDF/MLP is a worked mathematical baseline;
the two-output contract does not depend on that particular encoder.

## Writing boundaries

Section 1 explains the problem, MVP, teams and the agreed system design in enough detail to show
how the application works. Keep the live processing flow, call/no-call and fast/deep branches,
context composition, state ownership, checkpoints, asynchronous-result handling, proposal review,
application checks and final reconciliation here. These are shared design decisions.

Sections 2--4 explain the algorithms inside each module: audio/model implementation, numerical
representations, ML architecture/training/labels, prompt and retrieval implementation, calendar
rule implementation, UI details and measured evaluation. The overview can state their external
behavior without reproducing their internal algorithms.

DVC, authentication, package/environment configuration, CI and Git instructions stay in
[internal documentation](../README.md). Do not shorten shared system design to remove those
operational details; they serve different purposes.

The overview describes the agreed concept without claiming completed module implementations.
No ASR/ML/LLM product results or individual completion claims are fabricated.
The final submission must use the official group number and stay within 30 pages.
