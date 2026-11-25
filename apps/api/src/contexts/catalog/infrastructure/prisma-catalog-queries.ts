import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { CatalogQueries, TopicScope } from '../application/catalog-queries.port';
import { effectiveExternalAi, labelToId } from '../domain/category';

@Injectable()
export class PrismaCatalogQueries implements CatalogQueries {
  constructor(private readonly prisma: PrismaService) {}

  async topicScope(topicId: string): Promise<TopicScope | null> {
    const rows = await this.prisma.db.$queryRaw<{ category_id: string; path: string; chain: (boolean | null)[] }[]>`
      SELECT t.category_id, c.path::text AS path,
             ARRAY(SELECT a.external_ai_allowed FROM categories a WHERE a.path @> c.path ORDER BY nlevel(a.path)) AS chain
      FROM topics t JOIN categories c ON c.id = t.category_id
      WHERE t.id = ${topicId}::uuid`;
    const row = rows[0];
    if (!row) return null;
    return {
      topicId,
      categoryId: row.category_id,
      categoryAncestorIds: row.path.split('.').map(labelToId),
      externalAiAllowed: effectiveExternalAi(row.chain.map((externalAiAllowed) => ({ externalAiAllowed }))),
    };
  }

  async missingCategories(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const found = await this.prisma.db.category.findMany({ where: { id: { in: [...ids] } }, select: { id: true } });
    const existing = new Set(found.map((c) => c.id));
    return ids.filter((id) => !existing.has(id));
  }
}
