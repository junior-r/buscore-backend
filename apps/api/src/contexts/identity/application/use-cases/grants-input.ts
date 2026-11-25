import type { CatalogQueries } from '../../../catalog/application/catalog-queries.port';
import { InvalidGrant, UnknownCategory } from '../../domain/identity-errors';
import { isGrantWellFormed, type AccessGrant } from '../../domain/access-grant';

/** Validates grants from a request and removes exact duplicates. */
export function checkedGrants(grants: readonly AccessGrant[]): AccessGrant[] {
  if (!grants.every(isGrantWellFormed)) throw new InvalidGrant();
  const seen = new Set<string>();
  return grants.filter((g) => {
    const key = `${g.scopeType}:${g.categoryId}:${g.level}:${g.expiresAt?.toISOString()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Category grants must point at existing categories (asked through the catalog's query port). */
export async function assertCategoriesExist(catalog: CatalogQueries, grants: readonly AccessGrant[]): Promise<void> {
  const ids = [...new Set(grants.flatMap((g) => (g.categoryId ? [g.categoryId] : [])))];
  if ((await catalog.missingCategories(ids)).length > 0) throw new UnknownCategory();
}
