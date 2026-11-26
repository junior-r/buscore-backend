import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { categoryScopeSql } from '../../../shared-kernel/infrastructure/prisma/category-scope.sql';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { ConceptDetail, ConceptFilter, ConceptReadModel, ConceptReviewStore, ConceptSummary } from '../application/ports/concept-read.port';
import type { ConceptKind, ConceptStatus, RelationType } from '../domain/concept';
import { nameKey } from '../domain/text-normalization';

interface SummaryRow {
  id: string;
  canonical_name: string;
  kind: ConceptKind;
  definition: string;
  status: ConceptStatus;
  mention_count: number;
  session_count: number;
  sm_id: string | null;
  sm_name: string | null;
}

const toSummary = (r: SummaryRow): ConceptSummary => ({
  id: r.id,
  canonicalName: r.canonical_name,
  kind: r.kind,
  definition: r.definition,
  status: r.status,
  mentionCount: Number(r.mention_count),
  sessionCount: Number(r.session_count),
  suggestedMerge: r.sm_id && r.sm_name ? { id: r.sm_id, canonicalName: r.sm_name } : null,
});

/**
 * Concepts are global, but a reader only sees those mentioned in lectures inside their category
 * scope (current transcripts only), and only through those mentions: RBAC is enforced in SQL.
 */
@Injectable()
export class PrismaConceptReadModel implements ConceptReadModel {
  constructor(private readonly prisma: PrismaService) {}

  /** Mentions the caller may see: current transcript, in scope, grounded enough. */
  private visibleMentions(alias: string, filter: Omit<ConceptFilter, 'limit'>): Prisma.Sql {
    const m = Prisma.raw(alias);
    return Prisma.sql`
      SELECT ${m}.*, tl.offset_ms, s.id AS session_id, s.title AS session_title, t.id AS topic_id, t.name AS topic_name
      FROM concept_mentions ${m}
      JOIN session_timeline tl ON tl.transcript_id = ${m}.transcript_id
      JOIN class_sessions s ON s.id = tl.session_id
      JOIN topics t ON t.id = s.topic_id
      JOIN categories cat ON cat.id = t.category_id
      WHERE ${m}.grounding_score >= ${filter.minGrounding} AND ${categoryScopeSql(Prisma.sql`cat.path`, filter.scope)}
        AND ${filter.topicId ? Prisma.sql`t.id = ${filter.topicId}::uuid` : Prisma.sql`TRUE`}
        AND ${filter.sessionId ? Prisma.sql`s.id = ${filter.sessionId}::uuid` : Prisma.sql`TRUE`}`;
  }

  async list(filter: ConceptFilter): Promise<ConceptSummary[]> {
    const q = filter.q ? nameKey(filter.q) : '';
    const match = q
      ? Prisma.sql`(c.name_key LIKE ${`%${q}%`} OR similarity(c.name_key, ${q}) > 0.35
           OR EXISTS (SELECT 1 FROM concept_aliases a WHERE a.concept_id = c.id AND (a.alias_key LIKE ${`%${q}%`} OR similarity(a.alias_key, ${q}) > 0.35))
           OR ${q.toUpperCase()} = ANY (c.part_numbers))`
      : Prisma.sql`TRUE`;
    const rank = q
      ? Prisma.sql`GREATEST(similarity(c.name_key, ${q}), COALESCE((SELECT max(similarity(a.alias_key, ${q})) FROM concept_aliases a WHERE a.concept_id = c.id), 0)) DESC,`
      : Prisma.empty;
    const rows = await this.prisma.db.$queryRaw<SummaryRow[]>`
      WITH vm AS (${this.visibleMentions('m', filter)})
      SELECT c.id, c.canonical_name, c.kind, c.definition, c.status,
             count(vm.id)::int AS mention_count, count(DISTINCT vm.session_id)::int AS session_count,
             sm.id AS sm_id, sm.canonical_name AS sm_name
      FROM concepts c
      JOIN vm ON vm.concept_id = c.id
      LEFT JOIN concepts sm ON sm.id = c.suggested_merge_id
      WHERE c.status = ANY (${[...filter.statuses]}::"ConceptStatus"[])
        AND ${filter.kind ? Prisma.sql`c.kind = ${filter.kind}::"ConceptKind"` : Prisma.sql`TRUE`}
        AND ${filter.reviewQueue ? Prisma.sql`(c.status = 'UNVERIFIED' OR c.suggested_merge_id IS NOT NULL) AND c.reviewed_at IS NULL` : Prisma.sql`TRUE`}
        AND ${match}
      GROUP BY c.id, sm.id
      ORDER BY ${rank} count(vm.id) DESC, c.canonical_name
      LIMIT ${filter.limit}`;
    return rows.map(toSummary);
  }

  async get(id: string, filter: Omit<ConceptFilter, 'limit'>): Promise<ConceptDetail | null> {
    const [summary] = await this.prisma.db.$queryRaw<SummaryRow[]>`
      WITH vm AS (${this.visibleMentions('m', filter)})
      SELECT c.id, c.canonical_name, c.kind, c.definition, c.status,
             count(vm.id)::int AS mention_count, count(DISTINCT vm.session_id)::int AS session_count,
             sm.id AS sm_id, sm.canonical_name AS sm_name
      FROM concepts c JOIN vm ON vm.concept_id = c.id LEFT JOIN concepts sm ON sm.id = c.suggested_merge_id
      WHERE c.id = ${id}::uuid AND c.status = ANY (${[...filter.statuses]}::"ConceptStatus"[])
      GROUP BY c.id, sm.id`;
    if (!summary) return null;

    const concept = await this.prisma.db.concept.findUniqueOrThrow({ where: { id }, select: { partNumbers: true, reviewedAt: true, aliases: { select: { alias: true }, orderBy: { alias: 'asc' } } } });
    const mentions = await this.prisma.db.$queryRaw<{ session_id: string; session_title: string; topic_id: string; topic_name: string; segment_from: number; start_ms: number; quote: string; grounding_score: number }[]>`
      WITH vm AS (${this.visibleMentions('m', filter)})
      SELECT session_id, session_title, topic_id, topic_name, segment_from, start_ms + offset_ms AS start_ms, quote, grounding_score
      FROM vm WHERE concept_id = ${id}::uuid ORDER BY session_title, start_ms + offset_ms LIMIT 200`;
    const relations = await this.prisma.db.$queryRaw<{ type: RelationType; direction: 'OUT' | 'IN'; status: ConceptStatus; other_id: string; other_name: string; other_kind: ConceptKind }[]>`
      WITH vm AS (${this.visibleMentions('m', filter)})
      SELECT DISTINCT ON (r.type, other.id) r.type, CASE WHEN r.from_concept_id = ${id}::uuid THEN 'OUT' ELSE 'IN' END AS direction,
             r.status, other.id AS other_id, other.canonical_name AS other_name, other.kind AS other_kind
      FROM concept_relations r
      JOIN session_timeline tl ON tl.transcript_id = r.transcript_id
      JOIN concepts other ON other.id = CASE WHEN r.from_concept_id = ${id}::uuid THEN r.to_concept_id ELSE r.from_concept_id END
      WHERE (r.from_concept_id = ${id}::uuid OR r.to_concept_id = ${id}::uuid)
        AND r.status = ANY (${[...filter.statuses]}::"ConceptStatus"[])
        AND other.status = ANY (${[...filter.statuses]}::"ConceptStatus"[])
        AND EXISTS (SELECT 1 FROM vm WHERE vm.concept_id = other.id)
        AND EXISTS (SELECT 1 FROM vm WHERE vm.transcript_id = r.transcript_id)
      ORDER BY r.type, other.id, r.status`;
    const measurements = await this.prisma.db.$queryRaw<{ subject: string; quantity: string; value: number; unit: string; condition: string | null; session_id: string; start_ms: number }[]>`
      WITH vm AS (${this.visibleMentions('m', filter)})
      SELECT x.subject, x.quantity, x.value, x.unit, x.condition, tl.session_id, x.start_ms + tl.offset_ms AS start_ms
      FROM measurements x JOIN session_timeline tl ON tl.transcript_id = x.transcript_id
      WHERE x.concept_id = ${id}::uuid AND EXISTS (SELECT 1 FROM vm WHERE vm.transcript_id = x.transcript_id)
      ORDER BY tl.session_id, start_ms LIMIT 50`;

    return {
      ...toSummary(summary),
      partNumbers: concept.partNumbers,
      aliases: concept.aliases.map((a) => a.alias),
      reviewed: concept.reviewedAt !== null,
      mentions: mentions.map((m) => ({ sessionId: m.session_id, sessionTitle: m.session_title, topic: { id: m.topic_id, name: m.topic_name }, segmentFrom: m.segment_from, startMs: m.start_ms, quote: m.quote, groundingScore: m.grounding_score })),
      relations: relations.map((r) => ({ type: r.type, direction: r.direction, status: r.status, concept: { id: r.other_id, canonicalName: r.other_name, kind: r.other_kind } })),
      measurements: measurements.map((m) => ({ subject: m.subject, quantity: m.quantity, value: m.value, unit: m.unit, condition: m.condition, sessionId: m.session_id, startMs: m.start_ms })),
    };
  }
}

@Injectable()
export class PrismaConceptReview implements ConceptReviewStore {
  constructor(private readonly prisma: PrismaService) {}

  async status(id: string): Promise<{ status: ConceptStatus; kind: ConceptKind } | null> {
    return this.prisma.db.concept.findUnique({ where: { id }, select: { status: true, kind: true } });
  }

  async approve(id: string, reviewerId: string, at: Date): Promise<void> {
    await this.prisma.db.concept.update({ where: { id }, data: { status: 'VERIFIED', suggestedMergeId: null, reviewedBy: reviewerId, reviewedAt: at } });
  }

  async reject(id: string, reviewerId: string, at: Date): Promise<void> {
    await this.prisma.db.concept.update({ where: { id }, data: { status: 'REJECTED', suggestedMergeId: null, reviewedBy: reviewerId, reviewedAt: at } });
  }

  async merge(id: string, intoId: string, reviewerId: string, at: Date): Promise<void> {
    await this.prisma.inTransaction(async () => {
      const db = this.prisma.db;
      const source = await db.concept.findUniqueOrThrow({ where: { id }, select: { canonicalName: true, nameKey: true } });
      await db.$executeRaw`
        INSERT INTO concept_aliases (concept_id, alias_key, alias)
        SELECT ${intoId}::uuid, alias_key, alias FROM concept_aliases WHERE concept_id = ${id}::uuid
        UNION SELECT ${intoId}::uuid, ${source.nameKey}, ${source.canonicalName}
        ON CONFLICT DO NOTHING`;
      await db.$executeRaw`UPDATE concept_mentions SET concept_id = ${intoId}::uuid WHERE concept_id = ${id}::uuid`;
      await db.$executeRaw`UPDATE measurements SET concept_id = ${intoId}::uuid WHERE concept_id = ${id}::uuid`;
      // Relations: repoint, dropping those that would duplicate an existing one or become a loop.
      await db.$executeRaw`
        DELETE FROM concept_relations r WHERE (r.from_concept_id = ${id}::uuid AND r.to_concept_id = ${intoId}::uuid)
          OR (r.to_concept_id = ${id}::uuid AND r.from_concept_id = ${intoId}::uuid)
          OR (r.from_concept_id = ${id}::uuid AND EXISTS (SELECT 1 FROM concept_relations x WHERE x.from_concept_id = ${intoId}::uuid AND x.to_concept_id = r.to_concept_id AND x.type = r.type AND x.transcript_id = r.transcript_id))
          OR (r.to_concept_id = ${id}::uuid AND EXISTS (SELECT 1 FROM concept_relations x WHERE x.to_concept_id = ${intoId}::uuid AND x.from_concept_id = r.from_concept_id AND x.type = r.type AND x.transcript_id = r.transcript_id))`;
      await db.$executeRaw`UPDATE concept_relations SET from_concept_id = ${intoId}::uuid WHERE from_concept_id = ${id}::uuid`;
      await db.$executeRaw`UPDATE concept_relations SET to_concept_id = ${intoId}::uuid WHERE to_concept_id = ${id}::uuid`;
      await db.concept.update({ where: { id }, data: { status: 'MERGED', mergedIntoId: intoId, suggestedMergeId: null, reviewedBy: reviewerId, reviewedAt: at } });
      await db.concept.updateMany({ where: { suggestedMergeId: id }, data: { suggestedMergeId: intoId } });
    });
  }
}
