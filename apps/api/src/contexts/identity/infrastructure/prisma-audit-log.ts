import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { AuditEntry, AuditLog } from '../application/ports/audit-log.port';
import type { Prisma } from '../../../generated/prisma/client';

@Injectable()
export class PrismaAuditLog implements AuditLog {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    await this.prisma.db.auditLog.create({
      data: {
        id: this.ids.next(),
        actorId: entry.actorId,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        metadata: (entry.metadata ?? {}) as Prisma.InputJsonObject,
        ip: entry.ip ?? null,
      },
    });
  }
}
