import { Body, Controller, HttpCode, HttpStatus, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal, RequirePolicy } from '../../../platform/auth-guards/decorators';
import { ProblemException } from '../../../platform/http/problem.exception';
import type { Principal } from '../../identity/application';
import { AnalyzePhoto } from '../application/analyze-photo.use-case';
import { MAX_PHOTO_BYTES } from '../domain/photo-image';
import { AnalyzePhotoFieldsDto, PhotoAnalysisResultDto } from './photos.schemas';

/** The part of multer's file object this endpoint reads (memory storage). */
interface UploadedPhoto {
  readonly buffer: Buffer;
  readonly size: number;
}

@ApiTags('photos')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('photos')
export class PhotosController {
  constructor(private readonly analyze: AnalyzePhoto) {}

  @Post('analyze')
  @HttpCode(HttpStatus.OK)
  @RequirePolicy((ability) => ability.can('use', 'Study'))
  // Memory only, one file ≤ 5 MB: the photo is never written to disk unless PHOTO_ARCHIVE_DIR is set.
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 5, fieldSize: 2048 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['photo'],
      properties: {
        photo: { type: 'string', format: 'binary', description: 'JPEG or WebP, ≤ 5 MB (metadata is stripped)' },
        depth: { type: 'string', enum: ['quick', 'detailed'] },
        note: { type: 'string', maxLength: 500 },
        topicId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ZodResponse({
    status: 200,
    type: PhotoAnalysisResultDto,
    description: 'Structured notes. 422 UNSUPPORTED_PHOTO, 413 FILE_TOO_LARGE, 503 AI_UNAVAILABLE (Retry-After when a provider frees up)',
  })
  async postAnalyze(
    @CurrentPrincipal() actor: Principal,
    @UploadedFile() file: UploadedPhoto | undefined,
    @Body() fields: AnalyzePhotoFieldsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PhotoAnalysisResultDto> {
    if (!file) throw new ProblemException(422, 'UNSUPPORTED_PHOTO', 'Send the photo in the "photo" field');
    const result = await this.analyze.execute(actor, { bytes: file.buffer, depth: fields.depth, note: fields.note, topicId: fields.topicId });
    if (result.kind === 'UNAVAILABLE') {
      if (result.retryAt) res.setHeader('Retry-After', String(Math.max(1, Math.ceil((result.retryAt.getTime() - Date.now()) / 1000))));
      throw new ProblemException(503, 'AI_UNAVAILABLE', result.retryAt ? 'No AI provider can analyze photos right now; retry later' : 'No AI provider is allowed for this photo');
    }
    return { analysis: result.analysis, provider: result.provider, modelId: result.modelId, analyzedAt: new Date().toISOString() };
  }
}
