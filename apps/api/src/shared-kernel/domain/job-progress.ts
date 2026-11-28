/**
 * Overall progress of an audio job for status bars (0..1), shared by every read model that shows
 * job state. Each state owns a band of the bar; inside the transcription band the provider's own
 * progress moves the bar. States with no measurable progress sit at the start of their band.
 * Transcription dominates the wall-clock time of a lecture, so it gets most of the bar.
 */
const BANDS: Readonly<Record<string, readonly [number, number]>> = {
  UPLOADING: [0, 0.05],
  UPLOADED: [0.05, 0.05],
  PREPARING: [0.05, 0.1],
  READY_FOR_TRANSCRIPTION: [0.1, 0.1],
  WAITING_TRANSCRIPTION_API: [0.1, 0.1],
  SUBMITTING: [0.1, 0.15],
  TRANSCRIBING_REMOTE: [0.15, 0.8],
  TRANSCRIPT_RECEIVED: [0.8, 0.8],
  INDEXING: [0.8, 0.9],
  ENRICHING: [0.9, 0.99],
  COMPLETED_PARTIAL: [1, 1],
  COMPLETED: [1, 1],
};

/** `null` for states without a bar (failed, cancelled, unknown). */
export function jobProgress(state: string, remoteProgress: number | null): number | null {
  const band = BANDS[state];
  if (!band) return null;
  const [from, to] = band;
  const inside = state === 'TRANSCRIBING_REMOTE' ? clamp(remoteProgress ?? 0) : 0;
  return round(from + (to - from) * inside);
}

/** Progress of the current step alone, when the step reports it (only transcription does today). */
export function stageProgress(state: string, remoteProgress: number | null): number | null {
  return state === 'TRANSCRIBING_REMOTE' && remoteProgress !== null ? round(clamp(remoteProgress)) : null;
}

const clamp = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const round = (n: number) => Math.round(n * 1000) / 1000;
