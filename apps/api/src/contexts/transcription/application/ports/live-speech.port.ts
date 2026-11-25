export const LIVE_SPEECH_RECOGNIZER = Symbol('LIVE_SPEECH_RECOGNIZER');

/** Speech-to-text for short clips (voice questions). Avra live today (`live:transcribe`). */
export interface LiveSpeechRecognizer {
  recognize(clip: { audio: Uint8Array; contentType: string }, language: string): Promise<{ text: string; language: string | null }>;
}

/** The engine cannot answer now (Avra down, live engine off, no token): the client falls back. */
export class LiveSpeechUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveSpeechUnavailable';
  }
}

/** The clip was refused (empty, too large, unsupported type): a client problem, not an outage. */
export class LiveAudioRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'LiveAudioRejected';
  }
}
