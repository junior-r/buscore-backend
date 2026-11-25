import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import { AskQuestion, type QaResult } from '../application/ask-question.use-case';

const citationSchema = z.object({
  n: z.number().int(),
  sessionId: z.uuid(),
  sessionTitle: z.string(),
  startMs: z.number().int().nullable().describe('Play the lecture from here'),
  snippet: z.string().describe('Highlighted terms are wrapped in U+E000 … U+E001'),
});

export const qaResultSchema = z.object({
  question: z.string(),
  mode: z.enum(['ANSWER', 'NOT_COVERED', 'EXCERPTS_ONLY']).describe('EXCERPTS_ONLY: no AI quota/provider, or the answer was not backed by citations'),
  answer: z.string().nullable().describe('Cites excerpts as [n]'),
  short: z.string().nullable().describe('≤ 60 words, for text-to-speech'),
  citations: z.array(citationSchema),
  excerpts: z.array(citationSchema),
  degradedReason: z.string().nullable(),
});

export class QaResultDto extends createZodDto(qaResultSchema.meta({ id: 'QaResult' })) {}
export class AskDto extends createZodDto(
  z.object({ question: z.string().min(3).max(500), topicId: z.uuid().optional() }).meta({ id: 'AskQuestion' }),
) {}

export const toQaDto = (r: QaResult): QaResultDto => ({ ...r, citations: [...r.citations], excerpts: [...r.excerpts] });

@ApiTags('qa')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('qa')
export class QaController {
  constructor(private readonly ask: AskQuestion) {}

  @Post('ask')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: QaResultDto, description: 'Grounded answer from your classes, with citations to lecture moments' })
  async post(@CurrentPrincipal() actor: Principal, @Body() body: AskDto): Promise<QaResultDto> {
    return toQaDto(await this.ask.execute(actor, { question: body.question, topicId: body.topicId }));
  }
}
