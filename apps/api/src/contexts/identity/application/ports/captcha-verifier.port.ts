export const CAPTCHA_VERIFIER = Symbol('CAPTCHA_VERIFIER');

/** Human check on public auth forms (Cloudflare Turnstile). */
export interface CaptchaVerifier {
  /** Public site key for the web widget; null when the check is disabled (no secret configured). */
  readonly siteKey: string | null;
  /** true when the token is valid or the check is disabled. Fails closed on any provider error. */
  verify(token: string | undefined, remoteIp: string | undefined): Promise<boolean>;
}
