import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared-kernel/application/clock.port';
import { DomainError } from '../../../shared-kernel/domain/domain-error';
import { accessScope, type Principal } from '../../identity/application';
import { AskQuestion, type QaResult } from '../../qa/application';
import { LIVE_SPEECH_RECOGNIZER, LiveAudioRejected, LiveSpeechUnavailable, type LiveSpeechRecognizer } from '../../transcription/application';
import { speakable } from '../domain/pronunciation';

export const SPEECH_SYNTHESIZER = Symbol('SPEECH_SYNTHESIZER');
export const TTS_CACHE = Symbol('TTS_CACHE');

/** CPU text-to-speech (ml-worker Piper). Rejects when unavailable: clients use system TTS. */
export interface SpeechSynthesizer {
  readonly voice: string;
  synthesize(text: string): Promise<Uint8Array>;
}

export interface TtsCache {
  has(id: string): Promise<boolean>;
  put(id: string, wav: Uint8Array): Promise<void>;
  path(id: string): string | null;
}

/** Push-to-talk clips (PROJECT_PROPOSAL §5.10): ≤ 15 s Opus, ≤ 2 MB (Avra live limit). */
export const MAX_CLIP_BYTES = 2 * 1024 * 1024;
export const CLIP_TYPES = ['audio/ogg', 'audio/webm', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp4', 'audio/flac'] as const;

export class VoiceNotAllowed extends DomainError {
  readonly code = 'VOICE_NOT_ALLOWED';
  readonly kind = 'FORBIDDEN' as const;
  constructor() {
    super('No voice access');
  }
}

export class SpeechEngineUnavailable extends DomainError {
  readonly code = 'LIVE_ENGINE_UNAVAILABLE';
  readonly kind = 'UNAVAILABLE' as const;
  constructor() {
    super('Speech recognition is not available right now: type the question or use on-device recognition');
  }
}

export class ClipRejected extends DomainError {
  readonly code = 'AUDIO_REJECTED';
  readonly kind = 'INVALID' as const;
  constructor(message: string) {
    super(message);
  }
}

export class NothingHeard extends DomainError {
  readonly code = 'NOTHING_HEARD';
  readonly kind = 'INVALID' as const;
  constructor() {
    super('No speech was recognized in the clip');
  }
}

/** Speech for a text, cached by content (same answer, same audio): `{ audioId }` or null. */
@Injectable()
export class Speak {
  private readonly log = new Logger('Speak');

  constructor(
    @Inject(SPEECH_SYNTHESIZER) private readonly tts: SpeechSynthesizer,
    @Inject(TTS_CACHE) private readonly cache: TtsCache,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** For a user (needs `voice:use`): read an answer aloud. */
  async forUser(actor: Principal, text: string): Promise<string | null> {
    if (accessScope(actor, 'voice:use', this.clock.now()).kind === 'NONE') throw new VoiceNotAllowed();
    return this.execute(text);
  }

  /** File of a cached spoken answer (ids are content hashes), or null. */
  async file(actor: Principal, id: string): Promise<string | null> {
    if (accessScope(actor, 'voice:use', this.clock.now()).kind === 'NONE') throw new VoiceNotAllowed();
    return (await this.cache.has(id)) ? this.cache.path(id) : null;
  }

  async execute(text: string): Promise<string | null> {
    const spoken = speakable(text).slice(0, 600);
    if (!spoken) return null;
    const id = createHash('sha256').update(`${this.tts.voice}\n${spoken}`).digest('hex');
    if (await this.cache.has(id)) return id;
    try {
      await this.cache.put(id, await this.tts.synthesize(spoken));
      return id;
    } catch (error) {
      this.log.warn(`TTS unavailable: ${(error as Error).message}`);
      return null;
    }
  }
}

export interface VoiceAnswer extends QaResult {
  /** What the speech engine heard. */
  readonly transcript: string;
  /** Spoken short answer (or the best excerpt when there is no answer); null → use system TTS. */
  readonly audioId: string | null;
  readonly spokenText: string | null;
}

/**
 * Voice ask (PROJECT_PROPOSAL §5.10): clip → Avra live STT → grounded answer (task VOICE_ANSWER:
 * OpenRouter :free only, never the CLI) → Piper TTS on CPU. Without an answer the best excerpt
 * is read instead. STT down → LIVE_ENGINE_UNAVAILABLE so the client recognizes speech locally
 * and calls /qa/ask with text.
 */
@Injectable()
export class VoiceAsk {
  constructor(
    @Inject(LIVE_SPEECH_RECOGNIZER) private readonly stt: LiveSpeechRecognizer,
    private readonly ask: AskQuestion,
    private readonly speak: Speak,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(actor: Principal, clip: { audio: Uint8Array; contentType: string }, input: { language: string; topicId?: string }): Promise<VoiceAnswer> {
    if (accessScope(actor, 'voice:use', this.clock.now()).kind === 'NONE') throw new VoiceNotAllowed();
    let transcript: string;
    try {
      transcript = (await this.stt.recognize(clip, input.language)).text;
    } catch (error) {
      if (error instanceof LiveSpeechUnavailable) throw new SpeechEngineUnavailable();
      if (error instanceof LiveAudioRejected) throw new ClipRejected(error.message);
      throw error;
    }
    if (transcript.length < 3) throw new NothingHeard();
    const result = await this.ask.execute(actor, { question: transcript, topicId: input.topicId, task: 'VOICE_ANSWER' });
    const spokenText = result.short ?? (result.mode === 'NOT_COVERED' ? 'Eso no aparece en tus clases.' : (result.excerpts[0] ? stripMarks(result.excerpts[0].snippet) : null));
    const audioId = spokenText ? await this.speak.execute(spokenText) : null;
    return { ...result, transcript, audioId, spokenText };
  }
}

const stripMarks = (s: string) => s.replace(/[]/g, '');
