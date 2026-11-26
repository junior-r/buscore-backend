import { z } from 'zod';

/** What the AI returns for a photo (prompt `photo-analysis@v1`). Nullable instead of optional (strict JSON Schema). */
export const photoAnalysisSchema = z
  .object({
    title: z.string().min(1).max(120),
    summary: z.string().min(1).max(1200),
    components: z
      .array(
        z.object({
          kind: z.string().min(1).max(40),
          designator: z.string().max(20).nullable(),
          marking: z.string().max(60).nullable(),
          notes: z.string().max(300).nullable(),
        }),
      )
      .max(20),
    observations: z.array(z.string().min(1).max(300)).max(15),
    possibleIssues: z.array(z.object({ issue: z.string().min(1).max(200), reason: z.string().min(1).max(300) })).max(8),
    suggestedTags: z.array(z.string().min(1).max(30)).max(6),
    confidence: z.number().min(0).max(1),
  })
  .meta({ id: 'PhotoAnalysis' });
export type PhotoAnalysis = z.infer<typeof photoAnalysisSchema>;

export const PHOTO_PROMPT = { id: 'photo-analysis', version: 'v1' } as const;

/** quick: OpenRouter :free only. detailed: the owner's subscription (claude-cli) first. */
export const ANALYSIS_DEPTHS = ['quick', 'detailed'] as const;
export type AnalysisDepth = (typeof ANALYSIS_DEPTHS)[number];
