"""Preserve the current transcript and expose decision cues separately from old context."""

import re
import unicodedata
from collections.abc import Sequence

import numpy as np
from scipy import sparse
from sklearn.feature_extraction.text import TfidfVectorizer

from meeting_intelligence.ml.config import TrainConfig
from meeting_intelligence.ml.data import RouterSample
from meeting_intelligence.ml.features import RouterFeatures, RouterText

# These cue groups describe the existing router label rubric. They are features, not rules that
# can trigger Gemini by themselves. Multiple cues in one window remain visible to the classifier.
CUES = tuple(re.compile(pattern, re.IGNORECASE) for pattern in (
    r"\b(?:giao(?: cho| việc)?|phân công|assign(?:ed)?|responsible for|take ownership)\b",
    r"\b(?:sẽ|nhận|phụ trách|cam kết|will|i'll|we'll|take care of)\s+"
    r"(?:\w+\s+)?(?:gửi|soạn|làm|viết|chạy|tạo|test|kiểm tra|chuẩn bị|cập nhật|hoàn thành|send|write|run|check|finish)\b",
    r"\b(?:deadline|hạn cuối|trước \d|ngày mai|tuần sau|due|by tomorrow|next week|by friday)\b",
    r"\b(?:chốt|thống nhất|xác nhận|đồng ý|agreed|decided|confirm(?:ed)?)\b",
    r"\b(?:dời|lùi|đổi|thay đổi|điều chỉnh|kéo dài|reschedul\w*|move it|push back|instead)\b",
    r"\b(?:từ chối|hủy|không thể nhận|cancel\w*|declin\w*|cannot take)\b",
    r"\b(?:chuyển (?:chủ|giao|người phụ trách)|đổi owner|handoff|hand off|reassign\w*)\b",
    r"\b(?:phụ thuộc|chỉ khi|sau khi|trước khi|depends on|only if|until|provided that)\b",
    r"\b(?:trùng lặp|trùng nhau|gộp|việc cũ|đã giao|duplicate|merge|previous task)\b",
    r"\b(?:giả thuyết|nguyên nhân|khoanh vùng|sự cố|lỗi nghiêm trọng|timeout|incident|root cause|diagnos\w*)\b",
    r"\b(?:chưa (?:chốt|giao|quyết|cần)|để (?:sau|lát bàn)|không tạo task|chưa có ai|not yet|no decision|just a suggestion)\b",
    r"\b(?:chào mọi người|kết thúc|cảm ơn|không có thêm|thank you|that's all|moving on)\b",
))


class WindowFeatures(RouterFeatures):
    def __init__(self, config: TrainConfig) -> None:
        super().__init__(config)
        self.recent_chars = config.recent_context_chars
        self.words = TfidfVectorizer(ngram_range=(1, 2), min_df=config.min_df,
                                     max_features=config.max_features, dtype=np.float32)

    def fit(self, train: list[RouterSample]) -> "WindowFeatures":
        if not train or any(row.split != "train" for row in train):
            raise ValueError("Feature fitting accepts training records only")
        current = [row.text for row in train]
        self.vectorizer.fit(current)
        self.words.fit(current)
        return self

    def transform(self, samples: Sequence[RouterText]) -> sparse.csr_matrix:
        current = [row.text for row in samples]
        recent = [row.context[-self.recent_chars:] if self.recent_chars else "" for row in samples]
        cues = np.asarray(
            [[min(sum(1 for _ in pattern.finditer(text)), 3) / 3 for pattern in CUES] for text in current],
            dtype=np.float32,
        )
        return sparse.hstack([
            self.vectorizer.transform(current), self.words.transform(current),
            self.vectorizer.transform(recent) * 0.30,
            self.vectorizer.transform([row.draft_context for row in samples]) * 0.20,
            sparse.csr_matrix(cues),
        ], format="csr")

    @property
    def input_dim(self) -> int:
        return 3 * len(self.vectorizer.vocabulary_) + len(self.words.vocabulary_) + len(CUES)


_CLAUSE_SPLIT = re.compile(r"[\n.!?;]+")
_DATE = re.compile(r"\b(?:deadline|han (?:chot|cuoi)|thu (?:hai|ba|tu|nam|sau|bay)|chu nhat|"
                   r"ngay mai|tuan sau|(?:truoc|vao|luc) \d|due date|tomorrow|by friday)\b")
_ACTION = r"(?:gui|nop|tai|up(?:load)?|viet|soan|lam|chay|chuan bi|sua|tao|chot|kiem tra|"
_ACTION += r"cap nhat|ra soat|nghien cuu|hoan thanh|bao cao|ket noi|gap|dat lich|doc|phan tich|"
_ACTION += r"finish|send|review|write|update|check|assign|schedule)"
_ADDRESS = re.compile(r"\b(?:tro l[yi] (?:oi|hay)|ai oi|hey assistant)\b")
_REQUEST = re.compile(rf"\b(?:(?:hay|giup|nho|vui long|yeu cau|de nghi|please)(?: \w+){{0,6}} {_ACTION}|"
                      r"giao cho|phan cong|assign lai|assign|"
                      r"(?:cac em|cac ban|moi ban|moi nguoi|ong|ban)(?: \w+){0,4} (?:gui|nop|hoan thanh))\b")
_COMMIT = re.compile(rf"\b(?:toi|tui|minh|em|anh|nhom|team|we|i)(?: \w+){{0,3}} "
                     rf"(?:se|nhan|phu trach|cam ket|will) (?:\w+ ){{0,2}}{_ACTION}\b")
_DECIDE = re.compile(r"\b(?:chot (?:lai|la|phuong an|de tai)|thong nhat (?:chon|lam|chuyen)|"
                     r"(?:lay|chon) .{1,95} lam (?:de tai|phuong an) chinh|da (?:thong qua|quyet dinh)|"
                     r"we (?:agreed|decided) to)\b")
_CHANGE = re.compile(r"\b(?:(?:doi|doi lai|lui|dieu chinh|doi hen|chuyen) .{0,45}"
                     r"(?:lich|hen|han|deadline|thu (?:hai|ba|tu|nam|sau|bay)|sang)|"
                     r"(?:khong|chi) .{0,26}(?:mot cai|mot phan|mot ban)|reschedule|reassign)\b")
_REPORTED = re.compile(r"\b(?:luc dau|hoi nay|hom qua|da test|chua test|test la|test cai|"
                       r"keu no|chuc nang gi|vi du|neu|hinh nhu|neu nhu|in theory|for example)\b")
_CONTEXT = re.compile(r"\b(?:vua (?:ban|neu)|hoi nay|o tren|da giao|da chot|cu|truoc do|"
                      r"the earlier|previous|as discussed)\b")
_DOCUMENT = re.compile(r"\b(?:tai lieu|bao cao|file|document)\b")
_SYNTHESIS = re.compile(r"\b(?:phan tich|doi chieu|so sanh|tong hop|danh gia|giai thich|"
                        r"analy[sz]e|compare|synthesi[sz]e|evaluate)\b")


def _decision_signals(text: str) -> list[float]:
    text = _fold(text)
    clauses = [" ".join(clause.split()) for clause in _CLAUSE_SPLIT.split(text)]
    speech = " ".join(clauses)
    requests = sum(bool(_REQUEST.search(clause)) for clause in clauses)
    commitments = sum(bool(_COMMIT.search(clause)) for clause in clauses)
    # A time word contributes jointly with an action. The complexity indicators require more
    # than the appearance of a topic such as a document, test or deadline.
    return [
        float(bool(_ADDRESS.search(speech))),
        float(bool(_REQUEST.search(speech))),
        float(bool(_COMMIT.search(speech))),
        float(bool(_DECIDE.search(speech))),
        float(bool(_CHANGE.search(speech))),
        float(bool(_DATE.search(speech) and (_REQUEST.search(speech) or _COMMIT.search(speech)))),
        float(bool(_DOCUMENT.search(speech) and _SYNTHESIS.search(speech))),
        float(bool(_SYNTHESIS.search(speech) and _CONTEXT.search(speech))),
        min(requests, 3) / 3,
        min(commitments, 3) / 3,
        float(bool(_REPORTED.search(speech))),
    ]


class DecisionWindowFeatures(WindowFeatures):
    """Use separate action/context evidence and generic lexical features."""

    def transform(self, samples: Sequence[RouterText]) -> sparse.csr_matrix:
        features = super().transform(samples)
        signals = np.asarray([_decision_signals(row.text) for row in samples], dtype=np.float32)
        # Keep text features; replace the old independent keyword flags with decision signals.
        return sparse.hstack((features[:, :-len(CUES)], signals), format="csr")

    @property
    def input_dim(self) -> int:
        return super().input_dim - len(CUES) + len(_decision_signals(""))


def _fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", text.casefold())
                   if not unicodedata.combining(c)).replace("đ", "d")


_COLLECTIVE = r"(?:chung ta|ca nhom|doi minh|nhom minh|tui minh|cac (?:ban|em)|we|the team)"
_DELIVERABLE = r"(?:ve|viet|soan|gui|nop|hoan thanh|cap nhat|ra soat|draft|write|send|finish|prepare)"
_OBLIGATION = re.compile(
    rf"\b{_COLLECTIVE}(?: \w+){{0,4}} (?:phai|can|se can|se phai|need to|must) "
    rf"(?:\w+ ){{0,3}}{_DELIVERABLE} \w+\b"
)
_PARAMETER_CHANGE = re.compile(
    r"\b(?:rut ngan|giam|tang|ha|nang|thu hep|reduce|increase|shorten) (?:lai )?"
    r"(?:khoang cach|thoi gian|kich thuoc|so luong|pham vi|chi phi|distance|duration|size|scope)\b"
)
_AGREED = re.compile(r"\b(?:vay cung duoc|dong y|chot vay|da thong nhat|kha thi|works for us|agreed)\b")
_DIRECT_REQUEST = re.compile(
    r"\b(?:tro l[yi](?: oi)?|ai oi|hey assistant)\b.{0,65}"
    r"\b(?:hay|doc|dich|cho toi biet|cho minh biet|ask|translate|read|tell me)\b"
)


def _call_evidence(text: str) -> list[float]:
    # ASR line boundaries can cut the subject, obligation and verb into separate fragments.
    normalized = " ".join(re.findall(r"\w+|[.!?]", _fold(text)))
    agreed_change = any(
        _AGREED.search(normalized[max(0, match.start() - 100):match.end() + 145])
        for match in _PARAMETER_CHANGE.finditer(normalized)
    )
    return [float(bool(_OBLIGATION.search(normalized))), float(agreed_change),
            float(bool(_DIRECT_REQUEST.search(normalized)))]


class CallEvidenceWindowFeatures(DecisionWindowFeatures):
    """Represent commitments and negotiated changes across ASR fragments."""

    def transform(self, samples: Sequence[RouterText]) -> sparse.csr_matrix:
        call_evidence = np.asarray([_call_evidence(row.text) for row in samples], dtype=np.float32)
        return sparse.hstack((super().transform(samples), call_evidence), format="csr")

    @property
    def input_dim(self) -> int:
        return super().input_dim + len(_call_evidence(""))
