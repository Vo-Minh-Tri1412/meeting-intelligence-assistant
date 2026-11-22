"""Shared character TF-IDF encoder fitted exclusively on training text/context."""

from collections.abc import Sequence
from typing import Protocol

import numpy as np
from scipy import sparse
from sklearn.feature_extraction.text import TfidfVectorizer

from meeting_intelligence.ml.config import TrainConfig
from meeting_intelligence.ml.data import RouterSample


class RouterText(Protocol):
    @property
    def text(self) -> str: ...

    @property
    def context(self) -> str: ...

    @property
    def draft_context(self) -> str: ...


class RouterFeatures:
    def __init__(self, config: TrainConfig) -> None:
        self.vectorizer = TfidfVectorizer(
            analyzer="char", ngram_range=(config.ngram_min, config.ngram_max),
            max_features=config.max_features, min_df=config.min_df,
            lowercase=True, norm="l2", dtype=np.float32,
        )

    def fit(self, train: list[RouterSample]) -> "RouterFeatures":
        if not train or any(row.split != "train" for row in train):
            raise ValueError("Feature fitting accepts training records only")
        documents = [text for row in train for text in (row.text, self.context(row)) if text]
        self.vectorizer.fit(documents)
        return self

    @staticmethod
    def context(row: RouterText) -> str:
        return "\n".join(part for part in (row.context, row.draft_context) if part)

    def transform(self, samples: Sequence[RouterText]) -> sparse.csr_matrix:
        current = self.vectorizer.transform([row.text for row in samples])
        context = self.vectorizer.transform([self.context(row) for row in samples])
        flags = np.asarray([[bool(row.context), bool(row.draft_context)] for row in samples],
                           dtype=np.float32)
        return sparse.hstack([current, context, sparse.csr_matrix(flags)], format="csr")

    @property
    def input_dim(self) -> int:
        return 2 * len(self.vectorizer.vocabulary_) + 2
