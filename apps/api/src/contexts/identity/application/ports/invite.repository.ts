import type { InviteRecord } from '../../domain/invite';

export const INVITE_REPOSITORY = Symbol('INVITE_REPOSITORY');

export interface NewInvite extends Omit<InviteRecord, 'acceptedAt'> {
  readonly tokenHash: string;
}

export interface InviteRepository {
  create(invite: NewInvite): Promise<void>;
  findByHash(tokenHash: string): Promise<InviteRecord | null>;
  /** Single use: true only for the first caller. */
  markAccepted(inviteId: string, at: Date): Promise<boolean>;
}
