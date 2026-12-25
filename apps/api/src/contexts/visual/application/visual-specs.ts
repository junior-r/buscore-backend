import type { z } from 'zod';
import { groundEvidence } from '../../knowledge/application';
import { placeBsg, validBsgSchema, type Bsg } from '../domain/bsg';
import { toDot, toMermaid, toWaveDrom } from '../domain/renderers';
import {
  componentsProblems,
  componentsSchema,
  diagnosticFlowProblems,
  diagnosticFlowSchema,
  diagnosticFlowToMermaid,
  isGraphKind,
  mindMapProblems,
  mindMapSchema,
  mindMapToMermaid,
  timelineProblems,
  timelineSchema,
  timeTimeline,
  type VisualKind,
} from '../domain/study-visuals';
import { simulationProblems, simulationSchema, timeSimulation, type Simulation } from '../domain/simulation';
import type { SessionContent, VisualOutput, VisualStatusCode } from './ports/visual.ports';

/**
 * How each visual kind is generated: prompt, output schema (Zod + structural rules, so the gateway
 * repairs once) and the deterministic step from the validated answer to what is stored. `build`
 * returns a code + reason instead of output when the answer is unusable (e.g. nothing grounded).
 */
export interface VisualSpec<T> {
  readonly prompt: { readonly id: string; readonly version: string };
  readonly schemaName: string;
  readonly schema: z.ZodType<T>;
  build(value: T, session: SessionContent): VisualOutput | { readonly unusable: string; readonly code: VisualStatusCode };
}

const withRules = <S extends z.ZodType>(schema: S, rules: (value: z.infer<S>) => string[]) =>
  schema.superRefine((value, ctx) => {
    for (const message of rules(value as z.infer<S>)) ctx.addIssue({ code: 'custom', message });
  }) as unknown as z.ZodType<z.infer<S>>;

/** Quote → cleaned quote when it is grounded in the cited lines, else null. */
const grounder = (session: SessionContent) => {
  const text = new Map(session.segments.map((x) => [x.idx, x.text]));
  return (evidence: { segmentFrom: number; segmentTo: number; quote: string }) => {
    const check = groundEvidence(evidence, text);
    return check.grounded ? check.quote : null;
  };
};

/** Circuit graphs: node evidence is kept only when grounded, with its class time (v3 asks for it; v4 adds symbol and package). */
const graph: VisualSpec<Bsg> = {
  prompt: { id: 'schematic-extraction', version: 'v4' },
  schemaName: 'bsg_v1',
  schema: validBsgSchema,
  build: (g, session) => ({ title: g.title, graph: placeBsg(g, session.segments, grounder(session)), content: null, mermaid: toMermaid(g), dot: toDot(g), wavedrom: toWaveDrom(g) }),
};

const mindMap: VisualSpec<z.infer<typeof mindMapSchema>> = {
  prompt: { id: 'mind-map', version: 'v1' },
  schemaName: 'mindmap_v1',
  schema: withRules(mindMapSchema, mindMapProblems),
  build: (m) => ({ title: m.title, graph: null, content: m, mermaid: mindMapToMermaid(m), dot: null, wavedrom: null }),
};

const diagnosticFlow: VisualSpec<z.infer<typeof diagnosticFlowSchema>> = {
  prompt: { id: 'diagnostic-flow', version: 'v1' },
  schemaName: 'diagflow_v1',
  schema: withRules(diagnosticFlowSchema, diagnosticFlowProblems),
  build: (f) => ({ title: f.title, graph: null, content: f, mermaid: diagnosticFlowToMermaid(f), dot: null, wavedrom: null }),
};

const timeline = (session: SessionContent): VisualSpec<z.infer<typeof timelineSchema>> => ({
  prompt: { id: 'class-timeline', version: 'v1' },
  schemaName: 'timeline_v1',
  schema: withRules(timelineSchema, (t) => timelineProblems(t, session.segments.at(-1)?.idx ?? 0)),
  build: (t, s) => ({ title: t.title, graph: null, content: timeTimeline(t, s.segments), mermaid: null, dot: null, wavedrom: null }),
});

/** Components keep only grounded evidence (the quote must be in the cited lines). */
const components: VisualSpec<z.infer<typeof componentsSchema>> = {
  prompt: { id: 'key-components', version: 'v2' },
  schemaName: 'components_v1',
  schema: withRules(componentsSchema, componentsProblems),
  build: (c, session) => {
    const text = new Map(session.segments.map((s) => [s.idx, s.text]));
    const startOf = new Map(session.segments.map((s) => [s.idx, s.startMs]));
    const grounded = c.components.flatMap((item) => {
      const check = groundEvidence(item.evidence, text);
      return check.grounded ? [{ ...item, evidence: { ...item.evidence, quote: check.quote }, startMs: startOf.get(Math.min(item.evidence.segmentFrom, item.evidence.segmentTo)) ?? 0 }] : [];
    });
    if (grounded.length === 0) return { code: 'NOT_GROUNDED', unusable: 'Ningún componente propuesto por la IA está respaldado por la transcripción' };
    return { title: c.title, graph: null, content: { ...c, components: grounded }, mermaid: null, dot: null, wavedrom: null };
  },
};

/**
 * Topic simulation: steps are timed from their line ranges; a piece keeps its quote only when it
 * is grounded in the cited lines (otherwise it stays, without a jump to the audio).
 */
const simulation = (session: SessionContent): VisualSpec<Simulation> => ({
  prompt: { id: 'topic-simulation', version: 'v2' },
  schemaName: 'sim_v1',
  schema: withRules(simulationSchema, (s) => simulationProblems(s, session.segments.at(-1)?.idx ?? 0)),
  build: (s, ses) => ({ title: s.title, graph: null, content: timeSimulation(s, ses.segments, grounder(ses)), mermaid: null, dot: null, wavedrom: null }),
});

/** The spec for a kind (the timeline's and simulation's rules depend on the session's last line). */
export function visualSpec(kind: VisualKind, session: SessionContent): VisualSpec<unknown> {
  if (isGraphKind(kind)) return graph as VisualSpec<unknown>;
  switch (kind) {
    case 'MIND_MAP':
      return mindMap as VisualSpec<unknown>;
    case 'DIAGNOSTIC_FLOW':
      return diagnosticFlow as VisualSpec<unknown>;
    case 'CLASS_TIMELINE':
      return timeline(session) as VisualSpec<unknown>;
    case 'KEY_COMPONENTS':
      return components as VisualSpec<unknown>;
    case 'SIMULATION':
      return simulation(session) as VisualSpec<unknown>;
  }
}
