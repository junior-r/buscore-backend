import type { DeployToken } from '../../domain/deploy-token';

export const DEPLOY_TOKEN_REPOSITORY = Symbol('DEPLOY_TOKEN_REPOSITORY');

export interface DeployTokenRepository {
  create(token: Omit<DeployToken, 'lastUsedAt' | 'revokedAt'> & { readonly tokenHash: string }): Promise<void>;
  list(): Promise<DeployToken[]>;
  /** Active (not revoked) token by hash. */
  findActiveByHash(tokenHash: string): Promise<DeployToken | null>;
  /** Sets revoked_at if not yet revoked. Returns false when there is no such token. */
  revoke(id: string, at: Date): Promise<boolean>;
  touch(id: string, at: Date): Promise<void>;
}
