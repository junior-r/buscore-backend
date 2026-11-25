/**
 * What kind of failure a domain error is. Presentation maps each kind to an HTTP status, so the
 * domain never knows about HTTP.
 */
export type DomainErrorKind =
  | 'INVALID'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'GONE'
  | 'UNAVAILABLE';

/** Base class for expected business errors. Presentation maps `code` to an HTTP problem type. */
export abstract class DomainError extends Error {
  abstract readonly code: string;
  abstract readonly kind: DomainErrorKind;

  protected constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
