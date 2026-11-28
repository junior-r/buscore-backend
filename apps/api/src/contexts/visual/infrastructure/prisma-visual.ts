import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type {
  ConceptMap,
  ConceptMapSource,
  Schematic,
  SchematicStore,
  SessionContent,
  SessionContentSource,
  SuggestedVisual,
  SuggestionRun,
  SuggestionStore,
  VisualOutput,
  VisualStatusCode,
} from '../application/ports/visual.ports';
import type { Bsg } from '../domain/bsg';
import type { WaveDrom } from '../domain/renderers';
import type { StudyContent, VisualKind } from '../domain/study-visuals';

type Row = Awaited<ReturnType<PrismaService['client']['schematic']['findUniqueOrThrow']>>;

const toSchematic = (r: Row): Schematic => ({
  id: r.id,
  sessionId: r.sessionId,
  kind: r.kind,
  status: r.status,
  statusReason: r.statusReason,
  statusCode: r.statusCode as VisualStatusCode | null,
  title: r.title,
  focus: r.focus,
  graph: r.graph as unknown as Bsg | null,
  content: r.content as unknown as StudyContent | null,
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

  async create(input: { id: string; sessionId: string; kind: VisualKind; focus: string | null; requestedBy: string }): Promise<void> {
    await this.prisma.db.schematic.create({ data: { ...input, status: 'PENDING' } });
  }

  async findActive(sessionId: string, kind: VisualKind): Promise<Schematic | null> {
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

  async markReady(id: string, out: VisualOutput & { aiRunId: string }): Promise<void> {
    const json = (v: unknown) => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue));
    await this.prisma.db.schematic.update({
      where: { id },
      data: {
        status: 'READY',
        statusReason: null,
        statusCode: null,
        retryAt: null,
        title: out.title.slice(0, 200),
        graph: json(out.graph),
        content: json(out.content),
        mermaid: out.mermaid,
        dot: out.dot,
        wavedrom: json(out.wavedrom),
        aiRunId: out.aiRunId,
      },
    });
  }

  async markWaiting(id: string, retryAt: Date, reason: string): Promise<void> {
    await this.prisma.db.schematic.update({ where: { id }, data: { status: 'WAITING_QUOTA', retryAt, statusReason: reason.slice(0, 300), statusCode: 'AI_QUOTA_WAIT' } });
  }

  async markFailed(id: string, code: VisualStatusCode, reason: string): Promise<void> {
    await this.prisma.db.schematic.update({ where: { id }, data: { status: 'FAILED', retryAt: null, statusReason: reason.slice(0, 300), statusCode: code } });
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
                       ORDER BY nlevel(a.path) DESC LIMIT 1), TRUE) AS external_ai_allowed
      FROM class_sessions s JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
      WHERE s.id = ${sessionId}::uuid`;
    if (!row) return null;
    // The whole class in timeline order: every part's segments, shifted by its offset, numbered globally.
    const segments = await this.prisma.db.$queryRaw<{ idx: number; startMs: number; text: string }[]>`
      SELECT (row_number() OVER (ORDER BY tl.position, tl.asset_id, g.idx) - 1)::int AS idx, g.start_ms + tl.offset_ms AS "startMs", g.text
      FROM session_timeline tl JOIN transcript_segments g ON g.transcript_id = tl.transcript_id
      WHERE tl.session_id = ${sessionId}::uuid
      ORDER BY tl.position, tl.asset_id, g.idx`;
    const transcriptIds = (
      await this.prisma.db.audioAsset.findMany({ where: { sessionId, currentTranscriptId: { not: null } }, select: { currentTranscriptId: true } })
    ).map((a) => a.currentTranscriptId!);
    const concepts = transcriptIds.length
      ? await this.prisma.db.concept.findMany({
          where: { status: 'VERIFIED', mentions: { some: { transcriptId: { in: transcriptIds } } } },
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

type SuggestionRow = Awaited<ReturnType<PrismaService['client']['visualSuggestion']['findUniqueOrThrow']>>;

const toRun = (r: SuggestionRow): SuggestionRun => ({
  id: r.id,
  sessionId: r.sessionId,
  status: r.status,
  statusReason: r.statusReason,
  statusCode: r.statusCode as VisualStatusCode | null,
  items: r.items as unknown as SuggestedVisual[] | null,
  requestedBy: r.requestedBy,
  retryAt: r.retryAt,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

@Injectable()
export class PrismaSuggestionStore implements SuggestionStore {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: { id: string; sessionId: string; requestedBy: string }): Promise<void> {
    await this.prisma.db.visualSuggestion.create({ data: { ...input, status: 'PENDING' } });
  }

  async findActive(sessionId: string): Promise<SuggestionRun | null> {
    const r = await this.prisma.db.visualSuggestion.findFirst({ where: { sessionId, status: { in: ['PENDING', 'WAITING_QUOTA'] } }, orderBy: { createdAt: 'desc' } });
    return r ? toRun(r) : null;
  }

  async latest(sessionId: string): Promise<SuggestionRun | null> {
    const r = await this.prisma.db.visualSuggestion.findFirst({ where: { sessionId }, orderBy: { createdAt: 'desc' } });
    return r ? toRun(r) : null;
  }

  async get(id: string): Promise<SuggestionRun | null> {
    const r = await this.prisma.db.visualSuggestion.findUnique({ where: { id } });
    return r ? toRun(r) : null;
  }

  async markReady(id: string, items: readonly SuggestedVisual[], aiRunId: string): Promise<void> {
    await this.prisma.db.visualSuggestion.update({ where: { id }, data: { status: 'READY', statusReason: null, statusCode: null, retryAt: null, items: items as unknown as Prisma.InputJsonValue, aiRunId } });
  }

  async markWaiting(id: string, retryAt: Date, reason: string): Promise<void> {
    await this.prisma.db.visualSuggestion.update({ where: { id }, data: { status: 'WAITING_QUOTA', retryAt, statusReason: reason.slice(0, 300), statusCode: 'AI_QUOTA_WAIT' } });
  }

  async markFailed(id: string, code: VisualStatusCode, reason: string): Promise<void> {
    await this.prisma.db.visualSuggestion.update({ where: { id }, data: { status: 'FAILED', retryAt: null, statusReason: reason.slice(0, 300), statusCode: code } });
  }

  listDue(now: Date, staleBefore: Date, limit: number): Promise<{ id: string }[]> {
    return this.prisma.db.visualSuggestion.findMany({
      where: { OR: [{ status: 'WAITING_QUOTA', retryAt: { lte: now } }, { status: 'PENDING', updatedAt: { lte: staleBefore } }] },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }
}

/** Concept graph of one class: concepts mentioned in its current transcripts + relations among them. */
@Injectable()
export class PrismaConceptMapSource implements ConceptMapSource {
  constructor(private readonly prisma: PrismaService) {}

  async forSession(sessionId: string, includeCandidates: boolean): Promise<ConceptMap> {
    const statuses = includeCandidates ? ['VERIFIED', 'UNVERIFIED'] : ['VERIFIED'];
    const nodes = await this.prisma.db.$queryRaw<{ id: string; name: string; kind: string; definition: string; status: string; mentions: bigint; first_ms: number | null }[]>`
      SELECT c.id, c.canonical_name AS name, c.kind::text AS kind, c.definition, c.status::text AS status,
             count(m.id) AS mentions, min(m.start_ms + tl.offset_ms)::int AS first_ms
      FROM session_timeline tl
      JOIN concept_mentions m ON m.transcript_id = tl.transcript_id
      JOIN concepts c ON c.id = m.concept_id
      WHERE tl.session_id = ${sessionId}::uuid AND c.status::text IN (${Prisma.join(statuses)})
      GROUP BY c.id
      ORDER BY count(m.id) DESC, c.canonical_name
      LIMIT 60`;
    if (nodes.length === 0) return { nodes: [], edges: [] };
    const ids = nodes.map((n) => n.id);
    const edges = await this.prisma.db.$queryRaw<{ from: string; to: string; type: string }[]>`
      SELECT DISTINCT r.from_concept_id AS "from", r.to_concept_id AS "to", r.type::text AS type
      FROM concept_relations r
      WHERE r.status::text IN (${Prisma.join(statuses)})
        AND r.from_concept_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        AND r.to_concept_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      LIMIT 200`;
    return {
      nodes: nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind, definition: n.definition, verified: n.status === 'VERIFIED', mentions: Number(n.mentions), firstMs: n.first_ms })),
      edges,
    };
  }
}
