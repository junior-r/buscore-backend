import { Global, Module } from '@nestjs/common';
import { OutboxRelay } from '../outbox/outbox-relay.service';
import { QueuesService } from './queues.service';
import { ValkeyClient } from './valkey.provider';

@Global()
@Module({ providers: [QueuesService, OutboxRelay, ValkeyClient], exports: [QueuesService, OutboxRelay, ValkeyClient] })
export class QueuesModule {}
