"""Segment lifecycle states for anti-flicker reconciliation."""

from enum import Enum


class SegmentState(str, Enum):
    TENTATIVE = "TENTATIVE"
    INTERIM = "INTERIM"
    FINALIZED = "FINALIZED"
