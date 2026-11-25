import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { TranscriptForKnowledge, TranscriptSource } from '../application/ports/knowledge.ports';

interface Row {
  transcript_id: string;
  session_id: string;
  session_title: string;
  held_on: Date | null;
  topic_id: string;
  topic_name: string;
  category_path: string;
  category_names: string[];
  owner_id: string;
  owner_is_owner: boolean;
  external_ai_allowed: boolean;
}

/**
 * Read model over transcripts/sessions/catalog (anti-corruption layer: knowledge never imports
 * other contexts' infrastructure). `external_ai_allowed` is inherited: the nearest category on the
 * path with a non-null value decides; none set = allowed (PROJECT_PROPOSAL §5.15).
 */
@Injectable()
export class PrismaTranscriptSource implements TranscriptSource {
  constructor(private readonly prisma: PrismaService) {}

  async forJob(audioJobId: string, attempt: number): Promise<TranscriptForKnowledge | null> {
    const rows = await this.prisma.db.$queryRaw<Row[]>`
      SELECT tr.id AS transcript_id, s.id AS session_id, s.title AS session_title, s.held_on,
             tp.id AS topic_id, tp.name AS topic_name, c.path::text AS category_path,
             ARRAY(SELECT a.name FROM categories a WHERE a.path @> c.path ORDER BY nlevel(a.path)) AS category_names,
             s.owner_id,
             EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = s.owner_id AND r.key = 'OWNER') AS owner_is_owner,
             COALESCE((SELECT a.external_ai_allowed FROM categories a
                       WHERE a.path @> c.path AND a.external_ai_allowed IS NOT NULL
                       ORDER BY nlevel(a.path) DESC LIMIT 1), TRUE) AS external_ai_allowed
      FROM transcripts tr
      JOIN class_sessions s ON s.id = tr.session_id
      JOIN topics tp ON tp.id = s.topic_id
      JOIN categories c ON c.id = tp.category_id
      WHERE tr.audio_job_id = ${audioJobId}::uuid AND tr.attempt = ${attempt}`;
    const row = rows[0];
    if (!row) return null;
    const segments = await this.prisma.db.transcriptSegment.findMany({ where: { transcriptId: row.transcript_id }, orderBy: { idx: 'asc' } });
    return {
      transcriptId: row.transcript_id,
      sessionId: row.session_id,
      sessionTitle: row.session_title,
      heldOn: row.held_on,
      topicId: row.topic_id,
      topicName: row.topic_name,
      categoryPath: row.category_path,
      categoryNames: row.category_names,
      ownedBySystemOwner: row.owner_is_owner,
      ownerId: row.owner_id,
      externalAiAllowed: row.external_ai_allowed,
      segments: segments.map((s) => ({ idx: s.idx, startMs: s.startMs, endMs: s.endMs, speaker: s.speaker, text: s.text })),
    };
  }
}
