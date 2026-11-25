export const IDENTITY_SETTINGS = Symbol('IDENTITY_SETTINGS');

export interface IdentitySettings {
  readonly refreshTokenTtlDays: number;
  readonly inviteTtlHours: number;
  /** Base for invite links, e.g. https://buscore.juniorz.dev */
  readonly publicBaseUrl: string;
}
