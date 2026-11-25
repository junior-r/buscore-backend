/** A category in the tree. `ancestorIds` runs root → this category (inclusive). */
export interface Category {
  readonly id: string;
  readonly parentId: string | null;
  readonly ancestorIds: readonly string[];
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly sortOrder: number;
  /** null = inherit from the parent. */
  readonly externalAiAllowed: boolean | null;
}

export interface Topic {
  readonly id: string;
  readonly categoryId: string;
  readonly name: string;
  readonly slug: string;
  readonly summary: string | null;
  readonly sortOrder: number;
}

/** Deep trees are hard to browse; 8 levels covers board → stage → component families. */
export const MAX_CATEGORY_DEPTH = 8;

/** "Etapas de Potencia / VRM" → "etapas-de-potencia-vrm". */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

/** ltree label of a category: its id without dashes (stable across renames). */
export const pathLabel = (id: string): string => id.replaceAll('-', '');

export const labelToId = (label: string): string =>
  `${label.slice(0, 8)}-${label.slice(8, 12)}-${label.slice(12, 16)}-${label.slice(16, 20)}-${label.slice(20)}`;

/** A category cannot move under itself or one of its descendants. */
export function isValidMove(category: Category, newParent: Category | null): boolean {
  if (!newParent) return true;
  return !newParent.ancestorIds.includes(category.id);
}

/**
 * Whether transcript text of this category may go to external AI (§5.15): the nearest explicit
 * setting on the way to the root wins; with none, it is allowed.
 */
export function effectiveExternalAi(chain: readonly Pick<Category, 'externalAiAllowed'>[]): boolean {
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const value = chain[i]!.externalAiAllowed;
    if (value !== null) return value;
  }
  return true;
}
