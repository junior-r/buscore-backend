import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../../shared-kernel/application/unit-of-work.port';
import type { Principal } from '../../../identity/application';
import { CategoryNotEmpty, CategoryNotFound, InvalidMove, InvalidSlug, TooDeep } from '../../domain/catalog-errors';
import { isValidMove, MAX_CATEGORY_DEPTH, slugify, type Category } from '../../domain/category';
import { CATEGORY_REPOSITORY, type CategoryRepository } from '../ports/catalog.repository';
import { assertCanManageRoot, assertContentAccess, canReadContent } from './catalog-access';

export interface CreateCategoryInput {
  readonly name: string;
  readonly slug?: string;
  readonly parentId?: string | null;
  readonly description?: string | null;
  readonly sortOrder?: number;
  readonly externalAiAllowed?: boolean | null;
}

export interface UpdateCategoryInput {
  readonly name?: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly sortOrder?: number;
  readonly externalAiAllowed?: boolean | null;
  /** Move: a category id, or null for the root. Omit to keep the parent. */
  readonly parentId?: string | null;
}

/** Create, change, move and delete categories. Writes need `content:write` where the item is. */
@Injectable()
export class ManageCategories {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(actor: Principal, input: CreateCategoryInput): Promise<Category> {
    const now = this.clock.now();
    const parent = input.parentId ? await this.visible(actor, input.parentId, now) : null;
    if (!parent) assertCanManageRoot(actor);
    assertContentAccess(actor, 'create', parent?.ancestorIds ?? [], now);
    if (parent && parent.ancestorIds.length >= MAX_CATEGORY_DEPTH) throw new TooDeep();
    return this.categories.create({
      id: this.ids.next(),
      parent,
      name: input.name.trim(),
      slug: this.slugFor(input.slug ?? input.name),
      description: input.description ?? null,
      sortOrder: input.sortOrder ?? 0,
      externalAiAllowed: input.externalAiAllowed ?? null,
      createdBy: actor.userId,
    });
  }

  async update(actor: Principal, id: string, input: UpdateCategoryInput): Promise<Category> {
    const now = this.clock.now();
    const category = await this.visible(actor, id, now);
    assertContentAccess(actor, 'update', category.ancestorIds, now);

    await this.uow.run(async () => {
      if (input.parentId !== undefined && input.parentId !== category.parentId) {
        const newParent = input.parentId ? await this.visible(actor, input.parentId, now) : null;
        if (!newParent) assertCanManageRoot(actor);
        assertContentAccess(actor, 'create', newParent?.ancestorIds ?? [], now);
        if (!isValidMove(category, newParent)) throw new InvalidMove();
        const height = await this.categories.subtreeHeight(category.id);
        if ((newParent?.ancestorIds.length ?? 0) + 1 + height > MAX_CATEGORY_DEPTH) throw new TooDeep();
        await this.categories.move(category, newParent);
      }
      await this.categories.update(id, {
        name: input.name?.trim(),
        slug: input.slug !== undefined ? this.slugFor(input.slug) : undefined,
        description: input.description,
        sortOrder: input.sortOrder,
        externalAiAllowed: input.externalAiAllowed,
      });
    });
    return (await this.categories.findById(id))!;
  }

  async delete(actor: Principal, id: string): Promise<void> {
    const now = this.clock.now();
    const category = await this.visible(actor, id, now);
    assertContentAccess(actor, 'delete', category.ancestorIds, now);
    if (!(await this.categories.isEmpty(id))) throw new CategoryNotEmpty();
    await this.categories.delete(id);
  }

  private async visible(actor: Principal, id: string, now: Date): Promise<Category> {
    const category = await this.categories.findById(id);
    if (!category || !canReadContent(actor, category.ancestorIds, now)) throw new CategoryNotFound();
    return category;
  }

  private slugFor(value: string): string {
    const slug = slugify(value);
    if (!slug) throw new InvalidSlug();
    return slug;
  }
}
