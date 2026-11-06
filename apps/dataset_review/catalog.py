"""Read-only D1 joins, scoped file access and deterministic review sets."""

import hashlib
import json
import os
import stat
from pathlib import Path, PurePosixPath

MAX_BYTES = 64 * 1024 * 1024
SEED = 20261106


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(value):
    return digest(json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8"))


def jsonl(path):
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


class DataError(ValueError):
    """Readable, safe error message; do not expose absolute filesystem paths."""


def reject_links(path):
    """Reject links/reparse points, including junctions and root ancestors."""
    for component in reversed((path, *path.parents)):
        info = component.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 1024:
            raise DataError("Đường dẫn có liên kết/junction; ứng dụng từ chối đọc.")


def opened_path(handle):
    if os.name == "nt":
        import ctypes
        import msvcrt
        from ctypes import wintypes

        function = ctypes.windll.kernel32.GetFinalPathNameByHandleW
        function.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
        function.restype = wintypes.DWORD
        buffer = ctypes.create_unicode_buffer(32768)
        length = function(msvcrt.get_osfhandle(handle.fileno()), buffer, len(buffer), 0)
        if not 0 < length < len(buffer):
            raise DataError("Không xác minh được đường dẫn file đã mở.")
        return Path(buffer.value.removeprefix("\\\\?\\"))
    link = Path(f"/proc/self/fd/{handle.fileno()}")
    if link.exists():
        return link.resolve()
    raise DataError("Nền tảng chưa hỗ trợ kiểm tra file handle an toàn.")


class Catalog:
    def __init__(self, audit_dir, roots_config):
        self.audit_dir = Path(os.path.abspath(audit_dir))
        config = json.loads(Path(roots_config).read_text(encoding="utf-8"))
        self.roots = {key: Path(os.path.abspath(value)) for key, value in config["roots"].items()}
        for root in self.roots.values():
            reject_links(root)
        queue = list(jsonl(self.audit_dir / "audited_review_queue.jsonl"))
        wanted = {row["id"] for row in queue}
        self.queue = {row["id"]: row for row in queue}
        self.records = {}
        sources = set()
        for row in queue:
            for ref in row.get("transcript_references", []) + row.get("conflicting_reference_locations", []):
                sources.add(ref["source"])
        self.all_rows = {}
        for row in jsonl(self.audit_dir / "audited_inventory.jsonl"):
            if row["id"] in wanted | sources:
                self.all_rows[row["id"]] = row
                if row["id"] in wanted:
                    self.records[row["id"]] = row
        if len(queue) != len(wanted) or wanted != self.records.keys():
            raise DataError("Queue D1 thiếu audio hoặc trùng ID; không tự thay mẫu khác.")
        if any(row["kind"] != "audio" for row in self.records.values()):
            raise DataError("Queue chứa mục không phải audio.")
        self.tokens = {digest(identity.encode()): identity for identity in wanted}
        self.refs = {}
        requested = {(r["source"], r["line"]) for q in queue for r in
                     q.get("transcript_references", []) + q.get("conflicting_reference_locations", [])}
        for row in jsonl(self.audit_dir / "annotations.jsonl"):
            if (row["source"], row["line"]) in requested:
                self.refs[(row["source"], row["line"])] = row
        self.sets, self.selection = self.select(queue)

    def scoped_read(self, identity):
        row = self.all_rows.get(identity)
        if row is None:
            raise DataError("ID không có trong allowlist manifest.")
        relative = row["path"]
        parts = PurePosixPath(relative).parts
        if (not parts or relative.startswith("/") or "\\" in relative or ":" in relative
                or "\x00" in relative or any(p in ("..", ".") for p in parts)):
            raise DataError("Đường dẫn không hợp lệ trong manifest.")
        root = self.roots.get(row["root"])
        if root is None:
            raise DataError("Root không có trong allowlist.")
        path = root.joinpath(*parts)
        try:
            reject_links(path)
            flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
            descriptor = os.open(path, flags)
            with os.fdopen(descriptor, "rb") as handle:
                final = opened_path(handle)
                # Check the actual handle before reading; catches a junction race.
                if os.path.normcase(str(final)) != os.path.normcase(str(path)):
                    raise DataError("File đã mở không còn trùng đường dẫn được cho phép.")
                reject_links(path)
                if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                    raise DataError("Nguồn không phải file thường.")
                data = handle.read(MAX_BYTES + 1)
                if len(data) > MAX_BYTES:
                    raise DataError("File vượt giới hạn đọc an toàn 64 MiB; cần kiểm tra riêng.")
                return data
        except OSError as exc:
            raise DataError("Không mở được file nguồn; file có thể đã di chuyển hoặc bị khóa.") from exc

    def identity(self, token):
        try:
            return self.tokens[token]
        except KeyError as exc:
            raise DataError("Mẫu không có trong queue cho phép.") from exc

    def select(self, queue):
        def rank(row):
            return fingerprint([SEED, row["id"]])
        unique = []
        seen = set()
        for row in queue:
            sha = self.records[row["id"]]["sha256"]
            if sha not in seen:
                seen.add(sha)
                unique.append(row)
        chosen = set()
        buckets = {}
        predicates = {
            "conflict": lambda w: "SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES" in w,
            "suspicious_audio": lambda w: bool(set(w) & {
                "PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS", "FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS",
                "QUIET_RECORDING_INDICATOR", "RANGE_OVERSHOOT_INDICATOR"}),
            "no_speech_annotation": lambda w: bool(set(w) & {
                "NO_SPEECH_LABEL_REQUIRES_LISTENING", "UNFILLED_ANNOTATION_TEMPLATE",
                "INLINE_NOISE_MARKER", "NON_NFC_TEXT", "MISSING_TRANSCRIPT"}),
            "general_control": lambda w: not w,
        }
        for category, predicate in predicates.items():
            candidates = [r for r in unique if r["id"] not in chosen and predicate(r["warnings"])]
            def priority(row):
                warnings = row["warnings"]
                if category == "suspicious_audio":
                    level = 0 if "PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS" in warnings else (
                        1 if "FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS" in warnings else 2)
                else:
                    level = 0 if "NO_SPEECH_LABEL_REQUIRES_LISTENING" in warnings else 1
                return (level, rank(row))
            buckets[category] = sorted(candidates, key=priority)[:5]
            chosen.update(r["id"] for r in buckets[category])
        order = [bucket[i] for i in range(5) for bucket in buckets.values() if i < len(bucket)]
        fill = [r for r in sorted(unique, key=rank) if r["id"] not in chosen][:max(0, 20-len(order))]
        order += fill
        def token(row):
            return digest(row["id"].encode())
        categories = {r["id"]: category for category, values in buckets.items() for r in values}
        return {"starter": [token(r) for r in order], "full": [token(r) for r in queue]}, {
            "schema_version": "D2.1", "seed": SEED, "method": "5 per category without replacement; interleaved; seeded fill if short",
            "composition": {k: len(v) for k, v in buckets.items()}, "fill": len(fill),
            "starter_ids": [r["id"] for r in order], "full_count": len(queue),
            "starter_items": [{"id": r["id"], "category": categories.get(r["id"], "deterministic_fill"),
                               "source_audio_sha256": self.records[r["id"]]["sha256"]} for r in order],
            "no_duplicate_starter_audio": len({self.records[r["id"]]["sha256"] for r in order}) == len(order),
        }

    def reference(self, ref):
        source, number = ref["source"], ref["line"]
        result = {"key": fingerprint([source, number]), "source": source, "line": number,
                  "text": None, "error": None, "d1_match": False}
        try:
            annotated = self.refs[(source, number)]
            raw = self.scoped_read(source).decode("utf-8-sig").splitlines()[number-1]
            if source.endswith("transcriptAll.txt"):
                pieces = raw.split("|")
                expected = annotated.get("filename")
                if len(pieces) < 3 or pieces[0].strip() != expected:
                    raise DataError("Dòng transcript không còn ánh xạ đúng audio D1.")
                text = pieces[1]
                comparison = text.strip()
            elif source.endswith(".jsonl"):
                line = json.loads(raw)
                if (line.get("sample_id") != annotated.get("sample_id")
                        or line.get("audio_path") != annotated.get("declared_audio_path")):
                    raise DataError("Ánh xạ reference trong manifest đã thay đổi.")
                text = line["reference_text"]
                if not isinstance(text, str):
                    raise DataError("Reference không phải văn bản.")
                comparison = text
            else:
                raise DataError("Định dạng reference chưa được hỗ trợ; không đoán nội dung.")
            result.update(text=text, text_sha256=digest(text.encode()),
                          d1_match=digest(comparison.encode()) == annotated["raw_text_sha256"])
        except (DataError, KeyError, IndexError, UnicodeError, ValueError) as exc:
            result["error"] = str(exc) if isinstance(exc, DataError) else "Không đọc được reference gốc tại vị trí D1."
        return result

    def item(self, token):
        identity = self.identity(token)
        row, queue = self.records[identity], self.queue[identity]
        audio_error = None
        actual = None
        try:
            actual = digest(self.scoped_read(identity))
            if actual != row["sha256"]:
                audio_error = "SHA-256 audio đã đổi so với D1. Không phát file đã thay đổi."
        except DataError as exc:
            audio_error = str(exc)
        references = []
        seen = set()
        for ref in queue.get("transcript_references", []) + queue.get("conflicting_reference_locations", []):
            key = (ref["source"], ref["line"])
            if key not in seen:
                references.append(self.reference(ref))
                seen.add(key)
        reference_hash = fingerprint(references)
        context = fingerprint([identity, actual, audio_error, reference_hash])
        return {"token": token, "sample_id": identity, "short_id": Path(row["path"]).name,
                "dataset": row["dataset"], "duration_s": row.get("audio", {}).get("duration_s"),
                "audio_sha256": actual, "d1_audio_sha256": row["sha256"], "audio_error": audio_error,
                "references": references, "reference_hash": reference_hash, "context_hash": context,
                "warnings": row["warnings"], "d1_decision": row["decision"],
                "audio_indicators": {key: row.get("audio", {}).get(key) for key in
                                     ("rms", "peak", "quiet_frame_ratio", "longest_quiet_s")},
                "speaker_status": "Chưa xác minh người nói", "content_accuracy": "NOT_VERIFIED"}


def validate_output(path, catalog):
    path = Path(os.path.abspath(path))
    forbidden = [catalog.audit_dir, *catalog.roots.values()]
    if any(path.is_relative_to(root) or root.is_relative_to(path) for root in forbidden):
        raise DataError("Không được lưu review vào dữ liệu nguồn hoặc output D1.")
    ancestor = path
    while not ancestor.exists():
        ancestor = ancestor.parent
    reject_links(ancestor)
    path.parent.mkdir(parents=True, exist_ok=True)
    reject_links(path.parent)
    if path.exists():
        reject_links(path)
    return path
