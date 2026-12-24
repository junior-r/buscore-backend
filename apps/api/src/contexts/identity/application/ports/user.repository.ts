import type { AccessGrant } from '../../domain/access-grant';
import type { Principal } from '../../domain/principal';
import type { RoleKey } from '../../domain/role';
import type { UserCredentials, UserStatus } from '../../domain/user';

export const USER_REPOSITORY = Symbol('USER_REPOSITORY');

export interface NewUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: RoleKey;
  readonly grants: readonly AccessGrant[];
  readonly grantedBy: string | null;
}

export interface UserSummary {
  readonly id: string;
  readonly status: UserStatus;
  readonly roles: readonly RoleKey[];
}

export interface UserRepository {
  findCredentialsByEmail(email: string): Promise<UserCredentials | null>;
  findCredentialsById(userId: string): Promise<UserCredentials | null>;
  findSummary(userId: string): Promise<UserSummary | null>;
  /** Roles, permissions and grants of an ACTIVE user; null if missing or not active. */
  findActivePrincipal(userId: string): Promise<Principal | null>;
  emailExists(email: string): Promise<boolean>;
  ownerExists(): Promise<boolean>;
  create(user: NewUser): Promise<void>;
  recordLogin(userId: string, at: Date): Promise<void>;
  replaceGrants(userId: string, grants: readonly AccessGrant[], grantedBy: string): Promise<void>;
}
