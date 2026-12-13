import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { photoAnalysisSchema } from '../../photos/domain/photo-analysis';
import { toStrictJsonSchema } from './strict-json-schema';

describe('toStrictJsonSchema', () => {
  it('puts an object type at the root of a schema registered with .meta({ id })', () => {
    const json = toStrictJsonSchema(photoAnalysisSchema);
    expect(json['$ref']).toBeUndefined();
    expect(json['type']).toBe('object');
    expect(json['required']).toContain('title');
    expect(json['additionalProperties']).toBe(false);
  });

  it('leaves a plain object schema unchanged at the root', () => {
    const json = toStrictJsonSchema(z.object({ a: z.string() }));
    expect(json).toMatchObject({ type: 'object', required: ['a'], additionalProperties: false });
    expect(json['$defs']).toBeUndefined();
  });
});
