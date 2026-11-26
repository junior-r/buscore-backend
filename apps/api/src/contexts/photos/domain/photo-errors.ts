import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';

const define = (code: string, kind: DomainErrorKind, message: string) =>
  class extends DomainError {
    readonly code = code;
    readonly kind = kind;
    constructor() {
      super(message);
    }
  };

export class UnsupportedPhoto extends define('UNSUPPORTED_PHOTO', 'INVALID', 'Only JPEG and WebP photos up to 5 MB') {}
export class PhotoForbidden extends define('FORBIDDEN', 'FORBIDDEN', 'You cannot analyze photos here') {}
export class PhotoTopicNotFound extends define('TOPIC_NOT_FOUND', 'NOT_FOUND', 'Topic not found') {}
