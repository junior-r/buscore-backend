import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { QaModule } from '../qa/qa.module';
import { TranscriptionModule } from '../transcription/transcription.module';
import { Speak, SPEECH_SYNTHESIZER, TTS_CACHE, VoiceAsk } from './application/voice.use-cases';
import { FsTtsCache, MlWorkerSpeechSynthesizer } from './infrastructure/voice-adapters';
import { VoiceController } from './presentation/voice.controller';

/** Voice questions (PROJECT_PROPOSAL §5.10): Avra live STT → grounded answer → Piper TTS on CPU. */
@Module({
  imports: [QaModule, TranscriptionModule],
  controllers: [VoiceController],
  providers: [
    { provide: SPEECH_SYNTHESIZER, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new MlWorkerSpeechSynthesizer(c.env.ML_WORKER_URL, c.secrets.internalToken) },
    { provide: TTS_CACHE, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new FsTtsCache(c.env.TTS_DIR) },
    Speak,
    VoiceAsk,
  ],
})
export class VoiceModule {}
