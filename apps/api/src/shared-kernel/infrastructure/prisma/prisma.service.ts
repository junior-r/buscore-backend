import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { PrismaClient, type Prisma } from '../../../generated/prisma/client';

export type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

/**
 * Owns the single Prisma client (composition: Prisma 7's client is a proxy, so it is not
 * subclassed). Connects lazily on the first query, so the app and OpenAPI generation start
 * without a database. `db` is the transaction client inside `inTransaction`, else the root client.
 */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly client: PrismaClient;
  private readonly tx = new AsyncLocalStorage<Prisma.TransactionClient>();

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.secrets.databaseUrl }) });
  }

  get db(): PrismaExecutor {
    return this.tx.getStore() ?? this.client;
  }

  /** Joins an outer transaction when one is active, so nested units of work compose. */
  inTransaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.tx.getStore()) return work();
    return this.client.$transaction((client) => this.tx.run(client, work));
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
