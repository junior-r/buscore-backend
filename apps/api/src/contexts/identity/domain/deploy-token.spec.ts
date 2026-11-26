import { describe, expect, it } from 'vitest';
import { buildAbility } from '../application/authorization/ability';
import { deployPrincipal } from './deploy-token';
import type { Principal } from './principal';

const owner: Principal = {
  userId: '0193c0de-0000-7000-8000-000000000001',
  email: 'owner@example.test',
  displayName: 'Owner',
  roles: ['OWNER'],
  permissions: ['content:read', 'content:write', 'apk:publish', 'apk:download', 'users:manage', 'system:read'],
  grants: [],
};

describe('deploy token principal', () => {
  it('can publish APKs and nothing else, even when the creator is the owner', () => {
    const p = deployPrincipal(owner, { name: 'github-actions', scopes: ['apk:publish'] });
    const ability = buildAbility(p, new Date());
    expect(p.roles).toEqual([]);
    expect(p.permissions).toEqual(['apk:publish']);
    expect(ability.can('create', 'ApkRelease')).toBe(true);
    expect(ability.can('read', 'ApkRelease')).toBe(false);
    expect(ability.can('read', 'Content')).toBe(false);
    expect(ability.can('create', 'Invite')).toBe(false);
  });

  it('loses the scope when the creator no longer has it', () => {
    const p = deployPrincipal({ ...owner, permissions: ['content:read'] }, { name: 'ci', scopes: ['apk:publish'] });
    expect(buildAbility(p, new Date()).can('create', 'ApkRelease')).toBe(false);
  });
});
