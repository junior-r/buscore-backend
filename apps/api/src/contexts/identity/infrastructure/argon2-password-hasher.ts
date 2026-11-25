import argon2 from 'argon2';
import type { PasswordHasher } from '../application/ports/password-hasher.port';

/** argon2id, m=64 MiB, t=3, p=1 (PROJECT_PROPOSAL §8.3). */
export const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 1 } as const;

export class Argon2PasswordHasher implements PasswordHasher {
  private dummyHash?: Promise<string>;

  hash(password: string): Promise<string> {
    return argon2.hash(password, ARGON2_OPTIONS);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  async verifyDummy(password: string): Promise<void> {
    this.dummyHash ??= argon2.hash('buscore-timing-equalizer', ARGON2_OPTIONS);
    await this.verify(await this.dummyHash, password);
  }
}
