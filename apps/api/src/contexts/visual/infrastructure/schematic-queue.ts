import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { QueuesService } from '../../../platform/queues/queues.service';
import type { SchematicJobs } from '../application/ports/visual.ports';
import { GenerateSchematic, ReconcileSchematics } from '../application/use-cases/schematic.use-cases';
import { GenerateSuggestions } from '../application/use-cases/suggestions.use-cases';

const QUEUE = { generate: 'schematic', suggest: 'visual-suggestions', reconcile: 'schematic-reconcile' } as const;
const safe = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');

@Injectable()
export class BullmqSchematicJobs implements SchematicJobs {
  constructor(private readonly queues: QueuesService) {}

  enqueue(schematicId: string, delayMs: number, run: string): Promise<void> {
    return this.queues.enqueue(QUEUE.generate, `schematic.${schematicId}.${safe(run)}`, { schematicId }, { delayMs, attempts: 3 });
  }

  enqueueSuggestions(runId: string, delayMs: number, run: string): Promise<void> {
    return this.queues.enqueue(QUEUE.suggest, `suggest.${runId}.${safe(run)}`, { runId }, { delayMs, attempts: 3 });
  }
}

/** Worker (one at a time: the CLI bridge has 2 slots shared with enrichment) + reconciler tick. */
@Injectable()
export class SchematicWorkers implements OnApplicationBootstrap {
  private readonly log = new Logger('SchematicWorkers');

  constructor(
    private readonly queues: QueuesService,
    private readonly generate: GenerateSchematic,
    private readonly suggest: GenerateSuggestions,
    private readonly reconcile: ReconcileSchematics,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.queues.workersEnabled) return;
    this.queues.process<{ schematicId: string }>(QUEUE.generate, (d) => this.generate.execute(d.schematicId), { concurrency: 1 });
    this.queues.process<{ runId: string }>(QUEUE.suggest, (d) => this.suggest.execute(d.runId), { concurrency: 1 });
    await this.queues.every(QUEUE.reconcile, this.config.env.RECONCILE_INTERVAL_MS, async () => {
      const n = await this.reconcile.run();
      if (n > 0) this.log.log(`re-enqueued ${n} schematic(s)`);
    });
  }
}
