import { describe, expect, it } from 'vitest';
import { effectiveExternalAi, isValidMove, labelToId, pathLabel, slugify, type Category } from './category';

const cat = (id: string, ancestorIds: string[]): Category => ({
  id,
  parentId: ancestorIds.at(-2) ?? null,
  ancestorIds,
  name: id,
  slug: id,
  description: null,
  sortOrder: 0,
  externalAiAllowed: null,
});

describe('catalog domain', () => {
  it('slugifies Spanish names', () => {
    expect(slugify('  Etapas de Potencia / VRM  ')).toBe('etapas-de-potencia-vrm');
    expect(slugify('Señales y Diagnóstico')).toBe('senales-y-diagnostico');
    expect(slugify('***')).toBe('');
  });

  it('round-trips ltree labels', () => {
    const id = '0193c0de-0000-7000-8000-00000000c001';
    expect(pathLabel(id)).toBe('0193c0de000070008000' + '00000000c001');
    expect(labelToId(pathLabel(id))).toBe(id);
  });

  it('refuses moves into the own subtree', () => {
    const root = cat('a', ['a']);
    const child = cat('b', ['a', 'b']);
    expect(isValidMove(root, child)).toBe(false);
    expect(isValidMove(root, root)).toBe(false);
    expect(isValidMove(child, null)).toBe(true);
    expect(isValidMove(child, cat('c', ['c']))).toBe(true);
  });

  it('inherits the external-AI switch from the nearest explicit ancestor', () => {
    expect(effectiveExternalAi([{ externalAiAllowed: null }])).toBe(true);
    expect(effectiveExternalAi([{ externalAiAllowed: false }, { externalAiAllowed: null }])).toBe(false);
    expect(effectiveExternalAi([{ externalAiAllowed: false }, { externalAiAllowed: true }])).toBe(true);
  });
});
