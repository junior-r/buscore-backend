export const SECURE_TOKENS = Symbol('SECURE_TOKENS');

/** Opaque random tokens (refresh tokens, invite links). Only the hash is ever stored. */
export interface SecureTokens {
  generate(): { readonly token: string; readonly hash: string };
  hash(token: string): string;
}
