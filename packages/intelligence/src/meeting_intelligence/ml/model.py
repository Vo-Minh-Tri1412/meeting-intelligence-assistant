"""Two-logit PyTorch router; unknown effort labels never become negative labels."""

import torch
from torch import nn
from torch.nn import functional as F

from meeting_intelligence.ml.config import TrainConfig


class TwoHeadRouter(nn.Module):
    def __init__(self, input_dim: int, hidden_dim: int, dropout: float = 0.1) -> None:
        super().__init__()
        self.shared = nn.Sequential(nn.Linear(input_dim, hidden_dim), nn.ReLU(), nn.Dropout(dropout))
        self.call_head = nn.Linear(hidden_dim, 1)
        self.deep_head = nn.Linear(hidden_dim, 1)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        hidden = self.shared(features)
        return torch.cat([self.call_head(hidden), self.deep_head(hidden)], dim=1)


class JointLinearRouter(nn.Module):
    """Three outcome scores exposed as call and conditional effort logits."""

    def __init__(self, input_dim: int) -> None:
        super().__init__()
        self.outcomes = nn.Linear(input_dim, 3)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        scores = self.outcomes(features)
        call = torch.logsumexp(scores[:, 1:], dim=1) - scores[:, 0]
        effort = scores[:, 2] - scores[:, 1]
        return torch.stack((call, effort), dim=1)


class DecisionLinearRouter(nn.Module):
    """Optimize call eligibility separately from conditional effort."""

    def __init__(self, input_dim: int) -> None:
        super().__init__()
        self.call_head = nn.Linear(input_dim, 1)
        self.effort_head = nn.Linear(input_dim, 1)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        return torch.cat((self.call_head(features), self.effort_head(features)), dim=1)


def make_router(config: TrainConfig, input_dim: int) -> nn.Module:
    if config.architecture == "window-linear":
        return JointLinearRouter(input_dim)
    if config.architecture in ("decision-linear", "decision-linear-evidence"):
        return DecisionLinearRouter(input_dim)
    return TwoHeadRouter(input_dim, config.hidden_dim, config.dropout)


def masked_router_loss(
    logits: torch.Tensor, targets: torch.Tensor, effort_mask: torch.Tensor,
    effort_weight: float = 1.0,
) -> torch.Tensor:
    call = F.binary_cross_entropy_with_logits(logits[:, 0], targets[:, 0])
    deep = F.binary_cross_entropy_with_logits(logits[:, 1], targets[:, 1], reduction="none")
    mask = effort_mask.to(logits.dtype)
    return call + effort_weight * (deep * mask).sum() / mask.sum().clamp_min(1)
