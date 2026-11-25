import { Global, Module } from '@nestjs/common';
import { ClientEventBus } from './client-event-bus';
import { EventsController } from './events.controller';

@Global()
@Module({ controllers: [EventsController], providers: [ClientEventBus], exports: [ClientEventBus] })
export class EventsModule {}
