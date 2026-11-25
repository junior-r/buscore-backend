/**
 * Web session cookies (PROJECT_PROPOSAL §8.3). Access and refresh tokens are HttpOnly; the CSRF
 * token is readable by the web app, which echoes it in `X-CSRF-Token` (double submit).
 */
export const ACCESS_COOKIE = 'buscore_at';
export const REFRESH_COOKIE = 'buscore_rt';
export const CSRF_COOKIE = 'buscore_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Access cookie on `/`: it must reach `/api/*`, tus uploads on `/files/*` (tusd hook authenticates
 * from it) and, later, server components. The refresh cookie is only sent to the auth endpoints.
 */
export const ACCESS_COOKIE_PATH = '/';
/** Path used before 2026-11-23; cleared on sign-out so stale cookies do not linger. */
export const LEGACY_ACCESS_COOKIE_PATH = '/api';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

export const AUTH_COOKIE_SETTINGS = Symbol('AUTH_COOKIE_SETTINGS');

export interface AuthCookieSettings {
  /** `Secure` flag: true whenever the public URL is https (always in production). */
  readonly secure: boolean;
}
