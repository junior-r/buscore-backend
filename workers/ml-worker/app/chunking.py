"""Segment-aligned, tokenizer-aware chunking (proposal §5.5, indexing step 1).

Transcript segments are merged into chunks of about `target_tokens`, never splitting a segment, with
about `overlap_ratio` of the target repeated from the end of the previous chunk. Pure function: the
token counter is injected (bge-m3 tokenizer in production, a word counter in tests).
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class Segment:
    idx: int
    start_ms: int
    end_ms: int
    text: str
    speaker: str | None = None


@dataclass(frozen=True)
class Chunk:
    segment_from: int
    segment_to: int
    start_ms: int
    end_ms: int
    speaker: str | None
    text: str
    token_count: int
    # A single segment longer than max_tokens: kept whole (never split), flagged for the caller.
    oversize: bool


def _dominant_speaker(segments: Sequence[Segment]) -> str | None:
    speakers = Counter(s.speaker for s in segments if s.speaker)
    if not speakers:
        return None
    speaker, count = speakers.most_common(1)[0]
    # Only label the chunk when one speaker clearly dominates it.
    return speaker if count * 2 > len(segments) else None


def chunk_segments(
    segments: Sequence[Segment],
    count_tokens: Callable[[str], int],
    target_tokens: int = 400,
    max_tokens: int = 500,
    overlap_ratio: float = 0.15,
) -> list[Chunk]:
    if not 0 < target_tokens <= max_tokens:
        raise ValueError("need 0 < target_tokens <= max_tokens")
    if not 0 <= overlap_ratio < 0.5:
        raise ValueError("overlap_ratio must be in [0, 0.5)")
    ordered = sorted((s for s in segments if s.text.strip()), key=lambda s: s.idx)
    if not ordered:
        return []
    tokens = [count_tokens(s.text) for s in ordered]
    overlap_budget = int(target_tokens * overlap_ratio)

    chunks: list[Chunk] = []
    start = 0
    while start < len(ordered):
        end = start
        total = tokens[start]
        # Grow while the next segment still fits under max and we are below the target.
        while end + 1 < len(ordered) and total < target_tokens and total + tokens[end + 1] <= max_tokens:
            end += 1
            total += tokens[end]
        part = ordered[start : end + 1]
        chunks.append(
            Chunk(
                segment_from=part[0].idx,
                segment_to=part[-1].idx,
                start_ms=part[0].start_ms,
                end_ms=part[-1].end_ms,
                speaker=_dominant_speaker(part),
                text=" ".join(s.text.strip() for s in part),
                token_count=total,
                oversize=total > max_tokens,
            )
        )
        if end + 1 >= len(ordered):
            break
        # Next chunk starts with trailing segments of this one (overlap), but always moves forward.
        next_start = end + 1
        carried = 0
        while next_start - 1 > start and carried + tokens[next_start - 1] <= overlap_budget:
            next_start -= 1
            carried += tokens[next_start]
        start = next_start
    return chunks
