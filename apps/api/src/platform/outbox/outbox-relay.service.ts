import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { PrismaService } from '../../shared-kernel/infrastructure/prisma/prisma.service';

export interface PublishedEvent {
  readonly id: string;
  readonly aggregateId: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
}
export type OutboxHandler = (event: PublishedEvent) => Promise<void>;

const BATCH = 50;

/**
 * Publishes committed outbox events to their subscribers (which enqueue BullMQ jobs with
 * deterministic ids, so republishing after a crash is harmless). Polls with
 * `FOR UPDATE SKIP LOCKED`, so several replicas never publish the same row at once.
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('OutboxRelay');
  private readonly handlers = new Map<string, OutboxHandler[]>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  subscribe(type: string, handler: OutboxHandler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }

  onApplicationBootstrap(): void {
    if (!this.config.workersEnabled) return;
    this.timer = setInterval(() => {
      this.running ??= this.drain()
        .then(() => undefined)
        .catch((error: unknown) => this.log.error(error instanceof Error ? error.message : String(error)))
        .finally(() => (this.running = undefined));
    }, this.config.env.OUTBOX_POLL_MS);
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** Publishes one batch. Returns how many events were published (tests call it directly). */
  async drain(): Promise<number> {
    return this.prisma.client.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<PublishedEvent[]>`
        SELECT id, aggregate_id AS "aggregateId", type, payload
        FROM outbox_events
        WHERE published_at IS NULL
        ORDER BY created_at
        LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED`;
      let published = 0;
      for (const row of rows) {
        try {
          for (const handler of this.handlers.get(row.type) ?? []) await handler(row);
          await tx.outboxEvent.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
          published += 1;
        } catch (error) {
          await tx.outboxEvent.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
          this.log.warn(`event ${row.type} ${row.id} not published: ${error instanceof Error ? error.message : error}`);
        }
      }
      return published;
    });
  }
}
