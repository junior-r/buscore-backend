import { createHash, randomBytes } from 'node:crypto';
import type { SecureTokens } from '../application/ports/secure-tokens.port';

/** 256-bit random tokens, base64url; stored as hex SHA-256 (fast hash is fine for high-entropy tokens). */
export class Sha256SecureTokens implements SecureTokens {
  generate(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hash(token) };
  }

  hash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }
}
