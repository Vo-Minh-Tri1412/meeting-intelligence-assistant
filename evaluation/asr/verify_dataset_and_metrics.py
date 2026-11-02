"""Evaluate paired ASR JSONL files with explicit syllable-WER and character normalization.

Run from the repository root with python -m evaluation.asr.verify_dataset_and_metrics.
This normalizer is new; results do not reproduce the historical, unavailable word segmenter.
"""

import argparse
import hashlib
import json
import unicodedata
from datetime import UTC, datetime
from pathlib import Path


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFC", text).casefold()
    text = "".join(" " if unicodedata.category(c).startswith("P") else c for c in text)
    return " ".join(text.split())


def edits(reference, hypothesis) -> int:
    previous = list(range(len(hypothesis) + 1))
    for i, left in enumerate(reference, 1):
        current = [i]
        for j, right in enumerate(hypothesis, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1,
                               previous[j - 1] + (left != right)))
        previous = current
    return previous[-1]


def read_index(path: Path) -> dict:
    result = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        identifier = row["sample_id"]
        if identifier in result:
            raise ValueError(f"Duplicate sample_id: {identifier}")
        result[identifier] = row
    if not result:
        raise ValueError("Evaluation input is empty")
    return result


def evaluate(references: dict, predictions: dict) -> dict:
    if references.keys() != predictions.keys():
        raise ValueError("Predictions must cover exactly the manifest's sample IDs")
    syllables = characters = syllable_errors = character_errors = 0
    empty = false_speech = 0
    for identifier, row in references.items():
        prediction = predictions[identifier]
        hypothesis = next((prediction[k] for k in ("hypothesis_raw", "raw_transcript", "text")
                           if k in prediction), None)
        if not isinstance(hypothesis, str) or not isinstance(row.get("reference_text"), str):
            raise ValueError("Reference and hypothesis must be explicit text, including empty strings")
        ref, hyp = normalize(row["reference_text"]), normalize(hypothesis)
        if not ref:
            empty += 1
            false_speech += bool(hyp)
            continue
        ref_char, hyp_char = ref.replace(" ", ""), hyp.replace(" ", "")
        syllables += len(ref.split())
        characters += len(ref_char)
        syllable_errors += edits(ref.split(), hyp.split())
        character_errors += edits(ref_char, hyp_char)
    return {
        "samples": len(references), "speech_samples": len(references) - empty,
        "normalizer": "nfc-casefold-punctuation-space-v1; digits retained; no word segmentation",
        "reference_syllables": syllables, "syllable_errors": syllable_errors,
        "syllable_wer": syllable_errors / syllables if syllables else None,
        "reference_characters": characters, "character_errors": character_errors,
        "cer": character_errors / characters if characters else None,
        "empty_reference_samples": empty, "false_speech_on_empty": false_speech,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--predictions", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        result = evaluate(read_index(args.manifest), read_index(args.predictions))
        result["sha256"] = {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in
                            (("manifest", args.manifest), ("predictions", args.predictions))}
        out = args.output or Path("evaluation/reports/asr") / (datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ") + ".json")
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open("x", encoding="utf-8") as stream:
            stream.write(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result, indent=2))
    except (OSError, ValueError, KeyError) as exc:
        parser.exit(1, f"Evaluation failed: {exc}\n")


if __name__ == "__main__":
    main()
