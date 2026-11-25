import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ValkeyClient } from '../../platform/queues/valkey.provider';
import { CLOCK, type Clock } from '../../shared-kernel/application/clock.port';
import { BREAKER_STORE } from './application/ports/breaker-store.port';
import { TRANSCRIPT_STORE } from './application/ports/transcript-store.port';
import { TRANSCRIPTION_PROVIDER } from './application/ports/transcription-provider.port';
import { WEBHOOK_VERIFIER } from './application/ports/webhook-verifier.port';
import { BREAKER_SETTINGS, ProviderCircuit } from './application/provider-circuit';
import type { BreakerSettings } from '../../shared-kernel/domain/circuit-breaker';
import { AvraTranscriptionProvider } from './infrastructure/avra/avra-transcription.provider';
import { AvraWebhookVerifier } from './infrastructure/avra/avra-webhook.verifier';
import { AvraLiveRecognizer } from './infrastructure/avra/avra-live-recognizer';
import { LIVE_SPEECH_RECOGNIZER } from './application/ports/live-speech.port';
import { ValkeyBreakerStore } from './infrastructure/breaker/valkey-breaker.store';
import { PrismaTranscriptStore } from './infrastructure/prisma-transcript.store';

@Module({
  providers: [
    {
      provide: TRANSCRIPTION_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new AvraTranscriptionProvider({
          baseUrl: config.env.AVRA_BASE_URL,
          tusUrl: config.env.AVRA_TUS_URL,
          uploadToken: config.secrets.avraUploadToken,
          language: config.env.AVRA_LANGUAGE,
          speakers: config.env.AVRA_SPEAKERS,
          timeoutMs: config.env.AVRA_REQUEST_TIMEOUT_MS,
        }),
    },
    {
      provide: WEBHOOK_VERIFIER,
      inject: [APP_CONFIG, CLOCK],
      useFactory: (config: AppConfig, clock: Clock) =>
        new AvraWebhookVerifier(config.secrets.avraUploadToken, config.env.AVRA_WEBHOOK_TOLERANCE_SEC, clock),
    },
    {
      provide: BREAKER_SETTINGS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): BreakerSettings => ({
        failureThreshold: config.env.BREAKER_FAILURE_THRESHOLD,
        failureWindowMs: config.env.BREAKER_FAILURE_WINDOW_MS,
        baseCooldownMs: config.env.BREAKER_COOLDOWN_MS,
        maxCooldownMs: config.env.BREAKER_MAX_COOLDOWN_MS,
        closedProbeEveryMs: config.env.PROVIDER_CLOSED_PROBE_MS,
      }),
    },
    {
      provide: BREAKER_STORE,
      inject: [ValkeyClient],
      useFactory: (valkey: ValkeyClient) => new ValkeyBreakerStore(valkey.redis, valkey.key('breaker:avra')),
    },
    { provide: TRANSCRIPT_STORE, useClass: PrismaTranscriptStore },
    {
      provide: LIVE_SPEECH_RECOGNIZER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new AvraLiveRecognizer(config.env.AVRA_BASE_URL, config.secrets.avraLiveToken),
    },
    ProviderCircuit,
  ],
  exports: [TRANSCRIPTION_PROVIDER, WEBHOOK_VERIFIER, TRANSCRIPT_STORE, ProviderCircuit, LIVE_SPEECH_RECOGNIZER],
})
export class TranscriptionModule {}
