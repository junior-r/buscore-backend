import { describe, expect, it } from 'vitest';
import type { Principal } from '../../../identity/application';
import { assertCanManageRoot, assertContentAccess, canManageRoot } from './catalog-access';

const now = new Date('2026-11-26T00:00:00Z');
const principal = (roles: Principal['roles'], grants: Principal['grants'] = []): Principal => ({
  userId: 'u',
  email: 'u@example.test',
  displayName: 'U',
  roles,
  permissions: ['content:read', 'content:write', 'audio:upload'],
  grants,
});

describe('catalog access', () => {
  it('only the owner and admins manage top-level categories', () => {
    expect(canManageRoot(principal(['OWNER']))).toBe(true);
    expect(canManageRoot(principal(['ADMIN']))).toBe(true);
    const contributorEverywhere = principal(['STUDENT'], [{ scopeType: 'ALL', categoryId: null, level: 'CONTRIBUTE', expiresAt: null }]);
    expect(canManageRoot(contributorEverywhere)).toBe(false);
    expect(() => assertCanManageRoot(contributorEverywhere)).toThrow(expect.objectContaining({ code: 'ROOT_CATEGORY_FORBIDDEN' }));
  });

  it('a scoped contributor writes only inside the granted subtree', () => {
    const scoped = principal(['STUDENT'], [{ scopeType: 'CATEGORY', categoryId: 'c1', level: 'CONTRIBUTE', expiresAt: null }]);
    expect(() => assertContentAccess(scoped, 'create', ['c1', 'c2'], now)).not.toThrow();
    expect(() => assertContentAccess(scoped, 'create', ['c9'], now)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });
});
