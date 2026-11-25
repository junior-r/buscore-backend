import { Controller, Inject, Sse, type MessageEvent } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { filter, interval, map, merge, takeUntil, timer, type Observable } from 'rxjs';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { asSubject, buildAbility, type Principal } from '../../contexts/identity/application';
import { CLOCK, type Clock } from '../../shared-kernel/application/clock.port';
import { CurrentPrincipal } from '../auth-guards/decorators';
import { ClientEventBus } from './client-event-bus';
import type { ClientEvent } from './client-events';

// Cloudflare closes connections idle for ~100 s.
const HEARTBEAT_MS = 25_000;

/**
 * Per-user Server-Sent Events. Each event is delivered only to its owner and to users whose
 * grants cover the event's category (same CASL rule as REST reads). The stream ends when the access
 * token that opened it expires; EventSource reconnects at once and the guard re-checks the session,
 * so revoked access or changed grants apply within one token lifetime.
 */
@ApiTags('events')
@ApiBearerAuth()
@ApiCookieAuth()
@SkipThrottle()
@Controller('events')
export class EventsController {
  constructor(
    private readonly bus: ClientEventBus,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Sse()
  @ApiProduces('text/event-stream')
  @ApiOkResponse({ description: 'SSE stream. Events: `audio-job.updated` (see contracts/events/). Comment-free `ping` events every 25 s.' })
  stream(@CurrentPrincipal() principal: Principal): Observable<MessageEvent> {
    const ability = buildAbility(principal, this.clock.now());
    const allowed = (e: ClientEvent) =>
      e.audience.ownerId === principal.userId ||
      ability.can('read', asSubject('Content', { categoryAncestorIds: [...e.audience.categoryAncestorIds] }));

    const events = this.bus.events$.pipe(
      filter(allowed),
      map((e): MessageEvent => ({ id: e.id, type: e.type, data: { ...e.data, occurredAt: e.occurredAt } })),
    );
    const heartbeat = interval(HEARTBEAT_MS).pipe(map((): MessageEvent => ({ type: 'ping', data: '' })));
    const ready = timer(0).pipe(map((): MessageEvent => ({ type: 'ready', data: { userId: principal.userId } })));
    return merge(ready, events, heartbeat).pipe(takeUntil(timer(this.config.env.ACCESS_TOKEN_TTL_SEC * 1000)));
  }
}
