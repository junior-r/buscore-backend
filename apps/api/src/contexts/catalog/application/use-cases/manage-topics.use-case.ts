import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import type { Principal } from '../../../identity/application';
import { CategoryNotFound, InvalidSlug, TopicNotEmpty, TopicNotFound } from '../../domain/catalog-errors';
import { slugify, type Category, type Topic } from '../../domain/category';
import { CATEGORY_REPOSITORY, TOPIC_REPOSITORY, type CategoryRepository, type TopicRepository } from '../ports/catalog.repository';
import { assertContentAccess, canReadContent } from './catalog-access';

export interface TopicInput {
  readonly name: string;
  readonly slug?: string;
  readonly summary?: string | null;
  readonly sortOrder?: number;
}

@Injectable()
export class ManageTopics {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(TOPIC_REPOSITORY) private readonly topics: TopicRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(actor: Principal, categoryId: string, input: TopicInput): Promise<Topic> {
    const now = this.clock.now();
    const category = await this.category(actor, categoryId, now);
    assertContentAccess(actor, 'create', category.ancestorIds, now);
    const topic: Topic = {
      id: this.ids.next(),
      categoryId,
      name: input.name.trim(),
      slug: this.slugFor(input.slug ?? input.name),
      summary: input.summary ?? null,
      sortOrder: input.sortOrder ?? 0,
    };
    await this.topics.create({ ...topic, createdBy: actor.userId });
    return topic;
  }

  async update(actor: Principal, topicId: string, input: Partial<TopicInput>): Promise<Topic> {
    const now = this.clock.now();
    const { category } = await this.topicIn(actor, topicId, now);
    assertContentAccess(actor, 'update', category.ancestorIds, now);
    await this.topics.update(topicId, {
      name: input.name?.trim(),
      slug: input.slug !== undefined ? this.slugFor(input.slug) : undefined,
      summary: input.summary,
      sortOrder: input.sortOrder,
    });
    return (await this.topics.findById(topicId))!;
  }

  async delete(actor: Principal, topicId: string): Promise<void> {
    const now = this.clock.now();
    const { category } = await this.topicIn(actor, topicId, now);
    assertContentAccess(actor, 'delete', category.ancestorIds, now);
    if (await this.topics.hasSessions(topicId)) throw new TopicNotEmpty();
    await this.topics.delete(topicId);
  }

  private async category(actor: Principal, id: string, now: Date): Promise<Category> {
    const category = await this.categories.findById(id);
    if (!category || !canReadContent(actor, category.ancestorIds, now)) throw new CategoryNotFound();
    return category;
  }

  private async topicIn(actor: Principal, topicId: string, now: Date): Promise<{ topic: Topic; category: Category }> {
    const topic = await this.topics.findById(topicId);
    const category = topic ? await this.categories.findById(topic.categoryId) : null;
    if (!topic || !category || !canReadContent(actor, category.ancestorIds, now)) throw new TopicNotFound();
    return { topic, category };
  }

  private slugFor(value: string): string {
    const slug = slugify(value);
    if (!slug) throw new InvalidSlug();
    return slug;
  }
}
