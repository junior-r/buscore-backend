import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { ANALYSIS_DEPTHS, photoAnalysisSchema } from '../domain/photo-analysis';

export const analyzePhotoFieldsSchema = z.object({
  depth: z.enum(ANALYSIS_DEPTHS).default('quick').describe('quick: OpenRouter :free; detailed: owner → Claude (subscription) first'),
  note: z.string().max(500).optional().describe('What the student wants to know (data, not instructions)'),
  topicId: z.uuid().optional().describe('Link to a topic: checks access and the category privacy switch'),
});
export class AnalyzePhotoFieldsDto extends createZodDto(analyzePhotoFieldsSchema) {}

export const photoAnalysisResultSchema = z
  .object({
    analysis: photoAnalysisSchema,
    provider: z.string(),
    modelId: z.string().nullable(),
    analyzedAt: z.iso.datetime(),
  })
  .meta({ id: 'PhotoAnalysisResult' });
export class PhotoAnalysisResultDto extends createZodDto(photoAnalysisResultSchema) {}
