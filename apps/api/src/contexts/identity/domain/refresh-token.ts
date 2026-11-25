/** A stored refresh token. The raw value is never stored, only its SHA-256. */
export interface RefreshTokenRecord {
  readonly id: string;
  readonly userId: string;
  readonly familyId: string;
  readonly deviceLabel: string | null;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

export type RefreshTokenState = 'VALID' | 'EXPIRED' | 'REUSED';

/**
 * A revoked token presented again is a replay (it was rotated or the family was signed out):
 * the caller must revoke the whole family. Revocation is checked before expiry on purpose.
 */
export function refreshTokenState(token: RefreshTokenRecord, now: Date): RefreshTokenState {
  if (token.revokedAt !== null) return 'REUSED';
  if (token.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'VALID';
}
