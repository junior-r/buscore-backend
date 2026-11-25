import { Prisma } from '../../../generated/prisma/client';
import type { AccessScope } from '../../domain/access-scope';

/**
 * SQL predicate "the category path `pathColumn` is inside the scope" (RBAC inside SQL,
 * PROJECT_PROPOSAL §8.3). A grant on a category covers its subtree: `path <@ granted.path`.
 * Read-side helper shared by list/search adapters; the categories table belongs to catalog.
 */
export function categoryScopeSql(pathColumn: Prisma.Sql, scope: AccessScope): Prisma.Sql {
  switch (scope.kind) {
    case 'ALL':
      return Prisma.sql`TRUE`;
    case 'NONE':
      return Prisma.sql`FALSE`;
    case 'CATEGORIES':
      return Prisma.sql`${pathColumn} <@ ANY (ARRAY(SELECT g.path FROM categories g WHERE g.id = ANY (${[...scope.categoryIds]}::uuid[])))`;
  }
}
