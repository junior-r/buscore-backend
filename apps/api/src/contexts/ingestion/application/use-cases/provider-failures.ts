import { Inject, Injectable, Logger } from '@nestjs/common';
import { ProviderCircuit, TranscriptionProviderError } from '../../../transcription/application';
import { hasAttemptsLeft, WAIT_REASONS, type AudioJob } from '../../domain/audio-job';
import { INGESTION_SETTINGS, type IngestionSettings } from '../ingestion.settings';
import { JobTransitions } from '../job-transitions';

/**
 * Turns a classified provider error into the AudioJob transition of PROJECT_PROPOSAL §6.6.
 * Outages and config problems park the job in WAITING_TRANSCRIPTION_API (resumed automatically);
 * only rejected input fails permanently.
 */
@Injectable()
export class ProviderFailures {
  private readonly log = new Logger('ProviderFailures');

  constructor(
    private readonly circuit: ProviderCircuit,
    private readonly transitions: JobTransitions,
    @Inject(INGESTION_SETTINGS) private readonly settings: IngestionSettings,
  ) {}

  async handle(job: AudioJob, error: TranscriptionProviderError, unknownStatus = false): Promise<void> {
    const lastError = { lastErrorCode: error.providerCode ?? error.category, lastErrorMessage: error.message };
    switch (error.category) {
      case 'INPUT_REJECTED':
        await this.transitions.move(job, 'FAILED_PERMANENT', 'The transcription service rejected the file', lastError);
        return;
      case 'PROVIDER_AUTH':
        await this.circuit.forceOpen(error.message);
        await this.wait(job, WAIT_REASONS.PROVIDER_AUTH, lastError);
        return;
      case 'PROVIDER_QUOTA':
        this.log.error(`transcription quota exceeded (job ${job.id}): set the service user to UNLIMITED in Avra`);
        await this.wait(job, WAIT_REASONS.PROVIDER_QUOTA, lastError);
        return;
      case 'RATE_LIMITED':
        await this.wait(job, WAIT_REASONS.RATE_LIMITED, lastError);
        return;
      default:
        await this.circuit.recordFailure(error.message);
        await this.wait(job, unknownStatus ? WAIT_REASONS.STATUS_UNKNOWN : WAIT_REASONS.PROVIDER_UNAVAILABLE, lastError);
    }
  }

  /** The remote job is lost or failed: submit again with a new attempt, or give up. */
  async resubmitOrFail(job: AudioJob, code: string, message: string): Promise<void> {
    const lastError = { lastErrorCode: code, lastErrorMessage: message };
    if (!hasAttemptsLeft(job, this.settings.maxAttempts)) {
      await this.transitions.move(job, 'FAILED_PERMANENT', `Transcription failed ${job.attempt + 1} times`, lastError);
      return;
    }
    await this.transitions.move(job, 'SUBMITTING', 'Submitting again (new attempt)', {
      ...lastError,
      ...FRESH_REMOTE,
      attempt: job.attempt + 1,
    });
  }

  private async wait(job: AudioJob, reason: string, lastError: { lastErrorCode: string; lastErrorMessage: string }): Promise<void> {
    if (job.state === 'WAITING_TRANSCRIPTION_API') return;
    await this.transitions.move(job, 'WAITING_TRANSCRIPTION_API', reason, lastError);
  }
}

/** Fields of a remote submission, cleared before a new attempt. */
export const FRESH_REMOTE = {
  remoteJobId: null,
  remoteUploadUrl: null,
  remoteStatus: null,
  remoteProgress: null,
  submittedAt: null,
} as const;
