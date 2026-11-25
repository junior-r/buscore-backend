import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { ExtractionWindows, StoredWindow } from '../application/ports/knowledge.ports';

@Injectable()
export class PrismaExtractionWindows implements ExtractionWindows {
  constructor(private readonly prisma: PrismaService) {}

  async list(transcriptId: string, promptVersion: string): Promise<StoredWindow[]> {
    const rows = await this.prisma.db.extractionWindow.findMany({ where: { transcriptId, promptVersion }, orderBy: { windowIdx: 'asc' } });
    return rows.map((r) => ({ windowIdx: r.windowIdx, segmentFrom: r.segmentFrom, segmentTo: r.segmentTo, status: r.status, output: r.output, aiRunId: r.aiRunId }));
  }

  async save(transcriptId: string, promptVersion: string, w: StoredWindow): Promise<void> {
    const data = {
      segmentFrom: w.segmentFrom,
      segmentTo: w.segmentTo,
      status: w.status,
      output: (w.output ?? undefined) as Prisma.InputJsonValue | undefined,
      aiRunId: w.aiRunId,
    };
    await this.prisma.db.extractionWindow.upsert({
      where: { transcriptId_windowIdx_promptVersion: { transcriptId, windowIdx: w.windowIdx, promptVersion } },
      create: { transcriptId, windowIdx: w.windowIdx, promptVersion, ...data },
      update: data,
    });
  }
}
