export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  /** Spends the same time as `verify` for unknown accounts, so timing does not reveal them. */
  verifyDummy(password: string): Promise<void>;
}
