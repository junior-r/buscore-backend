import { describe, expect, it } from 'vitest';
import { principalOf } from '../../../../../test/support/identity-fakes';
import { asSubject, buildAbility } from './ability';

const now = new Date('2026-11-22T12:00:00Z');
const content = (...categoryAncestorIds: string[]) => asSubject('Content', { categoryAncestorIds });

describe('buildAbility (CASL)', () => {
  it('OWNER can do everything', () => {
    const ability = buildAbility(principalOf(['OWNER']), now);
    expect(ability.can('delete', content('anything'))).toBe(true);
    expect(ability.can('update', asSubject('User', { id: 'x', roles: ['ADMIN'] }))).toBe(true);
    expect(ability.can('create', asSubject('Invite', { roleKey: 'ADMIN' }))).toBe(true);
  });

  it('a category grant covers its whole subtree, and nothing outside it', () => {
    const student = principalOf(['STUDENT'], [{ scopeType: 'CATEGORY', categoryId: 'power', level: 'STUDY', expiresAt: null }]);
    const ability = buildAbility(student, now);
    expect(ability.can('read', content('vrm', 'power', 'root'))).toBe(true);
    expect(ability.can('use', asSubject('Study', { categoryAncestorIds: ['power'] }))).toBe(true);
    expect(ability.can('read', content('audio', 'root'))).toBe(false);
    expect(ability.can('update', content('power'))).toBe(false);
    expect(ability.can('create', asSubject('AudioUpload', { categoryAncestorIds: ['power'] }))).toBe(false);
  });

  it('a STUDENT without grants sees no content but may download the APK', () => {
    const ability = buildAbility(principalOf(['STUDENT']), now);
    expect(ability.can('read', content('power'))).toBe(false);
    expect(ability.can('read', 'ApkRelease')).toBe(true);
    expect(ability.can('create', 'Invite')).toBe(false);
    expect(ability.can('update', 'User')).toBe(false);
  });

  it('ADMIN manages students but never admins or the owner, and cannot invite admins', () => {
    const ability = buildAbility(principalOf(['ADMIN']), now);
    expect(ability.can('update', asSubject('User', { id: 's', roles: ['STUDENT'] }))).toBe(true);
    expect(ability.can('update', asSubject('User', { id: 'a', roles: ['ADMIN'] }))).toBe(false);
    expect(ability.can('update', asSubject('User', { id: 'o', roles: ['OWNER'] }))).toBe(false);
    expect(ability.can('create', asSubject('Invite', { roleKey: 'STUDENT' }))).toBe(true);
    expect(ability.can('create', asSubject('Invite', { roleKey: 'ADMIN' }))).toBe(false);
    expect(ability.can('read', content('anything'))).toBe(true);
  });
});
