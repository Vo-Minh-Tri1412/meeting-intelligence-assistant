"""Validated, non-secret settings for the router baseline."""

import tomllib
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ROOT = Path(__file__).resolve().parents[5]


class TrainConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    data_dir: str
    output_dir: str
    label_policy: Literal["router-v1"] = "router-v1"
    input_policy: Literal["anchor-v1", "live-window-v1"] = "anchor-v1"
    architecture: Literal["mlp", "window-linear"] = "mlp"
    recent_context_chars: int = Field(default=800, ge=0, le=50000)
    seed: int = 42
    device: Literal["auto", "cpu", "cuda"] = "auto"
    epochs: int = Field(default=20, ge=1)
    batch_size: int = Field(default=32, ge=1)
    learning_rate: float = Field(default=0.001, gt=0)
    weight_decay: float = Field(default=0.0001, ge=0)
    l2_weight: float = Field(default=0.0, ge=0)
    patience: int = Field(default=4, ge=1)
    effort_loss_weight: float = Field(default=1.0, gt=0)
    hidden_dim: int = Field(default=128, ge=1)
    dropout: float = Field(default=0.1, ge=0, lt=1)
    max_features: int = Field(default=6000, ge=1)
    ngram_min: int = Field(default=2, ge=1)
    ngram_max: int = Field(default=5, ge=1)
    min_df: int = Field(default=2, ge=1)
    call_threshold: float = Field(default=0.5, gt=0, lt=1)
    deep_threshold: float = Field(default=0.5, gt=0, lt=1)
    fast_model: str
    deep_model: str
    prompt_version: str

    @model_validator(mode="after")
    def valid_ranges(self) -> "TrainConfig":
        if self.ngram_max < self.ngram_min or self.fast_model == self.deep_model:
            raise ValueError("Invalid n-gram range or identical fast/deep models")
        for field, root in (("data_dir", "data/processed/intelligence"),
                            ("output_dir", "artifacts/intelligence")):
            target = (ROOT / getattr(self, field)).resolve()
            if not target.is_relative_to((ROOT / root).resolve()) or target == (ROOT / root).resolve():
                raise ValueError(f"{field} must be a child of {root}")
        return self


def load_config(path: Path) -> TrainConfig:
    return TrainConfig.model_validate(tomllib.loads(path.read_text(encoding="utf-8")))
