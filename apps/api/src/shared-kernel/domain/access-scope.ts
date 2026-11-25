/**
 * Where a category-scoped permission applies (computed by identity from roles + grants).
 * CATEGORIES means "these categories and everything below them". SQL filters, SSE and CASL checks
 * all use the same answer.
 */
export type AccessScope =
  | { readonly kind: 'ALL' }
  | { readonly kind: 'CATEGORIES'; readonly categoryIds: readonly string[] }
  | { readonly kind: 'NONE' };
