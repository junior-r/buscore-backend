export const ACCESS_TOKENS = Symbol('ACCESS_TOKENS');

export interface AccessTokenClaims {
  readonly userId: string;
  /** Refresh-token family: one per sign-in, so sign-out ends the access token too. */
  readonly sessionId: string;
}

export interface IssuedAccessToken {
  readonly token: string;
  readonly expiresAt: Date;
}

export interface AccessTokens {
  issue(claims: AccessTokenClaims): Promise<IssuedAccessToken>;
  /** Null when the signature, issuer, audience or expiry is wrong. */
  verify(token: string): Promise<AccessTokenClaims | null>;
}
