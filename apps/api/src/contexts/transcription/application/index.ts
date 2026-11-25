/** Public API of the transcription context (used by ingestion). */
export { TRANSCRIPTION_PROVIDER, type RemoteUpload, type StartUploadInput, type TranscriptionProvider } from './ports/transcription-provider.port';
export { TRANSCRIPT_STORE, type StoredTranscriptRef, type TranscriptStore } from './ports/transcript-store.port';
export { WEBHOOK_VERIFIER, type VerifiedWebhook, type WebhookVerdict, type WebhookVerifier } from './ports/webhook-verifier.port';
export { ProviderCircuit } from './provider-circuit';
export { LIVE_SPEECH_RECOGNIZER, LiveAudioRejected, LiveSpeechUnavailable, type LiveSpeechRecognizer } from './ports/live-speech.port';
export { TranscriptionProviderError, type ProviderErrorCategory } from '../domain/provider-error';
export type { RemoteFailure, RemoteJob, RemoteTranscript } from '../domain/remote-job';
export type { BreakerState } from '../../../shared-kernel/domain/circuit-breaker';
