"""Deterministic syllable/token WER and codepoint CER, with explicit policies."""

import unicodedata


def normalize(text, view="normalized"):
    text = unicodedata.normalize("NFC", text)
    if view == "normalized":
        text = "".join(" " if unicodedata.category(c).startswith("P") else c for c in text.casefold())
    elif view != "strict":
        raise ValueError("unknown scoring view")
    return " ".join(text.split())


def edits(reference, hypothesis):
    """Levenshtein traceback. Tie policy: substitution, deletion, insertion."""
    n, m = len(reference), len(hypothesis)
    if n*m > 4_000_000:
        raise ValueError("alignment exceeds bounded scoring budget")
    rows = [list(range(m+1))]
    for i, a in enumerate(reference, 1):
        row = [i]
        previous = rows[-1]
        for j, b in enumerate(hypothesis, 1):
            row.append(min(previous[j-1]+(a != b), previous[j]+1, row[-1]+1))
        rows.append(row)
    s = d = ins = 0
    pairs = []
    i, j = n, m
    while i or j:
        if i and j and reference[i-1] == hypothesis[j-1] and rows[i][j] == rows[i-1][j-1]:
            i, j = i-1, j-1
        elif i and j and rows[i][j] == rows[i-1][j-1]+1:
            s += 1
            pairs.append(["S", reference[i-1], hypothesis[j-1]])
            i, j = i-1, j-1
        elif i and rows[i][j] == rows[i-1][j]+1:
            d += 1
            pairs.append(["D", reference[i-1], ""])
            i -= 1
        else:
            ins += 1
            pairs.append(["I", "", hypothesis[j-1]])
            j -= 1
    return {"S": s, "D": d, "I": ins, "N": n, "errors": s+d+ins,
            "rate": (s+d+ins)/n if n else None, "empty_reference": n == 0,
            "operations": list(reversed(pairs))}


def score(reference, hypothesis, view):
    ref, hyp = normalize(reference, view), normalize(hypothesis, view)
    return {"wer": edits(ref.split(), hyp.split()),
            "cer": edits(list(ref.replace(" ", "")), list(hyp.replace(" ", "")))}


def aggregate(scores):
    result = {}
    for metric in ("wer", "cer"):
        totals = {key: sum(row[metric][key] for row in scores) for key in ("S", "D", "I", "N", "errors")}
        result[metric] = {**totals, "rate": totals["errors"]/totals["N"] if totals["N"] else None}
    return result
