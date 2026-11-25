import { describe, expect, it } from 'vitest';
import { decide, stripCitations, validCitations } from './answer';

const base = { notCovered: false, answer: 'La fase tiene dos MOSFET [1] y una bobina [3].', short: 'x', citations: [1] };

describe('grounded answers', () => {
  it('keeps citations that point at real excerpts (listed or in the text)', () => {
    expect(validCitations(base, 3)).toEqual([1, 3]);
    expect(validCitations({ ...base, citations: [9] }, 2)).toEqual([1]);
  });

  it('an answer without a valid citation is never shown', () => {
    expect(decide({ ...base, answer: 'Sin citas.', citations: [7] }, 2)).toEqual({ mode: 'EXCERPTS_ONLY', citations: [] });
    expect(decide({ ...base, notCovered: true }, 3)).toEqual({ mode: 'NOT_COVERED', citations: [] });
    expect(decide(base, 3).mode).toBe('ANSWER');
  });

  it('strips citation marks for speech', () => {
    expect(stripCitations('La fase tiene dos MOSFET [1] y una bobina [3].')).toBe('La fase tiene dos MOSFET y una bobina.');
  });
});
