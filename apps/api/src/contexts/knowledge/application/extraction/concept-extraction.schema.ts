import { z } from 'zod';
import { CONCEPT_KINDS, QUANTITY_KINDS, RELATION_TYPES } from '../../domain/concept';

/** Prompt `prompts/concept-extraction/v1.md`; bump both together. */
export const EXTRACTION_PROMPT = { id: 'concept-extraction', version: 'v1' } as const;

const evidence = z.object({
  segmentFrom: z.number().int().min(0),
  segmentTo: z.number().int().min(0),
  quote: z.string().min(1).max(400),
});

/**
 * LLM output `concept-extraction.v1` (PROJECT_PROPOSAL §5.3). Untrusted input: validated with
 * Zod after every call, and every quote is checked against the transcript (grounding).
 * Optional fields are nullable (strict JSON Schema requires every property).
 */
export const conceptExtractionSchema = z
  .object({
    concepts: z
      .array(
        z.object({
          localId: z.string().min(1).max(20),
          name: z.string().min(1).max(160).describe('As said in class'),
          canonicalName: z.string().min(1).max(160).describe('Standard technical name (English or Spanish as commonly used)'),
          kind: z.enum(CONCEPT_KINDS),
          aliases: z.array(z.string().min(1).max(160)).max(10),
          definition: z.string().min(1).max(600),
          partNumbers: z.array(z.string().min(2).max(40)).max(10),
          evidence: z.array(evidence).min(1).max(3),
          confidence: z.number().min(0).max(1),
        }),
      )
      .max(40),
    relations: z
      .array(
        z.object({
          from: z.string().min(1).max(20),
          to: z.string().min(1).max(20),
          type: z.enum(RELATION_TYPES),
          evidence: z.array(evidence).min(1).max(2),
          confidence: z.number().min(0).max(1),
        }),
      )
      .max(60),
    measurements: z
      .array(
        z.object({
          subject: z.string().min(1).max(160),
          quantity: z.enum(QUANTITY_KINDS),
          value: z.number(),
          unit: z.string().min(1).max(16),
          condition: z.string().max(200).nullable(),
          segment: z.number().int().min(0),
        }),
      )
      .max(40),
  })
  .meta({ title: 'concept-extraction.v1' });

export type ConceptExtraction = z.infer<typeof conceptExtractionSchema>;
