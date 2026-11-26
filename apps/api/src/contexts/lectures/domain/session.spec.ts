import { describe, expect, it } from 'vitest';
import { isSameAssetSet, mergeTimeline } from './session';

describe('class timeline', () => {
  it('accepts only a permutation of the current audio', () => {
    expect(isSameAssetSet(['a', 'b', 'c'], ['c', 'a', 'b'])).toBe(true);
    expect(isSameAssetSet(['a', 'b'], ['a', 'a'])).toBe(false);
    expect(isSameAssetSet(['a', 'b'], ['a'])).toBe(false);
    expect(isSameAssetSet(['a', 'b'], ['a', 'x'])).toBe(false);
  });

  it('shifts each part by its offset and numbers segments globally', () => {
    const merged = mergeTimeline([
      { offsetMs: 0, segments: [{ startMs: 0, endMs: 1000, text: 'uno' }] },
      { offsetMs: 60_000, segments: [{ startMs: 500, endMs: 2000, text: 'dos' }] },
    ]);
    expect(merged.map((s) => [s.idx, s.startMs, s.endMs, s.text])).toEqual([
      [0, 0, 1000, 'uno'],
      [1, 60_500, 62_000, 'dos'],
    ]);
  });
});
