import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import type { Principal } from '../../../identity/application';
import { CategoryNotFound } from '../../domain/catalog-errors';
import type { Category, Topic } from '../../domain/category';
import { CATEGORY_REPOSITORY, TOPIC_REPOSITORY, type CategoryRepository, type TopicRepository } from '../ports/catalog.repository';
import { canReadContent } from './catalog-access';

/** Read side. Users see only categories inside their grants (search and lists use the same rule). */
@Injectable()
export class ListCatalog {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(TOPIC_REPOSITORY) private readonly topics: TopicRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async categoriesFor(principal: Principal): Promise<Category[]> {
    const now = this.clock.now();
    return (await this.categories.listAll()).filter((c) => canReadContent(principal, c.ancestorIds, now));
  }

  async topicsOf(principal: Principal, categoryId: string): Promise<Topic[]> {
    const category = await this.categories.findById(categoryId);
    // Not found and not allowed look the same, so ids of hidden categories are not confirmed.
    if (!category || !canReadContent(principal, category.ancestorIds, this.clock.now())) throw new CategoryNotFound();
    return this.topics.listByCategory(categoryId);
  }
}
