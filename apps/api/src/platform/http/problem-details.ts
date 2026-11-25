import { z } from 'zod';

/** RFC 9457 problem details. Every error response of the API uses this shape. */
export const problemDetailsSchema = z
  .object({
    type: z.string().describe('URI reference: https://buscore.juniorz.dev/problems/<code>'),
    title: z.string(),
    status: z.number().int(),
    code: z.string().describe('Stable machine-readable error code, e.g. VALIDATION_FAILED'),
    detail: z.string().optional(),
    instance: z.string().optional(),
    errors: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .describe('Field errors for VALIDATION_FAILED'),
  })
  .meta({ id: 'ProblemDetails' });

export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
export const problemType = (code: string) => `https://buscore.juniorz.dev/problems/${code.toLowerCase().replaceAll('_', '-')}`;
