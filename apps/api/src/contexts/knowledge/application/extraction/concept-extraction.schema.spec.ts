import { describe, expect, it } from 'vitest';
import { toStrictJsonSchema } from '../../../ai-gateway/application/strict-json-schema';
import { conceptExtractionSchema } from './concept-extraction.schema';

describe('concept-extraction.v1 schema', () => {
  it('becomes an inline strict JSON Schema (all properties required, no extras, nullables kept)', () => {
    const s = toStrictJsonSchema(conceptExtractionSchema) as Record<string, any>;
    expect(s['type']).toBe('object');
    expect(s['$ref']).toBeUndefined();
    expect(s['required']).toEqual(['concepts', 'relations', 'measurements']);
    const concept = s['properties'].concepts.items;
    expect(concept.required).toEqual(['localId', 'name', 'canonicalName', 'kind', 'aliases', 'definition', 'partNumbers', 'evidence', 'confidence']);
    expect(concept.additionalProperties).toBe(false);
    expect(JSON.stringify(s)).not.toMatch(/maxLength|minItems|"minimum"/);
    expect(s['properties'].measurements.items.properties.condition.anyOf).toEqual(expect.arrayContaining([{ type: 'null' }]));
  });

  it('rejects unknown kinds and accepts a minimal answer', () => {
    expect(conceptExtractionSchema.safeParse({ concepts: [], relations: [], measurements: [] }).success).toBe(true);
    const bad = { concepts: [{ localId: 'c1', name: 'x', canonicalName: 'x', kind: 'MAGIC', aliases: [], definition: 'd', partNumbers: [], evidence: [{ segmentFrom: 1, segmentTo: 1, quote: 'q' }], confidence: 1 }], relations: [], measurements: [] };
    expect(conceptExtractionSchema.safeParse(bad).success).toBe(false);
  });
});
