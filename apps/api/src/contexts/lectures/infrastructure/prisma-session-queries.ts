import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import type { AccessScope } from '../../../shared-kernel/domain/access-scope';
import { categoryScopeSql } from '../../../shared-kernel/infrastructure/prisma/category-scope.sql';
import { jobProgress, stageProgress } from '../../../shared-kernel/domain/job-progress';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { SessionPage, SessionQueries } from '../application/ports/session-queries.port';
import { mergeTimeline, type MediaKind, type SessionAsset, type SessionDetail, type SessionJob, type SessionStatus, type SessionSummary, type TranscriptView } from '../domain/session';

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
  job_remote_progress: number | null;
  job_remote_status: string | null;
  job_queue_ahead: bigint | null;
  timeline_version: number;
  media_version: number;
}

const labelToId = (l: string) => `${l.slice(0, 8)}-${l.slice(8, 12)}-${l.slice(12, 16)}-${l.slice(16, 20)}-${l.slice(20)}`;

/**
 * Read model: joins the session with its topic/category (catalog) and its latest audio job
 * (ingestion) for status badges. Read-only; writes stay in each owning context.
 */
/** States that wait for their turn to be sent to transcription (same list as ingestion's FIFO gate). */
const AWAITING = ['UPLOADED', 'PREPARING', 'READY_FOR_TRANSCRIPTION', 'WAITING_TRANSCRIPTION_API', 'SUBMITTING'];

/** Columns of the lateral `j` (latest job); queue_ahead counts older jobs still waiting to be sent. */
const JOB_COLUMNS = Prisma.sql`j.id AS job_id, j.state::text AS job_state, j.state_reason AS job_reason, j.updated_at AS job_updated_at,
         j.remote_progress AS job_remote_progress, j.remote_status AS job_remote_status,
         CASE WHEN j.state::text IN (${Prisma.join(AWAITING)}) THEN (
           SELECT count(*) FROM audio_jobs o WHERE o.state::text IN (${Prisma.join(AWAITING)}) AND (o.created_at, o.id) < (j.created_at, j.id)
         ) END AS job_queue_ahead`;

type JobRow = Pick<Row, 'job_id' | 'job_state' | 'job_reason' | 'job_updated_at' | 'job_remote_progress' | 'job_remote_status' | 'job_queue_ahead'>;

const toJob = (r: JobRow): SessionJob | null =>
  r.job_id
    ? {
        id: r.job_id,
        state: r.job_state!,
        stateReason: r.job_reason,
        updatedAt: r.job_updated_at!,
        progress: jobProgress(r.job_state!, r.job_remote_progress),
        stageProgress: stageProgress(r.job_state!, r.job_remote_progress),
        queueAhead: r.job_queue_ahead === null ? null : Number(r.job_queue_ahead),
        remoteStatus: r.job_state === 'TRANSCRIBING_REMOTE' ? r.job_remote_status : null,
      }
    : null;

const SELECT = Prisma.sql`
  SELECT s.id, s.title, s.status, s.language, s.held_on, s.duration_sec, s.created_at, s.owner_id, s.timeline_version, s.media_version,
         t.id AS topic_id, t.name AS topic_name, c.id AS category_id, c.path::text AS category_path,
         EXISTS (SELECT 1 FROM audio_assets a WHERE a.session_id = s.id AND a.current_transcript_id IS NOT NULL) AS transcript_ready,
         (s.playback_path IS NOT NULL OR EXISTS (SELECT 1 FROM audio_assets a WHERE a.session_id = s.id AND a.playback_path IS NOT NULL)) AS has_audio,
         ${JOB_COLUMNS}
  FROM class_sessions s
  JOIN topics t ON t.id = s.topic_id
  JOIN categories c ON c.id = t.category_id
  LEFT JOIN LATERAL (
    SELECT j.id, j.state, j.state_reason, j.updated_at, j.remote_progress, j.remote_status, j.created_at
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
  latestJob: toJob(r),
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
    return {
      ...toSummary(r),
      categoryAncestorIds: r.category_path.split('.').map(labelToId),
      ownerId: r.owner_id,
      hasAudio: r.has_audio,
      timelineVersion: r.timeline_version,
      mediaVersion: r.media_version,
      assets: await this.assets(id),
    };
  }

  private async assets(sessionId: string): Promise<SessionAsset[]> {
    const rows = await this.prisma.db.$queryRaw<
      ({ id: string; position: number; original_filename: string; duration_sec: number | null; offset_ms: number; transcript_ready: boolean } & JobRow)[]
    >`
      SELECT a.id, a.position, a.original_filename, a.duration_sec, tl.offset_ms, a.current_transcript_id IS NOT NULL AS transcript_ready,
             ${JOB_COLUMNS}
      FROM audio_assets a
      JOIN session_timeline tl ON tl.asset_id = a.id
      LEFT JOIN LATERAL (
        SELECT j.id, j.state, j.state_reason, j.updated_at, j.remote_progress, j.remote_status, j.created_at
        FROM audio_jobs j WHERE j.asset_id = a.id ORDER BY j.created_at DESC LIMIT 1
      ) j ON TRUE
      WHERE a.session_id = ${sessionId}::uuid
      ORDER BY a.position, a.id`;
    return rows.map((r) => ({
      id: r.id,
      position: r.position,
      originalFilename: r.original_filename,
      durationSec: r.duration_sec,
      offsetMs: r.offset_ms,
      transcriptReady: r.transcript_ready,
      job: toJob(r),
    }));
  }

  /** The class transcript: every part's current transcript in order, shifted by its offset. */
  async currentTranscript(sessionId: string): Promise<TranscriptView | null> {
    const parts = await this.prisma.db.$queryRaw<{ transcript_id: string; offset_ms: number }[]>`
      SELECT tl.transcript_id, tl.offset_ms FROM session_timeline tl
      WHERE tl.session_id = ${sessionId}::uuid AND tl.transcript_id IS NOT NULL
      ORDER BY tl.position, tl.asset_id`;
    if (parts.length === 0) return null;
    const transcripts = await this.prisma.db.transcript.findMany({
      where: { id: { in: parts.map((p) => p.transcript_id) } },
      select: {
        id: true,
        language: true,
        model: true,
        durationSec: true,
        createdAt: true,
        segments: { select: { startMs: true, endMs: true, speaker: true, text: true }, orderBy: { idx: 'asc' } },
      },
    });
    const byId = new Map(transcripts.map((t) => [t.id, t]));
    const ordered = parts.flatMap((p) => {
      const t = byId.get(p.transcript_id);
      return t ? [{ ...t, offsetMs: p.offset_ms }] : [];
    });
    const first = ordered[0]!;
    const latest = ordered.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
    return {
      // The newest part's transcript id identifies this version of the class transcript.
      transcriptId: latest.id,
      language: first.language,
      model: first.model,
      durationSec: ordered.reduce((sum, t) => sum + (t.durationSec ?? 0), 0) || null,
      createdAt: latest.createdAt,
      segments: mergeTimeline(ordered),
    };
  }

  /** The concatenated class audio; until it is built, the newest prepared part (single-audio classes). */
  async mediaFile(sessionId: string, kind: MediaKind): Promise<{ path: string; mimeType: string } | null> {
    const session = await this.prisma.db.classSession.findUnique({ where: { id: sessionId }, select: { playbackPath: true, peaksPath: true } });
    let playback = session?.playbackPath ?? null;
    let peaks = session?.peaksPath ?? null;
    if (!playback) {
      const asset = await this.prisma.db.audioAsset.findFirst({
        where: { sessionId, playbackPath: { not: null } },
        select: { playbackPath: true, peaksPath: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      playback = asset?.playbackPath ?? null;
      peaks = asset?.peaksPath ?? null;
    }
    if (!playback) return null;
    if (kind === 'audio') return { path: playback, mimeType: 'audio/ogg' };
    return peaks ? { path: peaks, mimeType: 'application/json' } : null;
  }
}
