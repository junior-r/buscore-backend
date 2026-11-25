import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { Observable, share } from 'rxjs';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ValkeyClient } from '../queues/valkey.provider';
import type { ClientEvent } from './client-events';

/**
 * Fan-out of client events through Valkey pub/sub, so every API replica delivers to its own SSE
 * connections. The subscriber connection opens with the first SSE client and closes with the last.
 * Delivery is best effort: clients refetch on (re)connect, so a missed event is never data loss.
 */
@Injectable()
export class ClientEventBus implements OnApplicationShutdown {
  private readonly log = new Logger('ClientEventBus');
  private readonly channel: string;
  private subscriber?: Redis;
  readonly events$: Observable<ClientEvent>;

  constructor(
    private readonly valkey: ValkeyClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.channel = valkey.key('client-events');
    this.events$ = new Observable<ClientEvent>((observer) => {
      const subscriber = new Redis(this.config.env.VALKEY_URL, { maxRetriesPerRequest: null });
      this.subscriber = subscriber;
      subscriber.on('error', (error) => this.log.warn(`subscriber: ${error.message}`));
      subscriber.on('message', (_channel, raw: string) => {
        try {
          observer.next(JSON.parse(raw) as ClientEvent);
        } catch {
          this.log.warn('dropped malformed client event');
        }
      });
      void subscriber.subscribe(this.channel);
      return () => {
        this.subscriber = undefined;
        subscriber.disconnect();
      };
    }).pipe(share());
  }

  async publish(event: ClientEvent): Promise<void> {
    await this.valkey.redis.publish(this.channel, JSON.stringify(event));
  }

  onApplicationShutdown(): void {
    this.subscriber?.disconnect();
  }
}
