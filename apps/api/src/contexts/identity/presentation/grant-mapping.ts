import type { AccessGrant } from '../domain/access-grant';

type GrantJson = { scopeType: AccessGrant['scopeType']; categoryId: string | null; level: AccessGrant['level']; expiresAt: string | null };

export const grantFromJson = (g: GrantJson): AccessGrant => ({
  ...g,
  expiresAt: g.expiresAt === null ? null : new Date(g.expiresAt),
});

export const grantToJson = (g: AccessGrant): GrantJson => ({ ...g, expiresAt: g.expiresAt?.toISOString() ?? null });
