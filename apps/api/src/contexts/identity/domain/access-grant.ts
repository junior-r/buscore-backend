import type { CategoryScopedPermission } from './permission';

export const GRANT_SCOPES = ['ALL', 'CATEGORY'] as const;
export type GrantScope = (typeof GRANT_SCOPES)[number];

export const GRANT_LEVELS = ['READ', 'STUDY', 'CONTRIBUTE'] as const;
export type GrantLevel = (typeof GRANT_LEVELS)[number];

/** Where a user may act. A CATEGORY grant covers the whole subtree under `categoryId`. */
export interface AccessGrant {
  readonly scopeType: GrantScope;
  readonly categoryId: string | null;
  readonly level: GrantLevel;
  readonly expiresAt: Date | null;
}

/** What each grant level unlocks inside its scope. Levels are cumulative. */
export const LEVEL_PERMISSIONS: Record<GrantLevel, readonly CategoryScopedPermission[]> = {
  READ: ['content:read'],
  STUDY: ['content:read', 'study:use', 'voice:use'],
  CONTRIBUTE: ['content:read', 'study:use', 'voice:use', 'content:write', 'audio:upload'],
};

export const isGrantActive = (grant: AccessGrant, now: Date): boolean =>
  grant.expiresAt === null || grant.expiresAt.getTime() > now.getTime();

/** A CATEGORY grant must name a category; an ALL grant must not. */
export const isGrantWellFormed = (grant: AccessGrant): boolean =>
  grant.scopeType === 'ALL' ? grant.categoryId === null : grant.categoryId !== null;
