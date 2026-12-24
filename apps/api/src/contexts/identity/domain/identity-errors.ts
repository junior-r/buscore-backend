import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';

abstract class IdentityError extends DomainError {}

const define = (code: string, kind: DomainErrorKind, message: string) =>
  class extends IdentityError {
    readonly code = code;
    readonly kind = kind;
    constructor() {
      super(message);
    }
  };

/** Same error for unknown email and wrong password, so sign-in does not reveal accounts. */
export class InvalidCredentials extends define('INVALID_CREDENTIALS', 'UNAUTHENTICATED', 'Invalid email or password') {}
export class AccountDisabled extends define('ACCOUNT_DISABLED', 'FORBIDDEN', 'This account is disabled') {}
export class SessionInvalid extends define('SESSION_INVALID', 'UNAUTHENTICATED', 'Session is invalid or expired') {}
export class RefreshTokenReused extends define(
  'REFRESH_TOKEN_REUSED',
  'UNAUTHENTICATED',
  'Refresh token was already used; all sessions of this device were signed out',
) {}
export class InviteInvalid extends define('INVITE_INVALID', 'NOT_FOUND', 'Invite is invalid or already used') {}
export class InviteExpired extends define('INVITE_EXPIRED', 'GONE', 'Invite has expired') {}
export class EmailAlreadyRegistered extends define('EMAIL_ALREADY_REGISTERED', 'CONFLICT', 'A user with this email already exists') {}
export class WeakPassword extends define('WEAK_PASSWORD', 'INVALID', 'Password must have between 12 and 128 characters') {}
export class InvalidGrant extends define('INVALID_GRANT', 'INVALID', 'A CATEGORY grant needs a categoryId; an ALL grant must not have one') {}
export class UnknownCategory extends define('UNKNOWN_CATEGORY', 'INVALID', 'A grant names a category that does not exist') {}
export class NotAllowed extends define('FORBIDDEN', 'FORBIDDEN', 'You are not allowed to do this') {}
export class UserNotFound extends define('USER_NOT_FOUND', 'NOT_FOUND', 'User not found') {}
export class OwnerAlreadyExists extends define('OWNER_ALREADY_EXISTS', 'CONFLICT', 'An owner account already exists') {}
export class DeployTokenNotFound extends define('DEPLOY_TOKEN_NOT_FOUND', 'NOT_FOUND', 'Deploy token not found') {}
/** Unknown, expired or reused challenge, unknown credential or a failed signature: one answer. */
export class PasskeyInvalid extends define('PASSKEY_INVALID', 'UNAUTHENTICATED', 'The passkey could not be verified') {}
export class PasskeyNotFound extends define('PASSKEY_NOT_FOUND', 'NOT_FOUND', 'Passkey not found') {}
export class PasskeyLimitReached extends define('PASSKEY_LIMIT_REACHED', 'CONFLICT', 'This account already has the maximum number of passkeys') {}
