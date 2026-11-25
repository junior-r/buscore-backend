import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { groundEvidence } from './grounding';

interface Golden {
  lecture: { segments: string[] };
  grounding: { id: string; segmentFrom: number; segmentTo: number; quote: string; grounded: boolean }[];
}

/** Hand-labelled golden set (backend/eval/golden): the grounding check must agree with every label. */
const golden = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../eval/golden/knowledge.v1.json'), 'utf8')) as Golden;
const segments = new Map(golden.lecture.segments.map((text, idx) => [idx, text]));

describe('grounding golden set (eval/golden/knowledge.v1.json)', () => {
  it.each(golden.grounding)('$id → grounded=$grounded', (c) => {
    const r = groundEvidence({ segmentFrom: c.segmentFrom, segmentTo: c.segmentTo, quote: c.quote }, segments);
    expect(r.grounded, `score ${r.score.toFixed(2)} for "${c.quote}"`).toBe(c.grounded);
  });
});
