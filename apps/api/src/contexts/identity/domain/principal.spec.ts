import { describe, expect, it } from 'vitest';
import { principalOf } from '../../../../test/support/identity-fakes';
import type { AccessGrant } from './access-grant';
import { accessScope } from './principal';

const now = new Date('2026-11-22T12:00:00Z');
const cat = (categoryId: string, level: AccessGrant['level'], expiresAt: Date | null = null): AccessGrant => ({
  scopeType: 'CATEGORY',
  categoryId,
  level,
  expiresAt,
});

describe('accessScope', () => {
  it('OWNER and ADMIN act everywhere without grants', () => {
    expect(accessScope(principalOf(['OWNER']), 'content:write', now)).toEqual({ kind: 'ALL' });
    expect(accessScope(principalOf(['ADMIN']), 'audio:upload', now)).toEqual({ kind: 'ALL' });
  });

  it('a STUDENT reads and studies only granted categories', () => {
    const student = principalOf(['STUDENT'], [cat('c-power', 'STUDY'), cat('c-vrm', 'READ')]);
    expect(accessScope(student, 'content:read', now)).toEqual({ kind: 'CATEGORIES', categoryIds: ['c-power', 'c-vrm'] });
    expect(accessScope(student, 'study:use', now)).toEqual({ kind: 'CATEGORIES', categoryIds: ['c-power'] });
  });

  it('a grant level never exceeds the role: STUDENT with CONTRIBUTE still cannot upload', () => {
    const student = principalOf(['STUDENT'], [cat('c-power', 'CONTRIBUTE')]);
    expect(accessScope(student, 'audio:upload', now)).toEqual({ kind: 'NONE' });
  });

  it('ignores expired grants and honours ALL grants', () => {
    const expired = principalOf(['STUDENT'], [cat('c-power', 'STUDY', new Date('2026-11-01T00:00:00Z'))]);
    expect(accessScope(expired, 'content:read', now)).toEqual({ kind: 'NONE' });
    const all = principalOf(['GUEST'], [{ scopeType: 'ALL', categoryId: null, level: 'READ', expiresAt: null }]);
    expect(accessScope(all, 'content:read', now)).toEqual({ kind: 'ALL' });
  });
});
