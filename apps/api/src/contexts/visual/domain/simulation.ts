import { z } from 'zod';
import { EDGE_TYPES, NODE_TYPES } from './bsg';
import { COMPONENT_PACKAGES, COMPONENT_SYMBOLS } from './component-symbols';

/**
 * Topic simulation (sim.v1): the pieces a class talks about (rails, ICs, signals, components),
 * how they connect, and the steps the teacher walks through (power-on, a signal path, a divider),
 * each step tied to the moment of the class that explains it. Clients animate it like a circuit
 * simulator and jump the player to each step. Optional values are nullable (strict JSON Schema).
 */
const ID = /^[a-z][a-z0-9_]{0,31}$/;
const id = z.string().regex(ID).describe('lower_snake_case, unique');
const segment = z.number().int().min(0).describe('Transcript line number (in brackets) this is based on');

export const LINK_STATES = ['ON', 'OFF', 'PULSE'] as const;
export const MAX_PIECES = 24;
export const MAX_STEPS = 20;

export const simulationSchema = z
  .object({
    schema: z.literal('sim.v1'),
    title: z.string().min(1).max(200),
    topic: z.string().min(1).max(120).describe('The topic of the class this simulation explains'),
    pieces: z
      .array(
        z.object({
          id,
          label: z.string().min(1).max(60).describe('As said in class, e.g. "KBC", "B+", "R1 10 kΩ"'),
          type: z.enum(NODE_TYPES),
          symbol: z.enum(COMPONENT_SYMBOLS).nullable().describe('Schematic symbol for discrete components, else null'),
          package: z.enum(COMPONENT_PACKAGES).nullable().describe('Physical package when the class says or it is obvious, else null'),
          role: z.string().min(1).max(200).describe('What it does here'),
          notes: z.string().max(200).nullable().describe('What the class says about it (values, failures, how to measure)'),
          value: z.string().max(40).nullable().describe('Nominal value when stated, e.g. "3.3 V", "10 kΩ"'),
          conceptName: z.string().max(160).nullable().describe('Name of a concept from the list, when the piece is one'),
          evidence: z
            .object({ segmentFrom: segment, segmentTo: segment, quote: z.string().min(1).max(300) })
            .nullable()
            .describe('Exact words from the transcript about this piece'),
        }),
      )
      .min(2)
      .max(MAX_PIECES),
    links: z
      .array(z.object({ id, from: id, to: id, type: z.enum(EDGE_TYPES), label: z.string().max(60).nullable() }))
      .max(40),
    steps: z
      .array(
        z.object({
          id,
          title: z.string().min(1).max(80),
          narration: z.string().min(1).max(300).describe('One or two sentences: what happens in this step'),
          phase: z.string().max(80).nullable().describe('Part of the class / phase, e.g. "Standby", "Encendido"'),
          active: z.array(id).max(MAX_PIECES).describe('Pieces active (powered, asserted, conducting) in this step'),
          flows: z.array(z.object({ link: id, state: z.enum(LINK_STATES) })).max(40).describe('Links whose signal changes in this step'),
          readings: z.array(z.object({ piece: id, text: z.string().min(1).max(60) })).max(12).describe('Values to show, e.g. "3.3 V"'),
          segmentFrom: segment,
          segmentTo: segment,
        }),
      )
      .min(2)
      .max(MAX_STEPS)
      .describe('Steps in the order the class explains them'),
  })
  .meta({ title: 'sim.v1' });
export type Simulation = z.infer<typeof simulationSchema>;

/** Structural rules (one repair through the gateway): references, ids, ranges, order. */
export function simulationProblems(s: Simulation, lastSegment: number): string[] {
  const problems: string[] = [];
  const unique = (what: string, ids: readonly string[]) => {
    const seen = new Set<string>();
    for (const x of ids) {
      if (seen.has(x)) problems.push(`duplicate ${what} id "${x}"`);
      seen.add(x);
    }
    return seen;
  };
  const pieces = unique('piece', s.pieces.map((p) => p.id));
  const links = unique('link', s.links.map((l) => l.id));
  unique('step', s.steps.map((x) => x.id));
  const range = (where: string, from: number, to: number) => {
    if (to < from) problems.push(`${where} ends before it starts`);
    if (to > lastSegment) problems.push(`${where}.segmentTo ${to} is past the last line (${lastSegment})`);
  };
  s.pieces.forEach((p, i) => p.evidence && range(`pieces[${i}].evidence`, p.evidence.segmentFrom, p.evidence.segmentTo));
  s.links.forEach((l, i) => {
    if (!pieces.has(l.from)) problems.push(`links[${i}].from "${l.from}" is not a piece`);
    if (!pieces.has(l.to)) problems.push(`links[${i}].to "${l.to}" is not a piece`);
    if (l.from === l.to) problems.push(`links[${i}] is a self-loop`);
  });
  s.steps.forEach((step, i) => {
    range(`steps[${i}]`, step.segmentFrom, step.segmentTo);
    for (const a of step.active) if (!pieces.has(a)) problems.push(`steps[${i}].active "${a}" is not a piece`);
    for (const f of step.flows) if (!links.has(f.link)) problems.push(`steps[${i}].flows "${f.link}" is not a link`);
    for (const r of step.readings) if (!pieces.has(r.piece)) problems.push(`steps[${i}].readings "${r.piece}" is not a piece`);
    const prev = s.steps[i - 1];
    if (prev && step.segmentFrom < prev.segmentFrom) problems.push(`steps[${i}] must not start before steps[${i - 1}]`);
  });
  return problems;
}

/** As stored and served: steps with class times; pieces with grounded evidence and its time. */
export interface TimedSimulation extends Omit<Simulation, 'pieces' | 'steps'> {
  readonly pieces: (Simulation['pieces'][number] & { readonly startMs: number | null })[];
  readonly steps: (Simulation['steps'][number] & { readonly startMs: number; readonly endMs: number })[];
}

/**
 * Adds class times and keeps only grounded piece evidence: `ground` checks a quote against the
 * cited lines (pieces whose quote does not match keep everything but the evidence, so they show
 * no jump). Steps are timed from their line range, like the class timeline.
 */
export function timeSimulation(
  s: Simulation,
  segments: readonly { readonly idx: number; readonly startMs: number }[],
  ground: (evidence: NonNullable<Simulation['pieces'][number]['evidence']>) => string | null,
): TimedSimulation {
  const startOf = new Map(segments.map((x) => [x.idx, x.startMs]));
  const last = segments.at(-1)?.startMs ?? 0;
  return {
    ...s,
    pieces: s.pieces.map((p) => {
      const quote = p.evidence ? ground(p.evidence) : null;
      if (!p.evidence || quote === null) return { ...p, evidence: null, startMs: null };
      return { ...p, evidence: { ...p.evidence, quote }, startMs: startOf.get(Math.min(p.evidence.segmentFrom, p.evidence.segmentTo)) ?? null };
    }),
    steps: s.steps.map((x) => ({
      ...x,
      startMs: startOf.get(x.segmentFrom) ?? 0,
      endMs: startOf.get(x.segmentTo + 1) ?? startOf.get(x.segmentTo) ?? last,
    })),
  };
}

/** Simulations stored before packages existed (sim.v1 from topic-simulation@v1) read with nulls. */
export function storedSimulation(raw: TimedSimulation): TimedSimulation {
  return { ...raw, pieces: raw.pieces.map((p) => ({ ...p, package: p.package ?? null })) };
}
