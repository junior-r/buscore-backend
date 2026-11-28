import type { AudioJob } from '../../domain/audio-job';
import type { AudioJobState } from '../../domain/audio-job-state';

export const AUDIO_JOB_REPOSITORY = Symbol('AUDIO_JOB_REPOSITORY');

/** Fields a transition (or a persist-before-send update) may change besides the state. */
export type JobPatch = Partial<
  Pick<
    AudioJob,
    | 'attempt'
    | 'remoteJobId'
    | 'remoteUploadUrl'
    | 'remoteStatus'
    | 'remoteProgress'
    | 'submittedAt'
    | 'lastRemoteSignal'
    | 'lastErrorCode'
    | 'lastErrorMessage'
  >
> & { completedAt?: Date | null };

export interface NewAudioJob {
  readonly id: string;
  readonly assetId: string;
  readonly ownerId: string;
  readonly clientUploadId: string;
  readonly provider: string;
}

export interface AudioJobEventView {
  readonly fromState: AudioJobState | null;
  readonly toState: AudioJobState;
  readonly reason: string | null;
  readonly at: Date;
}

export interface AudioJobRepository {
  findById(id: string): Promise<AudioJob | null>;
  findByClientUpload(ownerId: string, clientUploadId: string): Promise<AudioJob | null>;
  findByRemoteJobId(remoteJobId: string): Promise<AudioJob | null>;
  /** A live (not failed/cancelled) job of this owner whose audio has this SHA-256. */
  findLiveBySha256(ownerId: string, sha256: string): Promise<{ audioJobId: string; sessionId: string } | null>;
  /** Topic of the job's class session (for authorization). */
  topicOf(jobId: string): Promise<string | null>;
  /** Who/what a job belongs to, for client events. */
  eventContext(jobId: string): Promise<{ ownerId: string; sessionId: string; topicId: string; transcriptReady: boolean } | null>;
  /** Inserts the job in UPLOADING (+ its first event). Throws on duplicate (owner, clientUploadId). */
  create(job: NewAudioJob): Promise<void>;
  /** Conditional on (state, version): false when another worker changed the job first. */
  transition(job: AudioJob, to: AudioJobState, reason: string | null, patch: JobPatch): Promise<boolean>;
  /** Same condition, no state change (e.g. persist the remote upload before sending bytes). */
  patch(job: AudioJob, patch: JobPatch): Promise<boolean>;
  /**
   * Jobs created before this one (upload order, all owners: the provider has one GPU queue) that
   * still have to be sent to the provider. Failed, cancelled and still-uploading jobs do not count,
   * so they never hold the queue.
   */
  countAheadForSubmission(job: Pick<AudioJob, 'id'>): Promise<number>;
  /** Oldest first by last change. */
  listStale(state: AudioJobState, changedBefore: Date, limit: number): Promise<AudioJob[]>;
  /** TRANSCRIBING_REMOTE jobs with no provider signal since `before`. */
  listSilentRemote(before: Date, limit: number): Promise<AudioJob[]>;
  listByOwner(ownerId: string, limit: number): Promise<AudioJob[]>;
  events(jobId: string): Promise<AudioJobEventView[]>;
  countByState(): Promise<Partial<Record<AudioJobState, number>>>;
}
