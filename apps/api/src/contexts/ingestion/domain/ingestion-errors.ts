import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';
import type { AudioJobState } from './audio-job-state';

const define = (code: string, kind: DomainErrorKind, message: string) =>
  class extends DomainError {
    readonly code = code;
    readonly kind = kind;
    constructor() {
      super(message);
    }
  };

export class AudioJobNotFound extends define('AUDIO_JOB_NOT_FOUND', 'NOT_FOUND', 'Audio job not found') {}
export class AudioJobNotRetryable extends define('AUDIO_JOB_NOT_RETRYABLE', 'CONFLICT', 'Only failed jobs can be retried') {}
export class IngestionForbidden extends define('FORBIDDEN', 'FORBIDDEN', 'You are not allowed to do this') {}

/** A bug, not a user error: the code tried a transition the table does not allow. */
export class IllegalTransition extends Error {
  constructor(from: AudioJobState, to: AudioJobState) {
    super(`Illegal AudioJob transition ${from} → ${to}`);
    this.name = 'IllegalTransition';
  }
}
