import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { StoredTranscriptRef, TranscriptStore } from '../application/ports/transcript-store.port';
import type { RemoteTranscript } from '../domain/remote-job';

@Injectable()
export class PrismaTranscriptStore implements TranscriptStore {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async save(input: { audioJobId: string; sessionId: string; attempt: number; provider: string; transcript: RemoteTranscript }): Promise<StoredTranscriptRef> {
    const existing = await this.prisma.db.transcript.findUnique({
      where: { audioJobId_attempt: { audioJobId: input.audioJobId, attempt: input.attempt } },
      select: { id: true },
    });
    if (existing) return { transcriptId: existing.id, created: false };

    const t = input.transcript;
    const id = this.ids.next();
    await this.prisma.db.transcript.create({
      data: {
        id,
        audioJobId: input.audioJobId,
        sessionId: input.sessionId,
        attempt: input.attempt,
        provider: input.provider,
        remoteJobId: t.remoteJobId,
        language: t.language,
        model: t.model,
        durationSec: t.durationSec,
        text: t.text,
        segments: {
          createMany: {
            data: t.segments.map((s, idx) => ({ idx, startMs: s.startMs, endMs: s.endMs, speaker: s.speaker, text: s.text })),
          },
        },
      },
      select: { id: true },
    });
    return { transcriptId: id, created: true };
  }
}
