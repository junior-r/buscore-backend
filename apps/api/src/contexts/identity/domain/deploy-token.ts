import type { Permission } from './permission';
import type { Principal } from './principal';

/** What a deploy token may do. Only APK publishing today (CI release job). */
export const DEPLOY_TOKEN_SCOPES = ['apk:publish'] as const satisfies readonly Permission[];
export type DeployTokenScope = (typeof DEPLOY_TOKEN_SCOPES)[number];

/** Visible prefix so a leaked token is recognizable (secret scanners, logs) and lists can name it. */
export const DEPLOY_TOKEN_PREFIX = 'bcdeploy_';

export interface DeployToken {
  readonly id: string;
  readonly name: string;
  /** `bcdeploy_` + first characters, for lists. Never the full token. */
  readonly prefix: string;
  readonly scopes: readonly DeployTokenScope[];
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
}

/**
 * A deploy token acts as its creator, narrowed to its scopes: no roles, no category grants. If the
 * creator loses a permission (or is disabled), the token loses it too.
 */
export function deployPrincipal(creator: Principal, token: Pick<DeployToken, 'name' | 'scopes'>): Principal {
  return {
    userId: creator.userId,
    email: creator.email,
    displayName: `${creator.displayName} (deploy: ${token.name})`,
    roles: [],
    permissions: creator.permissions.filter((p) => (token.scopes as readonly string[]).includes(p)),
    grants: [],
  };
}
