import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AiRunRecord, AiRunRecorder } from '../application/ports/gateway-state.port';

/** `ai_runs` row + `ai_provider_usage_daily` upsert in one transaction (metadata only). */
@Injectable()
export class PrismaAiRuns implements AiRunRecorder {
  constructor(private readonly prisma: PrismaService) {}

  async record(run: AiRunRecord): Promise<void> {
    const failed = run.status === 'SUCCEEDED' ? 0 : 1;
    const dayDate = new Date(`${run.at.toISOString().slice(0, 10)}T00:00:00.000Z`);
    await this.prisma.inTransaction(async () => {
      await this.prisma.db.aiRun.create({
        data: {
          id: run.id,
          task: run.task,
          provider: run.provider,
          modelId: run.modelId?.slice(0, 120) ?? null,
          promptId: run.promptId,
          promptVersion: run.promptVersion,
          inputHash: run.inputHash,
          origin: run.origin,
          originUserId: run.originUserId,
          fallbackFrom: run.fallbackFrom,
          attempt: run.attempt,
          repair: run.repair,
          status: run.status,
          errorClass: run.errorClass,
          latencyMs: run.latencyMs,
          tokensIn: run.tokensIn,
          tokensOut: run.tokensOut,
          costUsd: run.costUsd,
          createdAt: run.at,
        },
      });
      await this.prisma.db.aiProviderUsageDaily.upsert({
        where: { provider_day: { provider: run.provider, day: dayDate } },
        create: {
          provider: run.provider,
          day: dayDate,
          requests: 1,
          failures: failed,
          rateLimited: run.rateLimited ? 1 : 0,
          tokensIn: run.tokensIn ?? 0,
          tokensOut: run.tokensOut ?? 0,
          costUsd: run.costUsd ?? 0,
        },
        update: {
          requests: { increment: 1 },
          failures: { increment: failed },
          rateLimited: { increment: run.rateLimited ? 1 : 0 },
          tokensIn: { increment: run.tokensIn ?? 0 },
          tokensOut: { increment: run.tokensOut ?? 0 },
          costUsd: { increment: run.costUsd ?? 0 },
        },
      });
    });
  }
}
