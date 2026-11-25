/** Concept vocabulary (PROJECT_PROPOSAL §5.3). Same values as the database enums. */
export const CONCEPT_KINDS = ['COMPONENT', 'RAIL', 'SIGNAL', 'CIRCUIT_STAGE', 'TOPOLOGY', 'PROCEDURE', 'MEASUREMENT_POINT', 'FAILURE_MODE', 'TOOL', 'PRINCIPLE'] as const;
export type ConceptKind = (typeof CONCEPT_KINDS)[number];

export const RELATION_TYPES = ['PART_OF', 'POWERS', 'ENABLES', 'DRIVES', 'CONTROLS', 'FEEDS_BACK', 'PRECEDES', 'MEASURED_AT', 'FAILS_AS', 'DIAGNOSED_BY', 'SIMILAR_TO', 'IS_A'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const CONCEPT_STATUSES = ['VERIFIED', 'UNVERIFIED', 'REJECTED', 'MERGED'] as const;
export type ConceptStatus = (typeof CONCEPT_STATUSES)[number];

export const QUANTITY_KINDS = ['voltage', 'current', 'resistance', 'capacitance', 'inductance', 'frequency', 'power', 'temperature', 'time', 'other'] as const;

export interface MergeThresholds {
  /** ≥ this cosine similarity (same kind) = same concept. */
  readonly merge: number;
  /** [review, merge) = new concept flagged as a possible duplicate for the owner. */
  readonly review: number;
}

export interface ExistingMatch {
  readonly id: string;
  readonly status: ConceptStatus;
}

export type MergeDecision =
  | { readonly action: 'ATTACH'; readonly conceptId: string }
  | { readonly action: 'NEW'; readonly suggestedMergeId: string | null }
  /** The owner rejected this concept before: do not bring it back. */
  | { readonly action: 'SKIP' };

/**
 * Concept merging (PROJECT_PROPOSAL §7.2): exact name, then alias, then embedding similarity
 * within the same kind. Merged concepts resolve to their target. Ambiguous similarity goes to the
 * owner review queue instead of being merged silently.
 */
export function decideMerge(input: {
  readonly byName: ExistingMatch | null;
  readonly byAlias: ExistingMatch | null;
  readonly nearest: { readonly id: string; readonly similarity: number } | null;
  readonly thresholds: MergeThresholds;
}): MergeDecision {
  for (const match of [input.byName, input.byAlias]) {
    if (!match) continue;
    if (match.status === 'REJECTED') return { action: 'SKIP' };
    return { action: 'ATTACH', conceptId: match.id };
  }
  if (input.nearest && input.nearest.similarity >= input.thresholds.merge) return { action: 'ATTACH', conceptId: input.nearest.id };
  if (input.nearest && input.nearest.similarity >= input.thresholds.review) return { action: 'NEW', suggestedMergeId: input.nearest.id };
  return { action: 'NEW', suggestedMergeId: null };
}

/**
 * Status of a concept after new evidence. Owner decisions (reviewed) are final; otherwise
 * grounded evidence verifies it, and a possible duplicate waits for review.
 */
export function nextStatus(input: { readonly current: ConceptStatus | null; readonly reviewed: boolean; readonly grounded: boolean; readonly suggestedMerge: boolean }): ConceptStatus {
  if (input.current && input.reviewed) return input.current;
  if (input.current === 'VERIFIED') return 'VERIFIED';
  if (input.suggestedMerge) return 'UNVERIFIED';
  return input.grounded ? 'VERIFIED' : 'UNVERIFIED';
}

export interface Window {
  readonly index: number;
  readonly segmentFrom: number;
  readonly segmentTo: number;
}

/**
 * Splits a transcript into extraction windows of at most `maxChars` (never splitting a segment).
 * ~12k characters ≈ 3k tokens: fits every free model and keeps a 2 h lecture at ~6–8 requests
 * (PROJECT_PROPOSAL §5.12 capacity plan). Deterministic, so resumed runs see the same windows.
 */
export function buildWindows(segments: readonly { readonly idx: number; readonly text: string }[], maxChars = 12_000): Window[] {
  const windows: Window[] = [];
  let start: number | null = null;
  let last = 0;
  let size = 0;
  for (const s of segments) {
    const len = s.text.length + 16;
    if (start !== null && size + len > maxChars) {
      windows.push({ index: windows.length, segmentFrom: start, segmentTo: last });
      start = null;
      size = 0;
    }
    if (start === null) start = s.idx;
    last = s.idx;
    size += len;
  }
  if (start !== null) windows.push({ index: windows.length, segmentFrom: start, segmentTo: last });
  return windows;
}
