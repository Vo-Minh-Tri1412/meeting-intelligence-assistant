# Shared English project report

This report is for the entire six-person project team.
It contains a common overview and three module sections.

| Section | Source | Owners | Status |
|---|---|---|---|
| 1: Project overview | sections/overview.tex | Shared review | Written from accepted decisions and verified foundation work |
| 2: Audio and ASR | sections/audio_asr.tex | Nguyễn Minh Quân, Nguyễn Tấn Tài | Empty |
| 3: ML and LLM | sections/ml_llm.tex | Võ Minh Trí, Trần Hải Thiên | Empty |
| 4: Workspace and web application | sections/workspace_ui.tex | Nguyễn Hoàng Long, Tô Phúc Thành | Empty |

Each pair edits its own file and can add subsections/files as needed.
Module sections should eventually explain the four Computational Thinking steps, implementation
choices, actual validation results and both members' individual completion reports.
The main file combines all parts. Coordinate changes to metadata, shared styles and the overview.

## Cover and metadata

metadata.tex holds all six names/IDs, course, date and the official submission group number.
Internal team numbers are not the official group number. Set that value before submission.
sections/title.tex preserves the cover style and shows all three module teams.
The university logo is from the supplied template; the diagrams are editable TikZ vectors.

## Build

Use a TeX distribution containing XeLaTeX and latexmk. From this folder:

    latexmk -jobname=project-report -interaction=nonstopmode -halt-on-error main.tex

Preview: output/pdf/project-report.pdf. Build products are ignored by Git.
If a Windows PDF viewer locks that file, close that preview or use a different jobname.
The report-preview GitHub workflow also compiles the source and offers a PDF artifact.

The overview distinguishes accepted design, implemented foundation and future evaluation.
No ASR/ML/LLM product results or individual completion claims are fabricated.
The final submission must use the official group number and stay within 30 pages.
