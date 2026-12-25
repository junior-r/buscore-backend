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
    { id: 'a', label: 'A', type: 'IC', symbol: null, package: null, level: 0, voltage: null, conceptName: null, evidence: null },
    { id: 'b', label: 'B', type: 'RAIL', symbol: null, package: null, level: 0, voltage: '1.2 V', conceptName: null, evidence: null },
  ],
  edges: [{ from: 'a', to: 'b', type: 'POWERS', label: null }],
  sequence: [],
  sources: [],
};

function setup(opts: { generate: StructuredGenerator['generate']; requesterIsOwner?: boolean; ownerContent?: boolean; kind?: Schematic['kind']; segments?: SessionContent['segments'] }) {
  const calls: { ready?: unknown; waiting?: [Date, string]; failed?: string; code?: string; enqueued: [number, string][]; ctx?: GenerationContext } = { enqueued: [] };
  const schematic: Schematic = { id: 's1', sessionId: 'ses', kind: opts.kind ?? 'POWER_TREE', status: 'PENDING', statusReason: null, statusCode: null, title: null, focus: null, graph: null, content: null, mermaid: null, dot: null, wavedrom: null, retryAt: null, requestedBy: 'u1', createdAt: NOW, updatedAt: NOW };
  const content: SessionContent = { sessionId: 'ses', title: 'Clase', topicName: 'VRM', categoryNames: ['Placas'], categoryAncestorIds: ['c1'], ownedBySystemOwner: opts.ownerContent ?? true, externalAiAllowed: true, segments: opts.segments ?? [{ idx: 0, startMs: 0, text: 'escribe a ana@example.com sobre el VRM' }], conceptNames: ['VRM phase'] };
  const store = {
    get: async () => schematic,
    markReady: async (_id: string, out: unknown) => void (calls.ready = out),
    markWaiting: async (_id: string, at: Date, reason: string) => void (calls.waiting = [at, reason]),
    markFailed: async (_id: string, code: string, reason: string) => {
      calls.code = code;
      calls.failed = reason;
    },
  } as unknown as SchematicStore;
  const sessions: SessionContentSource = { forSession: async () => content, isSystemOwner: async () => opts.requesterIsOwner ?? true };
  const generator: StructuredGenerator = {
    generate: async (req, ctx) => {
      calls.ctx = ctx;
      expect(req.input['transcript']).toContain('[email]');
      return opts.generate(req, ctx);
    },
  };
  const use = new GenerateSchematic(store, sessions, { enqueue: async (_id, delay, run) => void calls.enqueued.push([delay, run]), enqueueSuggestions: async () => undefined }, generator, { now: () => NOW });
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
    expect(calls.code).toBe('AI_NO_PROVIDER');
  });

  it('an admin who is not the owner (or a classmate’s lecture) runs as MEMBER: never through the subscription CLI', async () => {
    for (const opts of [{ requesterIsOwner: false }, { ownerContent: false }]) {
      const { use, calls } = setup({ ...opts, generate: async () => ({ value: graph as never, provider: 'openrouter', modelId: 'x:free', aiRunId: 'r', attempts: [] }) });
      await use.execute('s1');
      expect(calls.ctx?.origin).toBe('MEMBER');
    }
  });

  const SEGMENTS = [
    { idx: 0, startMs: 0, text: 'hoy vemos el VRM, escribe a ana@example.com' },
    { idx: 1, startMs: 4000, text: 'el MOSFET de lado alto se calienta cuando está en corto' },
    { idx: 2, startMs: 9000, text: 'la bobina guarda energía entre conmutaciones' },
  ];
  const component = (name: string, quote: string, segment: number) => ({
    name,
    symbol: 'MOSFET_N',
    partNumber: null,
    role: 'r',
    whyCritical: 'w',
    typicalValues: null,
    failureSymptoms: null,
    howToTest: null,
    evidence: { segmentFrom: segment, segmentTo: segment, quote },
  });

  it('key components keep only grounded evidence, with the class time of the quote', async () => {
    const value = { schema: 'components.v1', title: 'Componentes', components: [component('MOSFET alto', 'el MOSFET de lado alto se calienta', 1), component('Diodo', 'el diodo zener protege la entrada', 2)] };
    const { use, calls } = setup({ kind: 'KEY_COMPONENTS', segments: SEGMENTS, generate: async () => ({ value: value as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run', attempts: [] }) });
    await use.execute('s1');
    const ready = calls.ready as { content: { components: { name: string; startMs: number }[] }; graph: unknown; mermaid: unknown };
    expect(ready.graph).toBeNull();
    expect(ready.content.components.map((c) => [c.name, c.startMs])).toEqual([['MOSFET alto', 4000]]);
  });

  it('fails when no component is grounded', async () => {
    const value = { schema: 'components.v1', title: 'Componentes', components: [component('Diodo', 'el diodo zener protege la entrada', 2)] };
    const { use, calls } = setup({ kind: 'KEY_COMPONENTS', segments: SEGMENTS, generate: async () => ({ value: value as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run', attempts: [] }) });
    await use.execute('s1');
    expect(calls.failed).toMatch(/respaldado por la transcripción/);
    expect(calls.code).toBe('NOT_GROUNDED');
  });

  it('class timeline gets the class times of its lines; mind maps get Mermaid', async () => {
    const timeline = { schema: 'timeline.v1', title: 'Clase', sections: [{ title: 'Intro', summary: 's', segmentFrom: 0, segmentTo: 0, keyTerms: [] }, { title: 'MOSFET', summary: 's', segmentFrom: 1, segmentTo: 2, keyTerms: [] }] };
    const t = setup({ kind: 'CLASS_TIMELINE', segments: SEGMENTS, generate: async () => ({ value: timeline as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run', attempts: [] }) });
    await t.use.execute('s1');
    expect((t.calls.ready as { content: { sections: { startMs: number; endMs: number }[] } }).content.sections.map((x) => [x.startMs, x.endMs])).toEqual([
      [0, 4000],
      [4000, 9000],
    ]);

    const map = { schema: 'mindmap.v1', title: 'VRM', root: 'VRM', branches: [{ label: 'Fases', children: [] }, { label: 'Bobina', children: [] }] };
    const m = setup({ kind: 'MIND_MAP', segments: SEGMENTS, generate: async (req) => {
      expect(req.promptId).toBe('mind-map');
      return { value: map as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run', attempts: [] };
    } });
    await m.use.execute('s1');
    expect((m.calls.ready as { mermaid: string }).mermaid).toMatch(/^mindmap\n {2}root\(\(VRM\)\)/);
  });

  it('a simulation gets timed steps and keeps piece evidence only when grounded', async () => {
    const piece = (id: string, evidence: { segmentFrom: number; segmentTo: number; quote: string } | null) => ({
      id,
      label: id.toUpperCase(),
      type: 'COMPONENT',
      symbol: null,
      role: 'r',
      notes: null,
      value: null,
      conceptName: null,
      evidence,
    });
    const step = (id: string, from: number, to: number) => ({ id, title: id, narration: 'n', phase: null, active: ['mosfet'], flows: [{ link: 'l1', state: 'ON' }], readings: [], segmentFrom: from, segmentTo: to });
    const value = {
      schema: 'sim.v1',
      title: 'Conmutación',
      topic: 'Fase del VRM',
      pieces: [piece('mosfet', { segmentFrom: 1, segmentTo: 1, quote: 'el MOSFET de lado alto se calienta' }), piece('bobina', { segmentFrom: 0, segmentTo: 0, quote: 'la bobina explota con humo' })],
      links: [{ id: 'l1', from: 'mosfet', to: 'bobina', type: 'POWERS', label: null }],
      steps: [step('conduce', 1, 1), step('guarda', 2, 2)],
    };
    const { use, calls } = setup({
      kind: 'SIMULATION',
      segments: SEGMENTS,
      generate: async (req) => {
        expect(req.promptId).toBe('topic-simulation');
        expect(req.schemaName).toBe('sim_v1');
        return { value: value as never, provider: 'claude-cli', modelId: 'sonnet', aiRunId: 'run', attempts: [] };
      },
    });
    await use.execute('s1');
    const ready = calls.ready as { graph: unknown; mermaid: unknown; content: { pieces: { id: string; startMs: number | null; evidence: unknown }[]; steps: { startMs: number; endMs: number }[] } };
    expect(ready.graph).toBeNull();
    expect(ready.mermaid).toBeNull();
    expect(ready.content.steps.map((x) => [x.startMs, x.endMs])).toEqual([
      [4000, 9000],
      [9000, 9000],
    ]);
    expect(ready.content.pieces.map((p) => [p.id, p.startMs, p.evidence === null])).toEqual([
      ['mosfet', 4000, false],
      ['bobina', null, true],
    ]);
  });
});
