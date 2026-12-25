import { z } from 'zod';
import { COMPONENT_PACKAGES, COMPONENT_SYMBOLS } from './component-symbols';

/**
 * BusCore Schematic Graph v1 (PROJECT_PROPOSAL §5.4): the source of truth for diagrams. LLMs
 * produce it; deterministic renderers turn it into Mermaid, Graphviz DOT and WaveDrom. Optional
 * values are nullable (strict JSON Schema requires every property).
 */
export const SCHEMATIC_KINDS = ['BLOCK', 'POWER_TREE', 'POWER_SEQUENCE', 'SIGNAL_FLOW', 'STAGE_TOPOLOGY'] as const;
export type SchematicKind = (typeof SCHEMATIC_KINDS)[number];

export const NODE_TYPES = ['RAIL', 'IC', 'STAGE', 'COMPONENT', 'SIGNAL', 'CONNECTOR', 'BLOCK'] as const;
export const EDGE_TYPES = ['POWERS', 'SIGNAL', 'ENABLES', 'FEEDS', 'PART_OF'] as const;
export const SEQUENCE_EVENTS = ['RISES', 'FALLS', 'ASSERTS', 'DEASSERTS', 'PULSES_LOW', 'PULSES_HIGH'] as const;

/** Cognitive-load rule (§5.4): bigger graphs are split, not drawn. */
export const MAX_NODES = 40;
const ID = /^[a-z][a-z0-9_]{0,31}$/;

export const bsgSchema = z
  .object({
    schema: z.literal('bsg.v1'),
    kind: z.enum(SCHEMATIC_KINDS),
    title: z.string().min(1).max(200),
    nodes: z
      .array(
        z.object({
          id: z.string().regex(ID).describe('lower_snake_case, unique'),
          label: z.string().min(1).max(60),
          type: z.enum(NODE_TYPES),
          symbol: z.enum(COMPONENT_SYMBOLS).nullable().describe('Schematic symbol for discrete components and ICs, else null'),
          package: z.enum(COMPONENT_PACKAGES).nullable().describe('Physical package when the class says or it is obvious (e.g. TO_252 for a VRM MOSFET), else null'),
          level: z.number().int().min(0).max(3).describe('0 = top level; deeper levels are details'),
          voltage: z.string().max(20).nullable().describe('e.g. "1.2 V", "5 V"'),
          conceptName: z.string().max(160).nullable().describe('Name of a concept from the list, when the node is one'),
          evidence: z
            .object({ segmentFrom: z.number().int().min(0), segmentTo: z.number().int().min(0), quote: z.string().min(1).max(300) })
            .nullable()
            .describe('Exact words from the transcript about this node and their line numbers, or null'),
        }),
      )
      .min(1)
      .max(MAX_NODES),
    edges: z
      .array(
        z.object({
          from: z.string().regex(ID),
          to: z.string().regex(ID),
          type: z.enum(EDGE_TYPES),
          label: z.string().max(60).nullable(),
        }),
      )
      .max(80),
    sequence: z
      .array(
        z.object({
          order: z.number().int().min(1),
          signal: z.string().min(1).max(40),
          event: z.enum(SEQUENCE_EVENTS),
          after: z.string().max(40).nullable(),
        }),
      )
      .max(30)
      .describe('Power sequence steps (POWER_SEQUENCE only; empty otherwise)'),
    sources: z.array(z.object({ segmentFrom: z.number().int().min(0), segmentTo: z.number().int().min(0) })).max(10),
  })
  .meta({ title: 'bsg.v1' });

export type Bsg = z.infer<typeof bsgSchema>;
type Evidence = NonNullable<Bsg['nodes'][number]['evidence']>;

/** A graph as stored and served: each node with the class time of its grounded evidence. */
export interface PlacedBsg extends Omit<Bsg, 'nodes'> {
  readonly nodes: (Bsg['nodes'][number] & { readonly startMs: number | null })[];
}

/**
 * Keeps a node's evidence only when `ground` accepts its quote (returns the cleaned quote) and
 * adds the class time of the first cited line; other nodes stay, without a jump to the audio.
 */
export function placeBsg(g: Bsg, segments: readonly { readonly idx: number; readonly startMs: number }[], ground: (e: Evidence) => string | null): PlacedBsg {
  const startOf = new Map(segments.map((s) => [s.idx, s.startMs]));
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      const quote = n.evidence ? ground(n.evidence) : null;
      if (!n.evidence || quote === null) return { ...n, evidence: null, startMs: null };
      return { ...n, evidence: { ...n.evidence, quote }, startMs: startOf.get(Math.min(n.evidence.segmentFrom, n.evidence.segmentTo)) ?? null };
    }),
  };
}

/** Graphs stored before node evidence (v3) or symbols/packages (v4) existed read with nulls. */
export function storedBsg(raw: unknown): PlacedBsg | null {
  if (raw === null || typeof raw !== 'object') return null;
  const g = raw as PlacedBsg;
  return { ...g, nodes: g.nodes.map((n) => ({ ...n, symbol: n.symbol ?? null, package: n.package ?? null, evidence: n.evidence ?? null, startMs: n.startMs ?? null })) };
}

/**
 * Structural rules Zod cannot express per field (§5.4 validation rules). Returns human-readable
 * problems; an LLM answer with problems goes back for one repair through the gateway.
 */
export function bsgProblems(g: Bsg): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const n of g.nodes) {
    if (ids.has(n.id)) problems.push(`duplicate node id "${n.id}"`);
    ids.add(n.id);
    if (n.evidence && n.evidence.segmentTo < n.evidence.segmentFrom) problems.push(`node "${n.id}" evidence ends before it starts`);
  }
  g.edges.forEach((e, i) => {
    if (!ids.has(e.from)) problems.push(`edges[${i}].from "${e.from}" is not a node`);
    if (!ids.has(e.to)) problems.push(`edges[${i}].to "${e.to}" is not a node`);
    if (e.from === e.to) problems.push(`edges[${i}] is a self-loop`);
  });
  for (let i = 1; i < g.sequence.length; i += 1) {
    if (g.sequence[i]!.order <= g.sequence[i - 1]!.order) problems.push(`sequence[${i}].order must be greater than the previous step`);
  }
  if (g.kind === 'POWER_SEQUENCE' && g.sequence.length < 2) problems.push('a POWER_SEQUENCE needs at least 2 sequence steps');
  if (g.kind !== 'POWER_SEQUENCE' && g.edges.length === 0 && g.nodes.length > 1) problems.push('nodes are not connected');
  return problems;
}

/** BSG schema with the structural rules as refinements (used as the gateway's output schema). */
export const validBsgSchema = bsgSchema.superRefine((g, ctx) => {
  for (const message of bsgProblems(g)) ctx.addIssue({ code: 'custom', message });
});
