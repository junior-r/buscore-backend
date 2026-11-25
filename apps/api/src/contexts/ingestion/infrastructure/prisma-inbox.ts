import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { Inbox, InboxEntry } from '../application/ports/inbox.port';

@Injectable()
export class PrismaInbox implements Inbox {
  constructor(private readonly prisma: PrismaService) {}

  async record(source: string, messageId: string, payload: Record<string, unknown>): Promise<boolean> {
    const inserted = await this.prisma.db.$executeRaw`
      INSERT INTO inbox_messages (source, message_id, payload)
      VALUES (${source}, ${messageId}, ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT (source, message_id) DO NOTHING`;
    return inserted === 1;
  }

  async get(source: string, messageId: string): Promise<InboxEntry | null> {
    const row = await this.prisma.db.inboxMessage.findUnique({ where: { source_messageId: { source, messageId } } });
    return row ? { source, messageId, payload: row.payload as Record<string, unknown>, processedAt: row.processedAt } : null;
  }

  async markProcessed(source: string, messageId: string): Promise<void> {
    await this.prisma.db.inboxMessage.update({ where: { source_messageId: { source, messageId } }, data: { processedAt: new Date() } });
  }

  async recordFailure(source: string, messageId: string, error: string): Promise<void> {
    await this.prisma.db.inboxMessage.update({
      where: { source_messageId: { source, messageId } },
      data: { attempts: { increment: 1 }, lastError: error.slice(0, 1000) } satisfies Prisma.InboxMessageUpdateInput,
    });
  }

  async listUnprocessed(receivedBefore: Date, limit: number): Promise<{ source: string; messageId: string }[]> {
    return this.prisma.db.inboxMessage.findMany({
      where: { processedAt: null, receivedAt: { lt: receivedBefore } },
      select: { source: true, messageId: true },
      orderBy: { receivedAt: 'asc' },
      take: limit,
    });
  }
}
