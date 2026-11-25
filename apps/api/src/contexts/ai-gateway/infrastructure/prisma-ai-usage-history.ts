import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AiUsageHistory, DailyUsage, RecentRun } from '../application/ai-usage.query';

@Injectable()
export class PrismaAiUsageHistory implements AiUsageHistory {
  constructor(private readonly prisma: PrismaService) {}

  async daily(sinceDay: string): Promise<DailyUsage[]> {
    const rows = await this.prisma.db.aiProviderUsageDaily.findMany({
      where: { day: { gte: new Date(`${sinceDay}T00:00:00.000Z`) } },
      orderBy: [{ day: 'desc' }, { provider: 'asc' }],
    });
    return rows.map((r) => ({ ...r, day: r.day.toISOString().slice(0, 10) }));
  }

  async recent(limit: number): Promise<RecentRun[]> {
    const rows = await this.prisma.db.aiRun.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
    return rows.map((r) => ({
      id: r.id,
      at: r.createdAt,
      task: r.task,
      provider: r.provider,
      modelId: r.modelId,
      promptId: r.promptId,
      promptVersion: r.promptVersion,
      origin: r.origin,
      fallbackFrom: r.fallbackFrom,
      repair: r.repair,
      status: r.status,
      errorClass: r.errorClass,
      latencyMs: r.latencyMs,
    }));
  }
}
