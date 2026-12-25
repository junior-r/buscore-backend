import { describe, expect, it } from 'vitest';
import { simulationProblems, simulationSchema, timeSimulation, type Simulation } from './simulation';

const piece = (id: string): Simulation['pieces'][number] => ({
  id,
  label: id.toUpperCase(),
  type: 'SIGNAL',
  symbol: null, package: null,
  role: 'r',
  notes: null,
  value: null,
  conceptName: null,
  evidence: null,
});
const step = (id: string, from: number, to: number, extra: Partial<Simulation['steps'][number]> = {}): Simulation['steps'][number] => ({
  id,
  title: id,
  narration: 'n',
  phase: null,
  active: [],
  flows: [],
  readings: [],
  segmentFrom: from,
  segmentTo: to,
  ...extra,
});
const sim = (over: Partial<Simulation> = {}): Simulation => ({
  schema: 'sim.v1',
  title: 'Encendido',
  topic: 'Secuencia de encendido',
  pieces: [piece('b_plus'), piece('kbc'), piece('rsmrst')],
  links: [
    { id: 'l1', from: 'b_plus', to: 'kbc', type: 'POWERS', label: null },
    { id: 'l2', from: 'kbc', to: 'rsmrst', type: 'SIGNAL', label: null },
  ],
  steps: [step('b_plus_up', 0, 1, { active: ['b_plus'], flows: [{ link: 'l1', state: 'ON' }], readings: [{ piece: 'b_plus', text: '19 V' }] }), step('rsmrst', 2, 3, { active: ['kbc', 'rsmrst'] })],
  ...over,
});

describe('sim.v1', () => {
  it('accepts a valid simulation', () => {
    expect(simulationSchema.safeParse(sim()).success).toBe(true);
    expect(simulationProblems(sim(), 10)).toEqual([]);
  });

  it('reports dangling references, duplicates and self-loops', () => {
    const bad = sim({
      pieces: [piece('b_plus'), piece('b_plus'), piece('kbc')],
      links: [
        { id: 'l1', from: 'b_plus', to: 'ghost', type: 'POWERS', label: null },
        { id: 'l2', from: 'kbc', to: 'kbc', type: 'SIGNAL', label: null },
      ],
      steps: [step('a', 0, 0, { active: ['nope'], flows: [{ link: 'l9', state: 'ON' }], readings: [{ piece: 'nope', text: '1 V' }] }), step('b', 1, 1)],
    });
    expect(simulationProblems(bad, 10)).toEqual([
      'duplicate piece id "b_plus"',
      'links[0].to "ghost" is not a piece',
      'links[1] is a self-loop',
      'steps[0].active "nope" is not a piece',
      'steps[0].flows "l9" is not a link',
      'steps[0].readings "nope" is not a piece',
    ]);
  });

  it('checks line ranges and step order', () => {
    const bad = sim({ steps: [step('a', 4, 3), step('b', 2, 20)] });
    expect(simulationProblems(bad, 10)).toEqual([
      'steps[0] ends before it starts',
      'steps[1].segmentTo 20 is past the last line (10)',
      'steps[1] must not start before steps[0]',
    ]);
  });

  it('times steps and keeps only grounded piece evidence', () => {
    const s = sim({ pieces: [{ ...piece('b_plus'), evidence: { segmentFrom: 1, segmentTo: 1, quote: '«B+ llega del adaptador»' } }, { ...piece('kbc'), evidence: { segmentFrom: 2, segmentTo: 2, quote: 'x' } }, piece('rsmrst')] });
    const segments = [0, 1, 2, 3].map((idx) => ({ idx, startMs: idx * 1000 }));
    const timed = timeSimulation(s, segments, (e) => (e.quote.includes('B+') ? 'B+ llega del adaptador' : null));
    expect(timed.steps.map((x) => [x.startMs, x.endMs])).toEqual([
      [0, 2000],
      [2000, 3000],
    ]);
    expect(timed.pieces.map((p) => [p.id, p.startMs, p.evidence?.quote ?? null])).toEqual([
      ['b_plus', 1000, 'B+ llega del adaptador'],
      ['kbc', null, null],
      ['rsmrst', null, null],
    ]);
  });
});
