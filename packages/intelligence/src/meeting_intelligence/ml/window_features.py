"""Preserve the current transcript and expose decision cues separately from old context."""

import re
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
