export const USER_STATUSES = ['ACTIVE', 'DISABLED', 'PENDING'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** Credentials view of a user, used only by sign-in. */
export interface UserCredentials {
  readonly id: string;
  readonly status: UserStatus;
  readonly passwordHash: string;
}
