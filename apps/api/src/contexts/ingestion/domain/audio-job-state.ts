/** AudioJob states (PROJECT_PROPOSAL §6.1). Same values as the database enum. */
export const AUDIO_JOB_STATES = [
  'UPLOADING',
  'UPLOADED',
  'PREPARING',
  'READY_FOR_TRANSCRIPTION',
  'SUBMITTING',
  'WAITING_TRANSCRIPTION_API',
  'TRANSCRIBING_REMOTE',
  'TRANSCRIPT_RECEIVED',
  'INDEXING',
  'ENRICHING',
  'COMPLETED',
  'COMPLETED_PARTIAL',
  'FAILED_PERMANENT',
  'CANCELLED',
] as const;
export type AudioJobState = (typeof AUDIO_JOB_STATES)[number];

/**
 * The only allowed transitions. Anything else throws `IllegalTransition`.
 * WAITING_TRANSCRIPTION_API is a normal state ("will resume automatically"), not a failure.
 */
export const TRANSITIONS: Readonly<Record<AudioJobState, readonly AudioJobState[]>> = {
  UPLOADING: ['UPLOADED', 'CANCELLED'],
  UPLOADED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY_FOR_TRANSCRIPTION', 'FAILED_PERMANENT'],
  READY_FOR_TRANSCRIPTION: ['SUBMITTING', 'WAITING_TRANSCRIPTION_API'],
  SUBMITTING: ['TRANSCRIBING_REMOTE', 'WAITING_TRANSCRIPTION_API', 'FAILED_PERMANENT'],
  WAITING_TRANSCRIPTION_API: ['SUBMITTING'],
  TRANSCRIBING_REMOTE: ['TRANSCRIPT_RECEIVED', 'WAITING_TRANSCRIPTION_API', 'SUBMITTING', 'FAILED_PERMANENT'],
  TRANSCRIPT_RECEIVED: ['INDEXING'],
  INDEXING: ['ENRICHING'],
  ENRICHING: ['COMPLETED', 'COMPLETED_PARTIAL'],
  COMPLETED_PARTIAL: ['ENRICHING'],
  // Admin retry: back to the provider, or (if the audio was never prepared) back to preparation.
  FAILED_PERMANENT: ['READY_FOR_TRANSCRIPTION', 'UPLOADED'],
  COMPLETED: [],
  CANCELLED: [],
};

export const canTransition = (from: AudioJobState, to: AudioJobState): boolean => TRANSITIONS[from].includes(to);

/** States where nothing more happens automatically. */
export const TERMINAL_STATES: readonly AudioJobState[] = ['COMPLETED', 'FAILED_PERMANENT', 'CANCELLED'];

/**
 * Upload finished but not yet handed to the provider. Jobs are sent in upload order (created_at):
 * a job waits while an older one is in one of these states (PROJECT_PROPOSAL §6.1, FIFO).
 */
export const AWAITING_SUBMISSION: readonly AudioJobState[] = ['UPLOADED', 'PREPARING', 'READY_FOR_TRANSCRIPTION', 'WAITING_TRANSCRIPTION_API', 'SUBMITTING'];

/** States in which the submit step may run (it resumes uploads from the server offset). */
export const SUBMITTABLE_STATES: readonly AudioJobState[] = ['READY_FOR_TRANSCRIPTION', 'SUBMITTING', 'WAITING_TRANSCRIPTION_API'];
