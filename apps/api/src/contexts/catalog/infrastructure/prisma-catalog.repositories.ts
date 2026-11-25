import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../../shared-kernel/infrastructure/prisma/db-errors';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type {
  CategoryChanges,
  CategoryRepository,
  NewCategory,
  NewTopic,
  TopicRepository,
} from '../application/ports/catalog.repository';
import { SlugTaken } from '../domain/catalog-errors';
import { labelToId, pathLabel, type Category, type Topic } from '../domain/category';

interface CategoryRow {
  id: string;
  parent_id: string | null;
  path: string;
  name: string;
  slug: string;
  description: string | null;
  sort_order: number;
  external_ai_allowed: boolean | null;
}

const toCategory = (r: CategoryRow): Category => ({
  id: r.id,
  parentId: r.parent_id,
  ancestorIds: r.path.split('.').map(labelToId),
  name: r.name,
  slug: r.slug,
  description: r.description,
  sortOrder: r.sort_order,
  externalAiAllowed: r.external_ai_allowed,
});

const pathOf = (c: Pick<Category, 'ancestorIds'>): string => c.ancestorIds.map(pathLabel).join('.');

async function mapUnique<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) throw new SlugTaken();
    throw error;
  }
}

/** ltree is not a Prisma type, so category reads and writes use SQL (behind this adapter only). */
@Injectable()
export class PrismaCategoryRepository implements CategoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Category | null> {
    const rows = await this.prisma.db.$queryRaw<CategoryRow[]>`
      SELECT id, parent_id, path::text AS path, name, slug, description, sort_order, external_ai_allowed
      FROM categories WHERE id = ${id}::uuid`;
    return rows[0] ? toCategory(rows[0]) : null;
  }

  async listAll(): Promise<Category[]> {
    const rows = await this.prisma.db.$queryRaw<CategoryRow[]>`
      SELECT id, parent_id, path::text AS path, name, slug, description, sort_order, external_ai_allowed
      FROM categories ORDER BY nlevel(path), sort_order, name`;
    return rows.map(toCategory);
  }

  async subtreeHeight(id: string): Promise<number> {
    const rows = await this.prisma.db.$queryRaw<{ height: number }[]>`
      SELECT (MAX(nlevel(d.path)) - nlevel(c.path))::int AS height
      FROM categories c JOIN categories d ON d.path <@ c.path
      WHERE c.id = ${id}::uuid GROUP BY c.path`;
    return rows[0]?.height ?? 0;
  }

  async create(c: NewCategory): Promise<Category> {
    const path = [...(c.parent ? [pathOf(c.parent)] : []), pathLabel(c.id)].join('.');
    await mapUnique(
      () => this.prisma.db.$executeRaw`
        INSERT INTO categories (id, parent_id, path, name, slug, description, sort_order, external_ai_allowed, created_by, updated_at)
        VALUES (${c.id}::uuid, ${c.parent?.id ?? null}::uuid, ${path}::ltree, ${c.name}, ${c.slug}, ${c.description},
                ${c.sortOrder}, ${c.externalAiAllowed}, ${c.createdBy}::uuid, now())`,
    );
    return (await this.findById(c.id))!;
  }

  async update(id: string, changes: CategoryChanges): Promise<void> {
    await mapUnique(() =>
      this.prisma.db.category.update({
        where: { id },
        data: {
          name: changes.name,
          slug: changes.slug,
          description: changes.description,
          sortOrder: changes.sortOrder,
          externalAiAllowed: changes.externalAiAllowed,
        },
        select: { id: true },
      }),
    );
  }

  async move(category: Category, newParent: Category | null): Promise<void> {
    const oldPath = pathOf(category);
    const prefix = newParent ? pathOf(newParent) : '';
    // Keep each row's tail from this category down; replace everything above it.
    await mapUnique(
      () => this.prisma.db.$executeRaw`
        UPDATE categories
        SET path = CASE WHEN ${prefix} = '' THEN subpath(path, nlevel(${oldPath}::ltree) - 1)
                        ELSE ${prefix}::ltree || subpath(path, nlevel(${oldPath}::ltree) - 1) END,
            parent_id = CASE WHEN id = ${category.id}::uuid THEN ${newParent?.id ?? null}::uuid ELSE parent_id END,
            updated_at = now()
        WHERE path <@ ${oldPath}::ltree`,
    );
  }

  async isEmpty(id: string): Promise<boolean> {
    const [children, topics] = await Promise.all([
      this.prisma.db.category.count({ where: { parentId: id } }),
      this.prisma.db.topic.count({ where: { categoryId: id } }),
    ]);
    return children + topics === 0;
  }

  async delete(id: string): Promise<void> {
    await this.prisma.db.category.delete({ where: { id }, select: { id: true } });
  }
}

const TOPIC = { id: true, categoryId: true, name: true, slug: true, summary: true, sortOrder: true } as const;

@Injectable()
export class PrismaTopicRepository implements TopicRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<Topic | null> {
    return this.prisma.db.topic.findUnique({ where: { id }, select: TOPIC });
  }

  listByCategory(categoryId: string): Promise<Topic[]> {
    return this.prisma.db.topic.findMany({ where: { categoryId }, select: TOPIC, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  }

  async create(topic: NewTopic): Promise<void> {
    await mapUnique(() => this.prisma.db.topic.create({ data: topic, select: { id: true } }));
  }

  async update(id: string, changes: Partial<Pick<Topic, 'name' | 'slug' | 'summary' | 'sortOrder'>>): Promise<void> {
    await mapUnique(() => this.prisma.db.topic.update({ where: { id }, data: changes, select: { id: true } }));
  }

  async hasSessions(id: string): Promise<boolean> {
    return (await this.prisma.db.classSession.count({ where: { topicId: id } })) > 0;
  }

  async delete(id: string): Promise<void> {
    await this.prisma.db.topic.delete({ where: { id }, select: { id: true } });
  }
}
