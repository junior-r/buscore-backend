import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type {
  AssetForTranscription,
  LectureRegistry,
  NewAsset,
  NewLectureUpload,
  PreparedMedia,
  SessionForAppend,
  TimelineMedia,
} from '../application/lecture-registry.port';

const assetData = (ownerId: string, asset: NewAsset, position: number) => ({
  id: asset.id,
  ownerId,
  originalPath: asset.originalPath,
  mimeType: asset.mimeType,
  originalFilename: asset.originalFilename,
  sizeBytes: BigInt(asset.sizeBytes),
  declaredSha256: asset.declaredSha256,
  recordedAt: asset.recordedAt,
  source: asset.source,
  position,
});

@Injectable()
export class PrismaLectureRegistry implements LectureRegistry {
  constructor(private readonly prisma: PrismaService) {}

  async createUpload(input: NewLectureUpload): Promise<void> {
    await this.prisma.db.classSession.create({
      data: {
        id: input.sessionId,
        topicId: input.topicId,
        ownerId: input.ownerId,
        title: input.title,
        language: input.language,
        heldOn: input.heldOn,
        status: 'PROCESSING',
        assets: { create: assetData(input.ownerId, input.asset, 0) },
      },
      select: { id: true },
    });
  }

  async sessionForAppend(sessionId: string): Promise<SessionForAppend | null> {
    const s = await this.prisma.db.classSession.findUnique({ where: { id: sessionId }, select: { id: true, topicId: true, ownerId: true } });
    return s ? { sessionId: s.id, topicId: s.topicId, ownerId: s.ownerId } : null;
  }

  async appendAsset(sessionId: string, ownerId: string, asset: NewAsset): Promise<void> {
    // Lock the session row so concurrent appends get distinct positions.
    await this.prisma.db.$queryRaw`SELECT id FROM class_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
    const last = await this.prisma.db.audioAsset.aggregate({ where: { sessionId }, _max: { position: true } });
    await this.prisma.db.audioAsset.create({ data: { ...assetData(ownerId, asset, (last._max.position ?? -1) + 1), sessionId }, select: { id: true } });
    await this.prisma.db.classSession.update({
      where: { id: sessionId },
      data: { timelineVersion: { increment: 1 }, status: 'PROCESSING' },
      select: { id: true },
    });
  }

  async recordPreparedMedia(assetId: string, media: PreparedMedia): Promise<string> {
    // Parts of one class can finish preparing at the same time: lock the class row first so each
    // sum below sees the other parts' committed durations (runs inside the caller's unit of work).
    await this.prisma.db.$queryRaw`SELECT s.id FROM class_sessions s JOIN audio_assets a ON a.session_id = s.id WHERE a.id = ${assetId}::uuid FOR UPDATE OF s`;
    const asset = await this.prisma.db.audioAsset.update({
      where: { id: assetId },
      data: {
        sha256: media.sha256,
        durationSec: media.durationSec,
        transcriptionPath: media.transcriptionPath,
        transcriptionSize: BigInt(media.transcriptionSizeBytes),
        playbackPath: media.playbackPath,
        peaksPath: media.peaksPath,
      },
      select: { sessionId: true },
    });
    const total = await this.prisma.db.audioAsset.aggregate({ where: { sessionId: asset.sessionId }, _sum: { durationSec: true } });
    await this.prisma.db.classSession.update({
      where: { id: asset.sessionId },
      data: { durationSec: total._sum.durationSec ?? media.durationSec },
      select: { id: true },
    });
    return asset.sessionId;
  }

  async assetForTranscription(assetId: string): Promise<AssetForTranscription | null> {
    const asset = await this.prisma.db.audioAsset.findUnique({
      where: { id: assetId },
      select: { id: true, sessionId: true, transcriptionPath: true, transcriptionSize: true, session: { select: { title: true } } },
    });
    if (!asset) return null;
    return {
      assetId: asset.id,
      sessionId: asset.sessionId,
      sessionTitle: asset.session.title,
      transcriptionPath: asset.transcriptionPath,
      transcriptionSizeBytes: asset.transcriptionSize === null ? null : Number(asset.transcriptionSize),
    };
  }

  async attachTranscript(assetId: string, transcriptId: string): Promise<void> {
    await this.prisma.db.audioAsset.update({ where: { id: assetId }, data: { currentTranscriptId: transcriptId }, select: { id: true } });
  }

  async requestMedia(sessionId: string): Promise<number> {
    const s = await this.prisma.db.classSession.update({ where: { id: sessionId }, data: { mediaRequested: { increment: 1 } }, select: { mediaRequested: true } });
    return s.mediaRequested;
  }

  async mediaRequested(sessionId: string): Promise<number | null> {
    const s = await this.prisma.db.classSession.findUnique({ where: { id: sessionId }, select: { mediaRequested: true } });
    return s?.mediaRequested ?? null;
  }

  async timelineMedia(sessionId: string): Promise<TimelineMedia | null> {
    const s = await this.prisma.db.classSession.findUnique({
      where: { id: sessionId },
      select: { id: true, assets: { where: { playbackPath: { not: null } }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { playbackPath: true, peaksPath: true } } },
    });
    if (!s) return null;
    return {
      sessionId: s.id,
      playbackPaths: s.assets.map((a) => a.playbackPath!),
      peaksPaths: s.assets.map((a) => a.peaksPath ?? ''),
    };
  }

  async recordSessionMedia(sessionId: string, version: number, media: { playbackPath: string | null; peaksPath: string | null }): Promise<boolean> {
    const { count } = await this.prisma.db.classSession.updateMany({
      where: { id: sessionId, mediaVersion: { lt: version } },
      data: { playbackPath: media.playbackPath, peaksPath: media.peaksPath, mediaVersion: version },
    });
    return count === 1;
  }
}
