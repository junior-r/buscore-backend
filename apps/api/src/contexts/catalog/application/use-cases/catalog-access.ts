import { asSubject, buildAbility, type Action, type Principal } from '../../../identity/application';
import { CatalogForbidden, RootCategoryForbidden } from '../../domain/catalog-errors';

/**
 * Content rules live in identity's CASL ability; the catalog only says where an item is.
 * `ancestorIds = []` means "at the root": only principals with an unscoped rule pass.
 */
export function assertContentAccess(principal: Principal, action: Action, ancestorIds: readonly string[], now: Date): void {
  const ability = buildAbility(principal, now);
  if (!ability.can(action, asSubject('Content', { categoryAncestorIds: [...ancestorIds] }))) throw new CatalogForbidden();
}

export function canReadContent(principal: Principal, ancestorIds: readonly string[], now: Date): boolean {
  return buildAbility(principal, now).can('read', asSubject('Content', { categoryAncestorIds: [...ancestorIds] }));
}

/** Top-level categories are the owner's and admins' (decision: scoped writers work inside their grant). */
export const canManageRoot = (principal: Pick<Principal, 'roles'>): boolean => principal.roles.some((r) => r === 'OWNER' || r === 'ADMIN');

export function assertCanManageRoot(principal: Pick<Principal, 'roles'>): void {
  if (!canManageRoot(principal)) throw new RootCategoryForbidden();
}
