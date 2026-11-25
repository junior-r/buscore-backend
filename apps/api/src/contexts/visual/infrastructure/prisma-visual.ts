import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { Schematic, SchematicStore, SessionContent, SessionContentSource } from '../application/ports/visual.ports';
import type { Bsg, SchematicKind } from '../domain/bsg';
import type { WaveDrom } from '../domain/renderers';

type Row = Awaited<ReturnType<PrismaService['client']['schematic']['findUniqueOrThrow']>>;

const toSchematic = (r: Row): Schematic => ({
  id: r.id,
  sessionId: r.sessionId,
  kind: r.kind,
  status: r.status,
  statusReason: r.statusReason,
  title: r.title,
  graph: r.graph as unknown as Bsg | null,
  mermaid: r.mermaid,
  dot: r.dot,
  wavedrom: r.wavedrom as unknown as WaveDrom | null,
  retryAt: r.retryAt,
  requestedBy: r.requestedBy,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

@Injectable()
export class PrismaSchematicStore implements SchematicStore {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: { id: string; sessionId: string; kind: SchematicKind; requestedBy: string }): Promise<void> {
    await this.prisma.db.schematic.create({ data: { ...input, status: 'PENDING' } });
  }

  async findActive(sessionId: string, kind: SchematicKind): Promise<Schematic | null> {
    const r = await this.prisma.db.schematic.findFirst({ where: { sessionId, kind, status: { in: ['PENDING', 'WAITING_QUOTA'] } }, orderBy: { createdAt: 'desc' } });
    return r ? toSchematic(r) : null;
  }

  async get(id: string): Promise<Schematic | null> {
    const r = await this.prisma.db.schematic.findUnique({ where: { id } });
    return r ? toSchematic(r) : null;
  }

  async listBySession(sessionId: string): Promise<Schematic[]> {
    return (await this.prisma.db.schematic.findMany({ where: { sessionId }, orderBy: { createdAt: 'desc' }, take: 50 })).map(toSchematic);
  }

  async markReady(id: string, out: { title: string; graph: Bsg; mermaid: string; dot: string; wavedrom: WaveDrom | null; aiRunId: string }): Promise<void> {
    await this.prisma.db.schematic.update({
      where: { id },
      data: {
        status: 'READY',
        statusReason: null,
        retryAt: null,
        title: out.title.slice(0, 200),
        graph: out.graph as unknown as Prisma.InputJsonValue,
        mermaid: out.mermaid,
        dot: out.dot,
        wavedrom: (out.wavedrom ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
        aiRunId: out.aiRunId,
      },
    });
  }

  async markWaiting(id: string, retryAt: Date, reason: string): Promise<void> {
    await this.prisma.db.schematic.update({ where: { id }, data: { status: 'WAITING_QUOTA', retryAt, statusReason: reason.slice(0, 300) } });
  }

  async markFailed(id: string, reason: string): Promise<void> {
    await this.prisma.db.schematic.update({ where: { id }, data: { status: 'FAILED', retryAt: null, statusReason: reason.slice(0, 300) } });
  }

  async listDue(now: Date, staleBefore: Date, limit: number): Promise<{ id: string; requestedBy: string }[]> {
    return this.prisma.db.schematic.findMany({
      where: { OR: [{ status: 'WAITING_QUOTA', retryAt: { lte: now } }, { status: 'PENDING', updatedAt: { lte: staleBefore } }] },
      select: { id: true, requestedBy: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }
}

interface SessionRow {
  id: string;
  title: string;
  topic_name: string;
  category_names: string[];
  category_ids: string[];
  owner_is_owner: boolean;
  external_ai_allowed: boolean;
  current_transcript_id: string | null;
}

/** Read model over sessions, catalog, transcripts and concepts (ACL for the visual context). */
@Injectable()
export class PrismaSessionContent implements SessionContentSource {
  constructor(private readonly prisma: PrismaService) {}

  async forSession(sessionId: string): Promise<SessionContent | null> {
    const [row] = await this.prisma.db.$queryRaw<SessionRow[]>`
      SELECT s.id, s.title, t.name AS topic_name,
             ARRAY(SELECT a.name FROM categories a WHERE a.path @> c.path ORDER BY nlevel(a.path)) AS category_names,
             ARRAY(SELECT a.id::text FROM categories a WHERE a.path @> c.path ORDER BY nlevel(a.path)) AS category_ids,
             EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = s.owner_id AND r.key = 'OWNER') AS owner_is_owner,
             COALESCE((SELECT a.external_ai_allowed FROM categories a WHERE a.path @> c.path AND a.external_ai_allowed IS NOT NULL
                       ORDER BY nlevel(a.path) DESC LIMIT 1), TRUE) AS external_ai_allowed,
             s.current_transcript_id
      FROM class_sessions s JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
      WHERE s.id = ${sessionId}::uuid`;
    if (!row) return null;
    const segments = row.current_transcript_id
      ? await this.prisma.db.transcriptSegment.findMany({ where: { transcriptId: row.current_transcript_id }, orderBy: { idx: 'asc' }, select: { idx: true, startMs: true, text: true } })
      : [];
    const concepts = row.current_transcript_id
      ? await this.prisma.db.concept.findMany({
          where: { status: 'VERIFIED', mentions: { some: { transcriptId: row.current_transcript_id } } },
          select: { canonicalName: true },
          orderBy: { canonicalName: 'asc' },
          take: 60,
        })
      : [];
    return {
      sessionId: row.id,
      title: row.title,
      topicName: row.topic_name,
      categoryNames: row.category_names,
      categoryAncestorIds: row.category_ids,
      ownedBySystemOwner: row.owner_is_owner,
      externalAiAllowed: row.external_ai_allowed,
      segments,
      conceptNames: concepts.map((c) => c.canonicalName),
    };
  }

  async isSystemOwner(userId: string): Promise<boolean> {
    const n = await this.prisma.db.userRole.count({ where: { userId, role: { key: 'OWNER' } } });
    return n > 0;
  }
}
