"""Two-logit PyTorch router; unknown effort labels never become negative labels."""

import torch
from torch import nn
from torch.nn import functional as F


class TwoHeadRouter(nn.Module):
    def __init__(self, input_dim: int, hidden_dim: int, dropout: float = 0.1) -> None:
        super().__init__()
        self.shared = nn.Sequential(nn.Linear(input_dim, hidden_dim), nn.ReLU(), nn.Dropout(dropout))
        self.call_head = nn.Linear(hidden_dim, 1)
        self.deep_head = nn.Linear(hidden_dim, 1)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        hidden = self.shared(features)
        return torch.cat([self.call_head(hidden), self.deep_head(hidden)], dim=1)


def masked_router_loss(
    logits: torch.Tensor, targets: torch.Tensor, effort_mask: torch.Tensor,
    effort_weight: float = 1.0,
) -> torch.Tensor:
    call = F.binary_cross_entropy_with_logits(logits[:, 0], targets[:, 0])
    deep = F.binary_cross_entropy_with_logits(logits[:, 1], targets[:, 1], reduction="none")
    mask = effort_mask.to(logits.dtype)
    return call + effort_weight * (deep * mask).sum() / mask.sum().clamp_min(1)
