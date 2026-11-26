import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import { CATALOG_QUERIES, type CatalogQueries } from '../../../catalog/application';
import { asSubject, buildAbility, type Principal } from '../../../identity/application';
import { canChangeSession, LECTURE_REGISTRY, type AudioSource, type LectureRegistry } from '../../../lectures/application';
import { INGESTION_SETTINGS, type IngestionSettings } from '../ingestion.settings';
import { JobTransitions } from '../job-transitions';
import { AUDIO_JOB_REPOSITORY, type AudioJobRepository } from '../ports/audio-job.repository';

/** tus metadata sent by web/mobile (PROJECT_PROPOSAL §6.3), already validated by presentation. */
export interface UploadMetadata {
  readonly clientUploadId: string;
  /** New class in this topic (null when appending). */
  readonly topicId: string | null;
  /** Append to this class instead of creating one. */
  readonly sessionId: string | null;
  readonly filename: string;
  readonly filetype: string;
  readonly title: string;
  readonly language: string;
  readonly sha256: string | null;
  readonly recordedAt: Date | null;
  readonly source: AudioSource;
}

export type StartUploadResult =
  | { readonly kind: 'CREATED'; readonly audioJobId: string }
  | {
      readonly kind: 'REJECTED';
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly details?: Record<string, string>;
    };

const reject = (status: number, code: string, message: string, details?: Record<string, string>): StartUploadResult => ({
  kind: 'REJECTED',
  status,
  code,
  message,
  details,
});

/**
 * tus `pre-create`: authorize, apply idempotency (clientUploadId) and content dedupe (sha256),
 * then create session + asset (or append the asset to `sessionId`) + AudioJob (UPLOADING) in one
 * transaction. The tus upload id is
 * set to the AudioJob id, like Avra does.
 */
@Injectable()
export class StartAudioUpload {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(CATALOG_QUERIES) private readonly catalog: CatalogQueries,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(INGESTION_SETTINGS) private readonly settings: IngestionSettings,
  ) {}

  async execute(actor: Principal, sizeBytes: number | null, meta: UploadMetadata): Promise<StartUploadResult> {
    if (sizeBytes === null) return reject(400, 'UPLOAD_SIZE_REQUIRED', 'Upload-Length is required (no deferred length)');
    if (sizeBytes <= 0) return reject(400, 'EMPTY_FILE', 'The file is empty');
    if (sizeBytes > this.settings.uploadMaxBytes) return reject(413, 'FILE_TOO_LARGE', 'The file is too large');
    if (!/^(audio|video)\//.test(meta.filetype)) return reject(415, 'UNSUPPORTED_FILE_TYPE', 'Only audio or video files');

    const target = meta.sessionId ? await this.lectures.sessionForAppend(meta.sessionId) : null;
    if (meta.sessionId && !target) return reject(404, 'SESSION_NOT_FOUND', 'Class session not found');
    const topicId = target?.topicId ?? meta.topicId!;
    const scope = await this.catalog.topicScope(topicId);
    const now = this.clock.now();
    const ability = buildAbility(actor, now);
    const canSee = scope && ability.can('read', asSubject('Content', { categoryAncestorIds: [...scope.categoryAncestorIds] }));
    if (!scope || !canSee) return target ? reject(404, 'SESSION_NOT_FOUND', 'Class session not found') : reject(404, 'TOPIC_NOT_FOUND', 'Topic not found');
    if (!ability.can('create', asSubject('AudioUpload', { categoryAncestorIds: [...scope.categoryAncestorIds] }))) {
      return reject(403, 'FORBIDDEN', 'You may not upload audio to this topic');
    }
    if (target && !canChangeSession(actor, target, scope.categoryAncestorIds, now)) {
      return reject(403, 'FORBIDDEN', 'You may not add audio to this class');
    }

    const existing = await this.jobs.findByClientUpload(actor.userId, meta.clientUploadId);
    if (existing) return this.alreadyKnown(existing.id, existing.state === 'UPLOADING');
    if (meta.sha256) {
      const duplicate = await this.jobs.findLiveBySha256(actor.userId, meta.sha256);
      if (duplicate) {
        return reject(409, 'DUPLICATE_CONTENT', 'This audio was already uploaded', {
          audioJobId: duplicate.audioJobId,
          sessionId: duplicate.sessionId,
        });
      }
    }

    const audioJobId = this.ids.next();
    const assetId = this.ids.next();
    try {
      await this.uow.run(async () => {
        const asset = {
          id: assetId,
          originalPath: audioJobId,
          mimeType: meta.filetype,
          originalFilename: meta.filename,
          sizeBytes,
          declaredSha256: meta.sha256,
          recordedAt: meta.recordedAt,
          source: meta.source,
        };
        if (target) {
          await this.lectures.appendAsset(target.sessionId, actor.userId, asset);
        } else {
          await this.lectures.createUpload({
            sessionId: this.ids.next(),
            topicId,
            ownerId: actor.userId,
            title: meta.title,
            language: meta.language,
            heldOn: meta.recordedAt,
            asset,
          });
        }
        await this.jobs.create({ id: audioJobId, assetId, ownerId: actor.userId, clientUploadId: meta.clientUploadId, provider: 'avra' });
      });
    } catch (error) {
      // A concurrent request with the same clientUploadId won the race.
      const raced = await this.jobs.findByClientUpload(actor.userId, meta.clientUploadId);
      if (raced) return this.alreadyKnown(raced.id, raced.state === 'UPLOADING');
      throw error;
    }
    return { kind: 'CREATED', audioJobId };
  }

  private alreadyKnown(audioJobId: string, resumable: boolean): StartUploadResult {
    return resumable
      ? reject(409, 'UPLOAD_EXISTS', 'Resume the existing upload instead', { audioJobId, uploadUrl: `/files/${audioJobId}` })
      : reject(409, 'ALREADY_UPLOADED', 'This upload already finished', { audioJobId });
  }
}

/** tus `post-finish`: UPLOADING → UPLOADED (+ outbox → prepare). Idempotent. */
@Injectable()
export class CompleteAudioUpload {
  private readonly log = new Logger('CompleteAudioUpload');

  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    private readonly transitions: JobTransitions,
  ) {}

  async execute(audioJobId: string): Promise<void> {
    const job = await this.jobs.findById(audioJobId);
    if (!job) return this.log.warn(`post-finish for unknown upload ${audioJobId}`);
    if (job.state === 'UPLOADING') await this.transitions.move(job, 'UPLOADED');
  }
}

/** tus `post-terminate`: the client abandoned the upload. */
@Injectable()
export class CancelAudioUpload {
  constructor(
    @Inject(AUDIO_JOB_REPOSITORY) private readonly jobs: AudioJobRepository,
    private readonly transitions: JobTransitions,
  ) {}

  async execute(audioJobId: string, reason = 'Upload terminated by the client'): Promise<void> {
    const job = await this.jobs.findById(audioJobId);
    if (job?.state === 'UPLOADING') await this.transitions.move(job, 'CANCELLED', reason);
  }
}
