export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/** Length-based policy (NIST SP 800-63B): no composition rules. Counts Unicode code points. */
export function isAcceptablePassword(password: string): boolean {
  const length = [...password].length;
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH && password.trim().length > 0;
}

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
