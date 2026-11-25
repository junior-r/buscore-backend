import type { Category, Topic } from '../../domain/category';

export const CATEGORY_REPOSITORY = Symbol('CATEGORY_REPOSITORY');
export const TOPIC_REPOSITORY = Symbol('TOPIC_REPOSITORY');

export interface NewCategory {
  readonly id: string;
  readonly parent: Category | null;
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly sortOrder: number;
  readonly externalAiAllowed: boolean | null;
  readonly createdBy: string;
}

export interface CategoryChanges {
  readonly name?: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly sortOrder?: number;
  readonly externalAiAllowed?: boolean | null;
}

export interface CategoryRepository {
  findById(id: string): Promise<Category | null>;
  /** Whole tree, ordered by depth then sort order. Small (hundreds of rows at most). */
  listAll(): Promise<Category[]>;
  /** Max depth below `id` (0 = leaf), to check moves against MAX_CATEGORY_DEPTH. */
  subtreeHeight(id: string): Promise<number>;
  create(category: NewCategory): Promise<Category>;
  update(id: string, changes: CategoryChanges): Promise<void>;
  /** Re-parents the category and rewrites the paths of its whole subtree. */
  move(category: Category, newParent: Category | null): Promise<void>;
  isEmpty(id: string): Promise<boolean>;
  delete(id: string): Promise<void>;
}

export interface NewTopic extends Topic {
  readonly createdBy: string;
}

export interface TopicRepository {
  findById(id: string): Promise<Topic | null>;
  listByCategory(categoryId: string): Promise<Topic[]>;
  create(topic: NewTopic): Promise<void>;
  update(id: string, changes: Partial<Pick<Topic, 'name' | 'slug' | 'summary' | 'sortOrder'>>): Promise<void>;
  hasSessions(id: string): Promise<boolean>;
  delete(id: string): Promise<void>;
}
