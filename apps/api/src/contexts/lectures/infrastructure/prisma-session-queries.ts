import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import type { AccessScope } from '../../../shared-kernel/domain/access-scope';
import { categoryScopeSql } from '../../../shared-kernel/infrastructure/prisma/category-scope.sql';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { SessionPage, SessionQueries } from '../application/ports/session-queries.port';
import type { MediaKind, SessionDetail, SessionStatus, SessionSummary, TranscriptView } from '../domain/session';

interface Row {
  id: string;
  title: string;
  status: SessionStatus;
  language: string;
  held_on: Date | null;
  duration_sec: number | null;
  created_at: Date;
  topic_id: string;
  topic_name: string;
  category_id: string;
  category_path: string;
  owner_id: string;
  transcript_ready: boolean;
  has_audio: boolean;
  job_id: string | null;
  job_state: string | null;
  job_reason: string | null;
  job_updated_at: Date | null;
}

const labelToId = (l: string) => `${l.slice(0, 8)}-${l.slice(8, 12)}-${l.slice(12, 16)}-${l.slice(16, 20)}-${l.slice(20)}`;

/**
 * Read model: joins the session with its topic/category (catalog) and its latest audio job
 * (ingestion) for status badges. Read-only; writes stay in each owning context.
 */
const SELECT = Prisma.sql`
  SELECT s.id, s.title, s.status, s.language, s.held_on, s.duration_sec, s.created_at, s.owner_id,
         t.id AS topic_id, t.name AS topic_name, c.id AS category_id, c.path::text AS category_path,
         s.current_transcript_id IS NOT NULL AS transcript_ready,
         EXISTS (SELECT 1 FROM audio_assets a WHERE a.session_id = s.id AND a.playback_path IS NOT NULL) AS has_audio,
         j.id AS job_id, j.state::text AS job_state, j.state_reason AS job_reason, j.updated_at AS job_updated_at
  FROM class_sessions s
  JOIN topics t ON t.id = s.topic_id
  JOIN categories c ON c.id = t.category_id
  LEFT JOIN LATERAL (
    SELECT j.id, j.state, j.state_reason, j.updated_at
    FROM audio_assets a JOIN audio_jobs j ON j.asset_id = a.id
    WHERE a.session_id = s.id ORDER BY j.created_at DESC LIMIT 1
  ) j ON TRUE`;

const toSummary = (r: Row): SessionSummary => ({
  id: r.id,
  title: r.title,
  status: r.status,
  language: r.language,
  heldOn: r.held_on,
  durationSec: r.duration_sec,
  createdAt: r.created_at,
  topic: { id: r.topic_id, name: r.topic_name },
  categoryId: r.category_id,
  transcriptReady: r.transcript_ready,
  latestJob: r.job_id ? { id: r.job_id, state: r.job_state!, stateReason: r.job_reason, updatedAt: r.job_updated_at! } : null,
});

/** Opaque keyset cursor: created_at + id of the last item. */
const encodeCursor = (r: Row) => Buffer.from(`${r.created_at.toISOString()}|${r.id}`).toString('base64url');
function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const date = new Date(at ?? '');
  return id && /^[0-9a-f-]{36}$/.test(id) && !Number.isNaN(date.getTime()) ? { at: date, id } : null;
}

@Injectable()
export class PrismaSessionQueries implements SessionQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(scope: AccessScope, filter: { topicId?: string; limit: number; cursor?: string }): Promise<SessionPage> {
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
    const rows = await this.prisma.db.$queryRaw<Row[]>`
      ${SELECT}
      WHERE ${categoryScopeSql(Prisma.sql`c.path`, scope)}
        AND ${filter.topicId ? Prisma.sql`s.topic_id = ${filter.topicId}::uuid` : Prisma.sql`TRUE`}
        AND ${cursor ? Prisma.sql`(s.created_at, s.id) < (${cursor.at}, ${cursor.id}::uuid)` : Prisma.sql`TRUE`}
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT ${filter.limit + 1}`;
    const page = rows.slice(0, filter.limit);
    return { items: page.map(toSummary), nextCursor: rows.length > filter.limit ? encodeCursor(page.at(-1)!) : null };
  }

  async findById(id: string): Promise<SessionDetail | null> {
    const rows = await this.prisma.db.$queryRaw<Row[]>`${SELECT} WHERE s.id = ${id}::uuid`;
    const r = rows[0];
    if (!r) return null;
    return { ...toSummary(r), categoryAncestorIds: r.category_path.split('.').map(labelToId), ownerId: r.owner_id, hasAudio: r.has_audio };
  }

  async currentTranscript(sessionId: string): Promise<TranscriptView | null> {
    const session = await this.prisma.db.classSession.findUnique({ where: { id: sessionId }, select: { currentTranscriptId: true } });
    if (!session?.currentTranscriptId) return null;
    const t = await this.prisma.db.transcript.findUnique({
      where: { id: session.currentTranscriptId },
      select: {
        id: true,
        language: true,
        model: true,
        durationSec: true,
        createdAt: true,
        segments: { select: { idx: true, startMs: true, endMs: true, speaker: true, text: true }, orderBy: { idx: 'asc' } },
      },
    });
    return t ? { transcriptId: t.id, language: t.language, model: t.model, durationSec: t.durationSec, createdAt: t.createdAt, segments: t.segments } : null;
  }

  async mediaFile(sessionId: string, kind: MediaKind): Promise<{ path: string; mimeType: string } | null> {
    const asset = await this.prisma.db.audioAsset.findFirst({
      where: { sessionId, playbackPath: { not: null } },
      select: { playbackPath: true, peaksPath: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!asset) return null;
    if (kind === 'audio') return { path: asset.playbackPath!, mimeType: 'audio/ogg' };
    return asset.peaksPath ? { path: asset.peaksPath, mimeType: 'application/json' } : null;
  }
}
