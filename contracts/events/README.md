SSE event payload schemas (JSON Schema 2020-12), generated from Zod by `pnpm contracts:generate`
(`apps/api/src/platform/events/client-events.ts`). Do not edit.

| SSE `event:` | Schema | Sent when |
|---|---|---|
| `audio-job.updated` | `audio-job.updated.schema.json` (+ `occurredAt`) | An AudioJob changes state (upload, processing, waiting, transcript ready, failure) |
| `ready` | `{ userId }` | Right after the stream opens |
| `ping` | empty | Every 25 s (keeps Cloudflare from closing the connection) |

Stream: `GET /api/v1/events` (`text/event-stream`). Web: `new EventSource('/api/v1/events')` with
the session cookie. Mobile: bearer token (OkHttp SSE). The stream closes when the access token
expires (≤ 15 min): reconnect, refreshing the token first if needed. Events are hints to refetch
(no replay of missed events): after a reconnect, refetch what is on screen.
Each event's `id` is a UUIDv7. Delivery is limited to the job owner and users who can read the
session's category.
