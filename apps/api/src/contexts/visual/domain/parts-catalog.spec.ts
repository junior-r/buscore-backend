import { describe, expect, it } from 'vitest';
import { COMPONENT_PACKAGES } from './component-symbols';
import { packageFor, PARTS_CATALOG, partsCatalogSchema } from './parts-catalog';

describe('parts catalog (parts.v1)', () => {
  it('is valid and has a recipe for every package', () => {
    const catalog = partsCatalogSchema.parse(PARTS_CATALOG);
    expect(Object.keys(catalog.packages).sort()).toEqual([...COMPONENT_PACKAGES].sort());
  });

  it('gives every part a unique id and text in both languages', () => {
    for (const [name, pkg] of Object.entries(PARTS_CATALOG.packages)) {
      const ids = pkg.parts.map((p) => p.id);
      expect(new Set(ids).size, name).toBe(ids.length);
      for (const p of pkg.parts) expect(p.name.es && p.name.en && p.about.es && p.about.en, `${name}.${p.id}`).toBeTruthy();
      // At least one part is visible from outside (inner parts show only when exploded or see-through).
      expect(pkg.parts.some((p) => !p.inner), name).toBe(true);
    }
  });

  it('picks the named package, else the symbol default, else the node type default', () => {
    expect(packageFor({ package: 'TO_220', symbol: 'MOSFET_N', type: 'COMPONENT' })).toBe('TO_220');
    expect(packageFor({ package: null, symbol: 'MOSFET_N', type: 'COMPONENT' })).toBe('TO_252');
    expect(packageFor({ package: null, symbol: null, type: 'RAIL' })).toBe('TEST_POINT');
    expect(packageFor({ type: 'STAGE' })).toBe('MODULE');
  });
});
