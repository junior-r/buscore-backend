import type { RefreshTokenRecord } from '../../domain/refresh-token';

export const REFRESH_TOKEN_REPOSITORY = Symbol('REFRESH_TOKEN_REPOSITORY');

export interface NewRefreshToken extends Omit<RefreshTokenRecord, 'revokedAt'> {
  readonly tokenHash: string;
}

export interface RefreshTokenRepository {
  create(token: NewRefreshToken): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  /**
   * Marks `currentId` revoked and replaced by `next.id`, only if it is still unrevoked, then
   * stores `next`. Returns false when another request rotated it first (a replay).
   */
  rotate(currentId: string, next: NewRefreshToken, at: Date): Promise<boolean>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
  isFamilyActive(familyId: string, now: Date): Promise<boolean>;
}
