import { randomBytes } from 'node:crypto';
import type { CookieOptions, Response } from 'express';
import {
  ACCESS_COOKIE,
  ACCESS_COOKIE_PATH,
  CSRF_COOKIE,
  LEGACY_ACCESS_COOKIE_PATH,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  type AuthCookieSettings,
} from '../../../platform/auth-guards/auth-cookies';
import type { IssuedSession } from '../application/use-cases/session-issuer';

const base = (settings: AuthCookieSettings): CookieOptions => ({ secure: settings.secure, sameSite: 'lax' });

/** Sets the web session: HttpOnly access + refresh cookies and a readable CSRF cookie. */
export function setSessionCookies(res: Response, session: IssuedSession, settings: AuthCookieSettings): void {
  const now = Date.now();
  const refreshMaxAge = session.refreshTokenExpiresAt.getTime() - now;
  res.cookie(ACCESS_COOKIE, session.accessToken, {
    ...base(settings),
    httpOnly: true,
    path: ACCESS_COOKIE_PATH,
    maxAge: session.accessTokenExpiresAt.getTime() - now,
  });
  res.cookie(REFRESH_COOKIE, session.refreshToken, { ...base(settings), httpOnly: true, path: REFRESH_COOKIE_PATH, maxAge: refreshMaxAge });
  res.cookie(CSRF_COOKIE, randomBytes(32).toString('base64url'), { ...base(settings), httpOnly: false, path: '/', maxAge: refreshMaxAge });
}

export function clearSessionCookies(res: Response, settings: AuthCookieSettings): void {
  res.clearCookie(ACCESS_COOKIE, { ...base(settings), httpOnly: true, path: ACCESS_COOKIE_PATH });
  res.clearCookie(ACCESS_COOKIE, { ...base(settings), httpOnly: true, path: LEGACY_ACCESS_COOKIE_PATH });
  res.clearCookie(REFRESH_COOKIE, { ...base(settings), httpOnly: true, path: REFRESH_COOKIE_PATH });
  res.clearCookie(CSRF_COOKIE, { ...base(settings), path: '/' });
}
