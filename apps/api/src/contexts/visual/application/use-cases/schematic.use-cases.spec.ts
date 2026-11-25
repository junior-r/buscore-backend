import { describe, expect, it } from 'vitest';
import { AiUnavailable, type GenerationContext, type StructuredGenerator } from '../../../ai-gateway/application';
import type { Bsg } from '../../domain/bsg';
import type { Schematic, SchematicStore, SessionContent, SessionContentSource } from '../ports/visual.ports';
import { GenerateSchematic } from './schematic.use-cases';

const NOW = new Date('2026-11-23T15:00:00.000Z');
const graph: Bsg = {
  schema: 'bsg.v1',
  kind: 'BLOCK',
  title: 'VRM',
  nodes: [
    { id: 'a', label: 'A', type: 'IC', level: 0, voltage: null, conceptName: null },
    { id: 'b', label: 'B', type: 'RAIL', level: 0, voltage: '1.2 V', conceptName: null },
  ],
  edges: [{ from: 'a', to: 'b', type: 'POWERS', label: null }],
  sequence: [],
  sources: [],
};

function setup(opts: { generate: StructuredGenerator['generate']; requesterIsOwner?: boolean; ownerContent?: boolean }) {
  const calls: { ready?: unknown; waiting?: [Date, string]; failed?: string; enqueued: [number, string][]; ctx?: GenerationContext } = { enqueued: [] };
  const schematic: Schematic = { id: 's1', sessionId: 'ses', kind: 'POWER_TREE', status: 'PENDING', statusReason: null, title: null, graph: null, mermaid: null, dot: null, wavedrom: null, retryAt: null, requestedBy: 'u1', createdAt: NOW, updatedAt: NOW };
  const content: SessionContent = { sessionId: 'ses', title: 'Clase', topicName: 'VRM', categoryNames: ['Placas'], categoryAncestorIds: ['c1'], ownedBySystemOwner: opts.ownerContent ?? true, externalAiAllowed: true, segments: [{ idx: 0, startMs: 0, text: 'escribe a ana@example.com sobre el VRM' }], conceptNames: ['VRM phase'] };
  const store = {
    get: async () => schematic,
    markReady: async (_id: string, out: unknown) => void (calls.ready = out),
    markWaiting: async (_id: string, at: Date, reason: string) => void (calls.waiting = [at, reason]),
    markFailed: async (_id: string, reason: string) => void (calls.failed = reason),
  } as unknown as SchematicStore;
  const sessions: SessionContentSource = { forSession: async () => content, isSystemOwner: async () => opts.requesterIsOwner ?? true };
  const generator: StructuredGenerator = {
    generate: async (req, ctx) => {
      calls.ctx = ctx;
      expect(req.input['transcript']).toContain('[email]');
      return opts.generate(req, ctx);
    },
  };
  const use = new GenerateSchematic(store, sessions, { enqueue: async (_id, delay, run) => void calls.enqueued.push([delay, run]) }, generator, { now: () => NOW });
  return { use, calls };
}

describe('GenerateSchematic', () => {
  it('renders a valid graph and forces the requested kind', async () => {
    const { use, calls } = setup({ generate: async () => ({ value: graph as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run', attempts: [] }) });
    await use.execute('s1');
    expect(calls.ctx).toMatchObject({ task: 'SCHEMATIC', origin: 'OWNER' });
    expect(calls.ready).toMatchObject({ title: 'VRM', graph: { kind: 'POWER_TREE' }, aiRunId: 'run' });
    expect((calls.ready as { mermaid: string }).mermaid).toContain('a ==> b');
  });

  it('waits for AI quota and re-enqueues itself at the reset', async () => {
    const retryAt = new Date(NOW.getTime() + 3_600_000);
    const { use, calls } = setup({ generate: async () => Promise.reject(new AiUnavailable(retryAt, [])) });
    await use.execute('s1');
    expect(calls.waiting?.[0]).toEqual(retryAt);
    expect(calls.enqueued).toEqual([[3_600_000, `w${retryAt.getTime()}`]]);
    expect(calls.failed).toBeUndefined();
  });

  it('fails with a clear reason when no provider may process the content', async () => {
    const { use, calls } = setup({ generate: async () => Promise.reject(new AiUnavailable(null, [{ provider: 'claude-cli', outcome: 'SKIPPED', detail: 'EXTERNAL_AI_NOT_ALLOWED' }])) });
    await use.execute('s1');
    expect(calls.failed).toBe('Ningún proveedor de IA puede procesar este contenido');
  });

  it('an admin who is not the owner (or a classmate’s lecture) runs as MEMBER: never through the subscription CLI', async () => {
    for (const opts of [{ requesterIsOwner: false }, { ownerContent: false }]) {
      const { use, calls } = setup({ ...opts, generate: async () => ({ value: graph as never, provider: 'openrouter', modelId: 'x:free', aiRunId: 'r', attempts: [] }) });
      await use.execute('s1');
      expect(calls.ctx?.origin).toBe('MEMBER');
    }
  });
});
