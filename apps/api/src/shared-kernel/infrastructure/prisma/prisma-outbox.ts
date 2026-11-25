import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { ID_GENERATOR, type IdGenerator } from '../../application/id-generator.port';
import type { Outbox, OutboxMessage } from '../../application/outbox.port';
import { PrismaService } from './prisma.service';

@Injectable()
export class PrismaOutbox implements Outbox {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async add(message: OutboxMessage): Promise<void> {
    await this.prisma.db.outboxEvent.create({
      data: { id: this.ids.next(), ...message, payload: message.payload as Prisma.InputJsonObject },
    });
  }
}
