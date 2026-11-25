import { basename, dirname } from 'node:path';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import { ProblemException } from '../../../platform/http/problem.exception';
import type { Principal } from '../../identity/application';
import { CLIP_TYPES, MAX_CLIP_BYTES, Speak, VoiceAsk } from '../application/voice.use-cases';

const citationSchema = z.object({
  n: z.number().int(),
  sessionId: z.uuid(),
  sessionTitle: z.string(),
  startMs: z.number().int().nullable(),
  snippet: z.string().describe('Highlighted terms are wrapped in U+E000 … U+E001'),
});

/** Same answer shape as `QaResult` (POST /qa/ask), plus the voice fields. */
const voiceAnswerSchema = z.object({
  question: z.string(),
  mode: z.enum(['ANSWER', 'NOT_COVERED', 'EXCERPTS_ONLY']),
  answer: z.string().nullable(),
  short: z.string().nullable(),
  citations: z.array(citationSchema),
  excerpts: z.array(citationSchema),
  degradedReason: z.string().nullable(),
});

const audioUrl = (id: string | null) => (id ? `/api/v1/voice/audio/${id}` : null);

export class VoiceAnswerDto extends createZodDto(
  voiceAnswerSchema
    .extend({
      transcript: z.string().describe('What the speech engine heard'),
      spokenText: z.string().nullable().describe('Text of the audio (short answer, or the best excerpt)'),
      audioUrl: z.string().nullable().describe('WAV of spokenText (Piper, CPU); null → use the device TTS'),
    })
    .meta({ id: 'VoiceAnswer' }),
) {}

export class SpeakDto extends createZodDto(z.object({ text: z.string().min(1).max(600) }).meta({ id: 'SpeakRequest' })) {}
export class SpeechDto extends createZodDto(z.object({ audioUrl: z.string().nullable().describe('null → use the device TTS') }).meta({ id: 'Speech' })) {}
export class VoiceAskQueryDto extends createZodDto(z.object({ topicId: z.uuid().optional() })) {}

/** Reads a raw request body up to `limit` bytes (413 above it). */
async function readBody(req: Request, limit: number): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new ProblemException(413, 'AUDIO_TOO_LARGE', 'Voice clips are limited to 2 MB (about 15 s)');
    parts.push(chunk);
  }
  return new Uint8Array(Buffer.concat(parts));
}

@ApiTags('voice')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('voice')
export class VoiceController {
  constructor(
    private readonly ask: VoiceAsk,
    private readonly speak: Speak,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('ask')
  @HttpCode(200)
  @ApiConsumes(...CLIP_TYPES)
  @ApiBody({ description: 'Push-to-talk clip (raw body, ≤ 2 MB, Opus/WebM/WAV…)', schema: { type: 'string', format: 'binary' } })
  @ZodResponse({ status: 200, type: VoiceAnswerDto, description: 'Transcript + grounded answer + spoken audio. 503 LIVE_ENGINE_UNAVAILABLE → recognize on the device and use /qa/ask' })
  async post(@CurrentPrincipal() actor: Principal, @Req() req: Request, @Query() q: VoiceAskQueryDto): Promise<VoiceAnswerDto> {
    const contentType = (req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!(CLIP_TYPES as readonly string[]).includes(contentType)) throw new ProblemException(415, 'AUDIO_TYPE', `Send audio as one of: ${CLIP_TYPES.join(', ')}`);
    if (Number(req.header('content-length')) > MAX_CLIP_BYTES) throw new ProblemException(413, 'AUDIO_TOO_LARGE', 'Voice clips are limited to 2 MB (about 15 s)');
    const audio = await readBody(req, MAX_CLIP_BYTES);
    if (audio.length === 0) throw new ProblemException(400, 'AUDIO_EMPTY', 'The clip is empty');
    const r = await this.ask.execute(actor, { audio, contentType }, { language: this.config.env.VOICE_LANGUAGE, topicId: q.topicId });
    const { audioId, ...rest } = r;
    return { ...rest, citations: [...r.citations], excerpts: [...r.excerpts], audioUrl: audioUrl(audioId) };
  }

  @Post('speak')
  @HttpCode(200)
  @ZodResponse({ status: 200, type: SpeechDto, description: 'Spoken version of a text (cached); null when server TTS is unavailable' })
  async postSpeak(@CurrentPrincipal() actor: Principal, @Body() body: SpeakDto): Promise<SpeechDto> {
    return { audioUrl: audioUrl(await this.speak.forUser(actor, body.text)) };
  }

  @Get('audio/:id')
  async audio(@CurrentPrincipal() actor: Principal, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const file = await this.speak.file(actor, id);
    if (!file) throw new ProblemException(404, 'AUDIO_NOT_FOUND', 'Audio not found');
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    // root + file name: Express refuses absolute paths with dot-directories (e.g. `.dev/`).
    res.type('audio/wav').sendFile(basename(file), { root: dirname(file) });
  }
}
