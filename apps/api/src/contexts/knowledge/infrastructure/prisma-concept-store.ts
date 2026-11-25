import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { ConceptRef, ConceptStore, ConceptWrite, MeasurementWrite, MentionWrite, RelationWrite } from '../application/ports/knowledge.ports';
import type { ConceptKind } from '../domain/concept';
import { vectorLiteral } from './prisma-chunk-store';

interface RefRow {
  id: string;
  status: ConceptRef['status'];
  reviewed: boolean;
}

/** Follows MERGED → merged_into_id (at most a few hops; cycles are impossible by construction). */
const LIVE = `
  WITH RECURSIVE chain AS (
    SELECT c.id, c.status, c.merged_into_id, c.reviewed_at, 0 AS depth FROM concepts c WHERE c.id = ANY($1::uuid[])
    UNION ALL
    SELECT n.id, n.status, n.merged_into_id, n.reviewed_at, chain.depth + 1 FROM concepts n JOIN chain ON n.id = chain.merged_into_id
    WHERE chain.status = 'MERGED' AND chain.depth < 5
  )
  SELECT id, status, reviewed_at IS NOT NULL AS reviewed FROM chain WHERE status <> 'MERGED' ORDER BY depth DESC LIMIT 1`;

@Injectable()
export class PrismaConceptStore implements ConceptStore {
  constructor(private readonly prisma: PrismaService) {}

  private async live(ids: string[]): Promise<ConceptRef | null> {
    if (ids.length === 0) return null;
    const rows = await this.prisma.db.$queryRawUnsafe<RefRow[]>(LIVE, ids);
    return rows[0] ?? null;
  }

  async byName(nameKey: string, kind: ConceptKind): Promise<ConceptRef | null> {
    const rows = await this.prisma.db.concept.findMany({ where: { nameKey, kind }, select: { id: true }, orderBy: { createdAt: 'asc' }, take: 1 });
    return this.live(rows.map((r) => r.id));
  }

  async byAlias(aliasKeys: readonly string[], kind: ConceptKind): Promise<ConceptRef | null> {
    if (aliasKeys.length === 0) return null;
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM concepts c
      WHERE c.kind = ${kind}::"ConceptKind"
        AND (c.name_key = ANY (${[...aliasKeys]}::text[])
             OR EXISTS (SELECT 1 FROM concept_aliases a WHERE a.concept_id = c.id AND a.alias_key = ANY (${[...aliasKeys]}::text[])))
      ORDER BY c.created_at LIMIT 1`;
    return this.live(rows.map((r) => r.id));
  }

  async nearest(embedding: readonly number[], kind: ConceptKind): Promise<{ id: string; similarity: number } | null> {
    const rows = await this.prisma.db.$queryRaw<{ id: string; similarity: number }[]>`
      SELECT id, (1 - (embedding::halfvec(1024) <=> ${vectorLiteral(embedding)}::halfvec(1024)))::float8 AS similarity
      FROM concepts
      WHERE kind = ${kind}::"ConceptKind" AND status IN ('VERIFIED', 'UNVERIFIED') AND embedding IS NOT NULL
      ORDER BY embedding::halfvec(1024) <=> ${vectorLiteral(embedding)}::halfvec(1024)
      LIMIT 1`;
    return rows[0] ?? null;
  }

  async get(id: string): Promise<ConceptRef | null> {
    return this.live([id]);
  }

  async applyTranscript(transcriptId: string, plan: { concepts: ConceptWrite[]; mentions: MentionWrite[]; relations: RelationWrite[]; measurements: MeasurementWrite[] }): Promise<void> {
    await this.prisma.inTransaction(async () => {
      const db = this.prisma.db;
      await db.conceptMention.deleteMany({ where: { transcriptId } });
      await db.conceptRelation.deleteMany({ where: { transcriptId } });
      await db.measurement.deleteMany({ where: { transcriptId } });

      for (const c of plan.concepts) {
        if (c.isNew) {
          await db.concept.create({
            data: {
              id: c.id,
              canonicalName: c.canonicalName.slice(0, 160),
              nameKey: c.nameKey,
              kind: c.kind,
              definition: c.definition,
              partNumbers: [...c.partNumbers],
              status: c.status,
              suggestedMergeId: c.suggestedMergeId,
              aiRunId: c.aiRunId,
              embeddingModel: c.embeddingModel,
            },
          });
          if (c.embedding) await db.$executeRaw`UPDATE concepts SET embedding = ${vectorLiteral(c.embedding)}::halfvec(1024) WHERE id = ${c.id}::uuid`;
        } else {
          // Existing concept: keep its name/definition (owner may have edited); add part numbers.
          await db.$executeRaw`
            UPDATE concepts SET status = ${c.status}::"ConceptStatus",
                   part_numbers = ARRAY(SELECT DISTINCT unnest(part_numbers || ${[...c.partNumbers]}::text[])),
                   updated_at = now()
            WHERE id = ${c.id}::uuid`;
        }
        if (c.aliases.length > 0) {
          await db.conceptAlias.createMany({ data: c.aliases.map((a) => ({ conceptId: c.id, alias: a.alias, aliasKey: a.aliasKey })), skipDuplicates: true });
        }
      }

      if (plan.mentions.length > 0) await db.conceptMention.createMany({ data: plan.mentions.map((m) => ({ ...m, transcriptId })) });
      if (plan.relations.length > 0) {
        await db.conceptRelation.createMany({
          data: plan.relations.map((r) => ({ ...r, transcriptId, evidence: r.evidence as unknown as Prisma.InputJsonValue })),
          skipDuplicates: true,
        });
      }
      if (plan.measurements.length > 0) await db.measurement.createMany({ data: plan.measurements.map((m) => ({ ...m, transcriptId })) });

      // Concepts that no lecture mentions any more and the owner never reviewed are noise.
      await db.$executeRaw`
        DELETE FROM concepts c WHERE c.reviewed_at IS NULL AND c.status <> 'MERGED'
          AND NOT EXISTS (SELECT 1 FROM concept_mentions m WHERE m.concept_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM concepts x WHERE x.merged_into_id = c.id)`;
    });
  }
}
