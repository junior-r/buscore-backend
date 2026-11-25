import { Inject, Injectable, Logger } from '@nestjs/common';
import { WEBHOOK_VERIFIER, type WebhookVerifier } from '../../../transcription/application';
import { INBOX, type Inbox } from '../ports/inbox.port';
import { PIPELINE, type Pipeline } from '../ports/pipeline.port';
import { TrackRemoteJob } from './track-remote-job.use-case';

export const AVRA_SOURCE = 'avra';

export type WebhookOutcome = 'ACCEPTED' | 'DUPLICATE' | 'REJECTED' | 'NOT_CONFIGURED';

/**
 * Webhook receiver: verify, store in the inbox (dedupe by delivery id), answer at once; the
 * processing runs from a queue (PROJECT_PROPOSAL §6.8).
 */
@Injectable()
export class ReceiveProviderWebhook {
  private readonly log = new Logger('ReceiveProviderWebhook');

  constructor(
    @Inject(WEBHOOK_VERIFIER) private readonly verifier: WebhookVerifier,
    @Inject(INBOX) private readonly inbox: Inbox,
    @Inject(PIPELINE) private readonly pipeline: Pipeline,
  ) {}

  async execute(rawBody: Buffer, headers: Record<string, string | undefined>): Promise<WebhookOutcome> {
    const verdict = this.verifier.verify(rawBody, headers);
    if (!verdict.ok) {
      this.log.warn(`webhook rejected: ${verdict.reason}`);
      return verdict.reason === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'REJECTED';
    }
    const { deliveryId } = verdict.webhook;
    const isNew = await this.inbox.record(AVRA_SOURCE, deliveryId, verdict.webhook.payload);
    // Enqueue even for duplicates: harmless (deterministic id) and covers a lost enqueue.
    await this.pipeline.processInbox(AVRA_SOURCE, deliveryId);
    return isNew ? 'ACCEPTED' : 'DUPLICATE';
  }
}

/** Processes one stored webhook. Throws to let the queue retry (e.g. job not remote yet). */
@Injectable()
export class ProcessInboxMessage {
  constructor(
    @Inject(INBOX) private readonly inbox: Inbox,
    private readonly track: TrackRemoteJob,
  ) {}

  async execute(source: string, messageId: string): Promise<void> {
    const entry = await this.inbox.get(source, messageId);
    if (!entry || entry.processedAt) return;
    try {
      const job = entry.payload['job'] as { id?: unknown } | undefined;
      if (typeof job?.id === 'string') await this.track.onProviderEvent(job.id);
      await this.inbox.markProcessed(source, messageId);
    } catch (error) {
      await this.inbox.recordFailure(source, messageId, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }
}
