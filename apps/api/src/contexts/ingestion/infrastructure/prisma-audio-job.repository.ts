import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AudioJobEventView, AudioJobRepository, JobPatch, NewAudioJob } from '../application/ports/audio-job.repository';
import type { AudioJob } from '../domain/audio-job';
import { AWAITING_SUBMISSION, type AudioJobState } from '../domain/audio-job-state';

const JOB = {
  id: true,
  assetId: true,
  ownerId: true,
  clientUploadId: true,
  state: true,
  stateReason: true,
  attempt: true,
  version: true,
  provider: true,
  remoteJobId: true,
  remoteUploadUrl: true,
  remoteStatus: true,
  remoteProgress: true,
  submittedAt: true,
  lastRemoteSignal: true,
  lastErrorCode: true,
  lastErrorMessage: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.AudioJobSelect;

@Injectable()
export class PrismaAudioJobRepository implements AudioJobRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  findById(id: string): Promise<AudioJob | null> {
    return this.prisma.db.audioJob.findUnique({ where: { id }, select: JOB });
  }

  findByClientUpload(ownerId: string, clientUploadId: string): Promise<AudioJob | null> {
    return this.prisma.db.audioJob.findUnique({ where: { ownerId_clientUploadId: { ownerId, clientUploadId } }, select: JOB });
  }

  findByRemoteJobId(remoteJobId: string): Promise<AudioJob | null> {
    return this.prisma.db.audioJob.findUnique({ where: { remoteJobId }, select: JOB });
  }

  async findLiveBySha256(ownerId: string, sha256: string): Promise<{ audioJobId: string; sessionId: string } | null> {
    const job = await this.prisma.db.audioJob.findFirst({
      where: {
        ownerId,
        state: { notIn: ['FAILED_PERMANENT', 'CANCELLED'] },
        asset: { OR: [{ sha256 }, { declaredSha256: sha256 }] },
      },
      select: { id: true, asset: { select: { sessionId: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return job ? { audioJobId: job.id, sessionId: job.asset.sessionId } : null;
  }

  async topicOf(jobId: string): Promise<string | null> {
    const job = await this.prisma.db.audioJob.findUnique({ where: { id: jobId }, select: { asset: { select: { session: { select: { topicId: true } } } } } });
    return job?.asset.session.topicId ?? null;
  }

  async eventContext(jobId: string): Promise<{ ownerId: string; sessionId: string; topicId: string; transcriptReady: boolean } | null> {
    const job = await this.prisma.db.audioJob.findUnique({
      where: { id: jobId },
      select: { ownerId: true, asset: { select: { session: { select: { id: true, topicId: true, assets: { where: { currentTranscriptId: { not: null } }, select: { id: true }, take: 1 } } } } } },
    });
    if (!job) return null;
    const session = job.asset.session;
    return { ownerId: job.ownerId, sessionId: session.id, topicId: session.topicId, transcriptReady: session.assets.length > 0 };
  }

  async create(job: NewAudioJob): Promise<void> {
    await this.prisma.db.audioJob.create({
      data: { ...job, state: 'UPLOADING', events: { create: { id: this.ids.next(), fromState: null, toState: 'UPLOADING' } } },
      select: { id: true },
    });
  }

  async transition(job: AudioJob, to: AudioJobState, reason: string | null, patch: JobPatch): Promise<boolean> {
    const { count } = await this.prisma.db.audioJob.updateMany({
      where: { id: job.id, state: job.state, version: job.version },
      data: { ...patch, state: to, stateReason: reason, version: { increment: 1 } },
    });
    if (count !== 1) return false;
    await this.prisma.db.audioJobEvent.create({ data: { id: this.ids.next(), audioJobId: job.id, fromState: job.state, toState: to, reason } });
    return true;
  }

  async patch(job: AudioJob, patch: JobPatch): Promise<boolean> {
    const { count } = await this.prisma.db.audioJob.updateMany({
      where: { id: job.id, state: job.state, version: job.version },
      data: { ...patch, version: { increment: 1 } },
    });
    return count === 1;
  }

  async countAheadForSubmission(job: Pick<AudioJob, 'id'>): Promise<number> {
    // Compared with the stored row (not a JS Date parameter) so precision/time zone cannot shift it.
    const rows = await this.prisma.db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM audio_jobs o, audio_jobs me
      WHERE me.id = ${job.id}::uuid AND o.id <> me.id
        AND o.state::text IN (${Prisma.join([...AWAITING_SUBMISSION])})
        AND (o.created_at, o.id) < (me.created_at, me.id)`;
    return Number(rows[0]?.n ?? 0);
  }

  listStale(state: AudioJobState, changedBefore: Date, limit: number): Promise<AudioJob[]> {
    return this.prisma.db.audioJob.findMany({
      where: { state, updatedAt: { lte: changedBefore } },
      select: JOB,
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  listSilentRemote(before: Date, limit: number): Promise<AudioJob[]> {
    return this.prisma.db.audioJob.findMany({
      where: { state: 'TRANSCRIBING_REMOTE', OR: [{ lastRemoteSignal: null }, { lastRemoteSignal: { lt: before } }] },
      select: JOB,
      orderBy: { lastRemoteSignal: 'asc' },
      take: limit,
    });
  }

  listByOwner(ownerId: string, limit: number): Promise<AudioJob[]> {
    return this.prisma.db.audioJob.findMany({ where: { ownerId }, select: JOB, orderBy: { createdAt: 'desc' }, take: limit });
  }

  events(jobId: string): Promise<AudioJobEventView[]> {
    return this.prisma.db.audioJobEvent.findMany({
      where: { audioJobId: jobId },
      select: { fromState: true, toState: true, reason: true, at: true },
      orderBy: { at: 'asc' },
    });
  }

  async countByState(): Promise<Partial<Record<AudioJobState, number>>> {
    const rows = await this.prisma.db.audioJob.groupBy({ by: ['state'], _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.state, r._count._all]));
  }
}
