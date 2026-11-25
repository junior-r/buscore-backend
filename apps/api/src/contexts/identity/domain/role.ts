export const ROLE_KEYS = ['OWNER', 'ADMIN', 'STUDENT', 'GUEST'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const isRoleKey = (value: string): value is RoleKey => (ROLE_KEYS as readonly string[]).includes(value);

/** Roles whose category permissions apply everywhere, without access grants. */
export const GLOBAL_SCOPE_ROLES: readonly RoleKey[] = ['OWNER', 'ADMIN'];

/** Who may invite whom. Nobody invites an OWNER; only the OWNER invites an ADMIN. */
export function canInviteRole(inviterRoles: readonly RoleKey[], invited: RoleKey): boolean {
  if (invited === 'OWNER') return false;
  if (invited === 'ADMIN') return inviterRoles.includes('OWNER');
  return inviterRoles.includes('OWNER') || inviterRoles.includes('ADMIN');
}
