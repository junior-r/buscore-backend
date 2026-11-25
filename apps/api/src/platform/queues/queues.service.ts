import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Queue, Worker, type ConnectionOptions, type Job, type JobsOptions } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

export type JobHandler<T> = (data: T, job: Job<T>) => Promise<void>;

export interface WorkerOptions {
  readonly concurrency: number;
  /** BullMQ-level retries for unexpected errors; expected failures are state transitions. */
  readonly attempts?: number;
  readonly backoffMs?: number;
}

/**
 * BullMQ on Valkey. Queues connect lazily, so the app (tests, OpenAPI generation) starts without
 * Valkey. Workers and repeatable jobs run only when `workersEnabled`.
 * Job ids are deterministic (`<step>.<aggregateId>.<attempt>`): adding an id that is already
 * waiting, delayed or active is a no-op, which makes every enqueue idempotent.
 */
@Injectable()
export class QueuesService implements OnApplicationShutdown {
  private readonly log = new Logger('Queues');
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private readonly connection: ConnectionOptions;
  private readonly prefix: string;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.connection = { url: config.env.VALKEY_URL, maxRetriesPerRequest: null };
    this.prefix = config.env.QUEUE_PREFIX;
  }

  get workersEnabled(): boolean {
    return this.config.workersEnabled;
  }

  async enqueue<T extends object>(queue: string, jobId: string, data: T, options: { delayMs?: number; attempts?: number } = {}): Promise<void> {
    const opts: JobsOptions = {
      jobId,
      delay: options.delayMs,
      attempts: options.attempts ?? 5,
      backoff: { type: 'exponential', delay: 10_000 },
      // Removed when done, so the same deterministic id can be enqueued again later (next attempt).
      removeOnComplete: true,
      removeOnFail: true,
    };
    await this.queue(queue).add(queue, data, opts);
  }

  /** Registers a processor. No-op unless workers are enabled in this process. */
  process<T>(queue: string, handler: JobHandler<T>, options: WorkerOptions): void {
    if (!this.workersEnabled) return;
    const worker = new Worker<T>(queue, (job) => handler(job.data, job), {
      connection: this.connection,
      prefix: this.prefix,
      concurrency: options.concurrency,
    });
    worker.on('failed', (job, error) => this.log.warn(`${queue} job ${job?.id} failed: ${error.message}`));
    worker.on('error', (error) => this.log.error(`${queue} worker error: ${error.message}`));
    this.workers.push(worker);
  }

  /** Repeatable tick (health probe, reconciler). One schedule per id across all replicas. */
  async every(queue: string, everyMs: number, handler: () => Promise<void>): Promise<void> {
    if (!this.workersEnabled) return;
    await this.queue(queue).upsertJobScheduler(`${queue}.tick`, { every: everyMs }, { name: queue, opts: { removeOnComplete: true, removeOnFail: true } });
    this.process(queue, () => handler(), { concurrency: 1 });
  }

  private queue(name: string): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, { connection: this.connection, prefix: this.prefix });
      queue.on('error', (error) => this.log.error(`${name} queue error: ${error.message}`));
      this.queues.set(name, queue);
    }
    return queue;
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}
