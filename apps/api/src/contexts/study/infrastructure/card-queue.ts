import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { OutboxRelay } from '../../../platform/outbox/outbox-relay.service';
import { QueuesService } from '../../../platform/queues/queues.service';
import type { CardJobs } from '../application/ports/study.ports';
import { GenerateCards } from '../application/use-cases/study.use-cases';

const QUEUE = 'cards';
/** Outbox event type written by ingestion on every AudioJob transition (its published contract). */
const AUDIO_JOB_STATE_CHANGED = 'AudioJobStateChanged';
const safe = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');

@Injectable()
export class BullmqCardJobs implements CardJobs {
  constructor(private readonly queues: QueuesService) {}

  enqueue(transcriptId: string, delayMs: number, run: string): Promise<void> {
    return this.queues.enqueue(QUEUE, `cards.${transcriptId}.${safe(run)}`, { transcriptId }, { delayMs, attempts: 3 });
  }
}

/** Cards follow enrichment: when a job completes, its transcript gets flashcards. */
@Injectable()
export class CardWorkers implements OnApplicationBootstrap {
  constructor(
    private readonly queues: QueuesService,
    private readonly relay: OutboxRelay,
    private readonly generate: GenerateCards,
  ) {}

  onApplicationBootstrap(): void {
    this.relay.subscribe(AUDIO_JOB_STATE_CHANGED, async ({ aggregateId, payload }) => {
      const { to, attempt } = payload as { to?: string; attempt?: number };
      if ((to === 'COMPLETED' || to === 'COMPLETED_PARTIAL') && typeof attempt === 'number') await this.generate.forJob(aggregateId, attempt);
    });
    // One at a time: the AI part shares the CLI bridge's 2 slots with enrichment and diagrams.
    this.queues.process<{ transcriptId: string }>(QUEUE, async (d) => void (await this.generate.execute(d.transcriptId)), { concurrency: 1 });
  }
}
