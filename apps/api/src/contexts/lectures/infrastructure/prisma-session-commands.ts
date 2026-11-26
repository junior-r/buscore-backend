import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { EditableSession, NewSession, SessionCommands } from '../application/ports/session-commands.port';

/** A job in one of these states may still write to its asset: removing it must wait. */
const SETTLED = ['COMPLETED', 'COMPLETED_PARTIAL', 'FAILED_PERMANENT', 'CANCELLED'] as const;

@Injectable()
export class PrismaSessionCommands implements SessionCommands {
  constructor(private readonly prisma: PrismaService) {}

  async createSession(s: NewSession): Promise<void> {
    await this.prisma.db.classSession.create({
      data: { id: s.id, topicId: s.topicId, ownerId: s.ownerId, title: s.title, language: s.language, heldOn: s.heldOn, status: 'DRAFT' },
      select: { id: true },
    });
  }

  async editable(sessionId: string): Promise<EditableSession | null> {
    const s = await this.prisma.db.classSession.findUnique({
      where: { id: sessionId },
      select: { id: true, ownerId: true, topicId: true, timelineVersion: true, assets: { orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true } } },
    });
    return s ? { id: s.id, ownerId: s.ownerId, topicId: s.topicId, timelineVersion: s.timelineVersion, assetIds: s.assets.map((a) => a.id) } : null;
  }

  async reorder(sessionId: string, assetIds: readonly string[], expectedVersion: number): Promise<boolean> {
    const { count } = await this.prisma.db.classSession.updateMany({
      where: { id: sessionId, timelineVersion: expectedVersion },
      data: { timelineVersion: { increment: 1 } },
    });
    if (count !== 1) return false;
    await this.prisma.db.$executeRaw`
      UPDATE audio_assets a SET position = o.pos - 1
      FROM unnest(${[...assetIds]}::uuid[]) WITH ORDINALITY AS o(id, pos)
      WHERE a.id = o.id AND a.session_id = ${sessionId}::uuid`;
    return true;
  }

  async removeAsset(sessionId: string, assetId: string): Promise<'REMOVED' | 'NOT_FOUND' | 'BUSY'> {
    const asset = await this.prisma.db.audioAsset.findFirst({
      where: { id: assetId, sessionId },
      select: { id: true, jobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { state: true } } },
    });
    if (!asset) return 'NOT_FOUND';
    const state = asset.jobs[0]?.state;
    if (state && !(SETTLED as readonly string[]).includes(state)) return 'BUSY';
    // Jobs cascade; transcripts, chunks and mentions stay but leave the timeline (no current asset).
    await this.prisma.db.audioAsset.delete({ where: { id: assetId }, select: { id: true } });
    await this.prisma.db.$executeRaw`
      UPDATE audio_assets a SET position = r.rn - 1
      FROM (SELECT id, row_number() OVER (ORDER BY position, id) AS rn FROM audio_assets WHERE session_id = ${sessionId}::uuid) r
      WHERE a.id = r.id`;
    const total = await this.prisma.db.audioAsset.aggregate({ where: { sessionId }, _sum: { durationSec: true }, _count: { _all: true } });
    await this.prisma.db.classSession.update({
      where: { id: sessionId },
      data: { timelineVersion: { increment: 1 }, durationSec: total._sum.durationSec, ...(total._count._all === 0 ? { status: 'DRAFT' as const } : {}) },
      select: { id: true },
    });
    return 'REMOVED';
  }
}
