import { isGrantActive, LEVEL_PERMISSIONS, type AccessGrant } from './access-grant';
import type { CategoryScopedPermission, Permission } from './permission';
import type { AccessScope } from '../../../shared-kernel/domain/access-scope';
import { GLOBAL_SCOPE_ROLES, type RoleKey } from './role';

/** The authenticated user as authorization sees it: roles (what) and grants (where). */
export interface Principal {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly roles: readonly RoleKey[];
  readonly permissions: readonly Permission[];
  readonly grants: readonly AccessGrant[];
}

export type { AccessScope };

export const isOwner = (p: Pick<Principal, 'roles'>): boolean => p.roles.includes('OWNER');

export function accessScope(principal: Principal, permission: CategoryScopedPermission, now: Date): AccessScope {
  if (!principal.permissions.includes(permission)) return { kind: 'NONE' };
  if (principal.roles.some((r) => GLOBAL_SCOPE_ROLES.includes(r))) return { kind: 'ALL' };

  const categoryIds = new Set<string>();
  for (const grant of principal.grants) {
    if (!isGrantActive(grant, now) || !LEVEL_PERMISSIONS[grant.level].includes(permission)) continue;
    if (grant.scopeType === 'ALL') return { kind: 'ALL' };
    if (grant.categoryId) categoryIds.add(grant.categoryId);
  }
  return categoryIds.size > 0 ? { kind: 'CATEGORIES', categoryIds: [...categoryIds] } : { kind: 'NONE' };
}
