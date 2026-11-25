import { describe, expect, it } from 'vitest';
import { expandQuery, normalizeQuery, reciprocalRankFusion } from './search';

describe('normalizeQuery', () => {
  it('collapses whitespace, strips highlight markers and caps the length', () => {
    expect(normalizeQuery('  fase   \n VCORE ')).toBe('fase VCORE');
    expect(normalizeQuery('abc')).toBe('abc');
    expect(normalizeQuery('x'.repeat(500))).toHaveLength(200);
  });
});

describe('reciprocalRankFusion', () => {
  it('sums 1/(k + rank) across lists and records which branches matched', () => {
    const fused = reciprocalRankFusion([
      { kind: 'semantic', keys: ['a', 'b', 'c'] },
      { kind: 'keyword', keys: ['b', 'd'] },
      { kind: 'term', keys: ['b'] },
    ]);
    expect(fused[0]).toEqual({ key: 'b', score: 1 / 62 + 1 / 61 + 1 / 61, matchedBy: ['semantic', 'keyword', 'term'] });
    expect(fused.map((f) => f.key)).toEqual(['b', 'a', 'd', 'c']);
  });

  it('a top exact-term hit beats a mid-list semantic hit', () => {
    const fused = reciprocalRankFusion([
      { kind: 'semantic', keys: ['x', 'y', 'z', 'irf'] },
      { kind: 'term', keys: ['irf'] },
    ]);
    expect(fused[0]!.key).toBe('irf');
  });

  it('handles empty lists', () => {
    expect(reciprocalRankFusion([{ kind: 'semantic', keys: [] }])).toEqual([]);
  });
});

describe('expandQuery', () => {
  const glossary: Record<string, string[]> = { bobina: ['inductor', 'choke'], fase: ['phase'] };
  const synonyms = (w: string) => glossary[w.toLowerCase()] ?? [];

  it('ORs glossary synonyms into web-search syntax', () => {
    expect(expandQuery('bobina caliente fase', synonyms)).toBe('bobina OR inductor OR choke caliente fase OR phase');
  });

  it('leaves phrases, operators and exclusions alone', () => {
    expect(expandQuery('"bobina quemada"', synonyms)).toBe('"bobina quemada"');
    expect(expandQuery('vrm -bobina', synonyms)).toBe('vrm -bobina');
  });
});
