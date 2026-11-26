import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import { AiUnavailable, STRUCTURED_GENERATOR, type StructuredGenerator } from '../../ai-gateway/application';
import { CATALOG_QUERIES, type CatalogQueries } from '../../catalog/application';
import { asSubject, buildAbility, type Principal } from '../../identity/application';
import { MAX_PHOTO_BYTES, MalformedPhoto, sniffPhoto, stripPhotoMetadata } from '../domain/photo-image';
import { PHOTO_PROMPT, photoAnalysisSchema, type AnalysisDepth, type PhotoAnalysis } from '../domain/photo-analysis';
import { PhotoForbidden, PhotoTopicNotFound, UnsupportedPhoto } from '../domain/photo-errors';
import { PHOTO_ARCHIVE, type PhotoArchive } from './photo-archive.port';

export interface AnalyzePhotoInput {
  readonly bytes: Buffer;
  readonly depth: AnalysisDepth;
  readonly note?: string;
  readonly topicId?: string;
}

export type AnalyzePhotoResult =
  | { readonly kind: 'ANALYZED'; readonly analysis: PhotoAnalysis; readonly provider: string; readonly modelId: string | null; readonly aiRunId: string }
  /** No provider now (quota, outage) or none allowed (policy: retryAt null). */
  | { readonly kind: 'UNAVAILABLE'; readonly retryAt: Date | null };

const NOTE_MAX = 500;
const DEADLINE_MS = { quick: 60_000, detailed: 180_000 } as const;

/**
 * One photo → structured study notes. The photo is checked by magic bytes, its metadata is
 * stripped (EXIF/GPS never leaves the server) and it is not stored unless PHOTO_ARCHIVE_DIR is
 * configured. Routing (ai-gateway): `detailed` → VISION (owner: claude-cli on the subscription,
 * then OpenRouter :free); `quick` or anyone else → VISION_QUICK / OpenRouter :free only. A topic
 * link checks access and the category's external-AI switch.
 */
@Injectable()
export class AnalyzePhoto {
  private readonly log = new Logger(AnalyzePhoto.name);

  constructor(
    @Inject(STRUCTURED_GENERATOR) private readonly generator: StructuredGenerator,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(PHOTO_ARCHIVE) private readonly archive: PhotoArchive,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, input: AnalyzePhotoInput): Promise<AnalyzePhotoResult> {
    const now = this.clock.now();
    const ability = buildAbility(actor, now);
    if (!ability.can('use', 'Study')) throw new PhotoForbidden();

    let topic = '';
    let externalAiAllowed = true;
    if (input.topicId) {
      const scope = await this.catalog.topicScope(input.topicId);
      const where = { categoryAncestorIds: [...(scope?.categoryAncestorIds ?? [])] };
      if (!scope || !ability.can('read', asSubject('Content', { ...where }))) throw new PhotoTopicNotFound();
      if (!ability.can('use', asSubject('Study', { ...where }))) throw new PhotoForbidden();
      externalAiAllowed = scope.externalAiAllowed;
      topic = input.topicId;
    }

    if (input.bytes.length === 0 || input.bytes.length > MAX_PHOTO_BYTES) throw new UnsupportedPhoto();
    const type = sniffPhoto(input.bytes);
    if (!type) throw new UnsupportedPhoto();
    let clean: Buffer;
    try {
      clean = stripPhotoMetadata(input.bytes, type);
    } catch (error) {
      if (error instanceof MalformedPhoto) throw new UnsupportedPhoto();
      throw error;
    }
    await this.archive.keep(clean, type, actor.userId);

    const owner = actor.roles.includes('OWNER');
    const task = input.depth === 'detailed' ? 'VISION' : 'VISION_QUICK';
    try {
      const result = await this.generator.generate(
        {
          promptId: PHOTO_PROMPT.id,
          promptVersion: PHOTO_PROMPT.version,
          input: { depth: input.depth === 'detailed' ? 'detallado' : 'rápido', note: (input.note ?? '').slice(0, NOTE_MAX), topic },
          schema: photoAnalysisSchema,
          schemaName: 'photo_analysis',
          images: [{ mediaType: type, dataBase64: clean.toString('base64') }],
        },
        { task, origin: owner ? 'OWNER' : 'MEMBER', originUserId: actor.userId, externalAiAllowed, deadline: new Date(now.getTime() + DEADLINE_MS[input.depth]) },
      );
      // Metadata only: never the photo or the analysis text.
      this.log.log(`photo analyzed (${task}, ${result.provider}, ${clean.length} bytes)`);
      return { kind: 'ANALYZED', analysis: result.value, provider: result.provider, modelId: result.modelId, aiRunId: result.aiRunId };
    } catch (error) {
      if (error instanceof AiUnavailable) return { kind: 'UNAVAILABLE', retryAt: error.retryAt };
      throw error;
    }
  }
}
