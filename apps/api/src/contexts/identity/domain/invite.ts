import type { AccessGrant } from './access-grant';
import type { RoleKey } from './role';

export interface InviteRecord {
  readonly id: string;
  readonly email: string;
  readonly roleKey: RoleKey;
  readonly grants: readonly AccessGrant[];
  readonly expiresAt: Date;
  readonly acceptedAt: Date | null;
  readonly createdBy: string;
}

export type InviteState = 'USABLE' | 'ACCEPTED' | 'EXPIRED';

export function inviteState(invite: InviteRecord, now: Date): InviteState {
  if (invite.acceptedAt !== null) return 'ACCEPTED';
  if (invite.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'USABLE';
}
