import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AssetForTranscription, LectureRegistry, NewLectureUpload, PreparedMedia } from '../application/lecture-registry.port';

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
        assets: {
          create: {
            id: input.asset.id,
            ownerId: input.ownerId,
            originalPath: input.asset.originalPath,
            mimeType: input.asset.mimeType,
            originalFilename: input.asset.originalFilename,
            sizeBytes: BigInt(input.asset.sizeBytes),
            declaredSha256: input.asset.declaredSha256,
            recordedAt: input.asset.recordedAt,
            source: input.asset.source,
          },
        },
      },
      select: { id: true },
    });
  }

  async recordPreparedMedia(assetId: string, media: PreparedMedia): Promise<void> {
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
    await this.prisma.db.classSession.update({ where: { id: asset.sessionId }, data: { durationSec: media.durationSec }, select: { id: true } });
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

  async attachTranscript(sessionId: string, transcriptId: string): Promise<void> {
    await this.prisma.db.classSession.update({ where: { id: sessionId }, data: { currentTranscriptId: transcriptId }, select: { id: true } });
  }
}
