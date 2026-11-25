import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

/** Shared Valkey client for small keys (breaker state). Connects on first command. */
@Injectable()
export class ValkeyClient implements OnApplicationShutdown {
  readonly redis: Redis;
  readonly prefix: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.redis = new Redis(config.env.VALKEY_URL, { lazyConnect: true, maxRetriesPerRequest: 3 });
    this.prefix = config.env.QUEUE_PREFIX;
  }

  key(name: string): string {
    return `${this.prefix}:${name}`;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready' || this.redis.status === 'connecting') await this.redis.quit();
    else this.redis.disconnect();
  }
}
