import { z } from 'zod';
import { SCHEMATIC_KINDS, type SchematicKind } from './bsg';
import { COMPONENT_PACKAGES, COMPONENT_SYMBOLS } from './component-symbols';
import type { TimedSimulation } from './simulation';

/**
 * Study visuals beyond circuit graphs: a mind map, a diagnostic decision flow, the class timeline,
 * the class's key components and a topic simulation (sim.v1, `simulation.ts`). Each kind has its own LLM output schema (validated with Zod +
 * structural rules, one repair through the gateway) and, where it makes sense, a deterministic
 * Mermaid renderer. Optional values are nullable (strict JSON Schema requires every property).
 */
export const STUDY_KINDS = ['MIND_MAP', 'DIAGNOSTIC_FLOW', 'CLASS_TIMELINE', 'KEY_COMPONENTS', 'SIMULATION'] as const;
export type StudyKind = (typeof STUDY_KINDS)[number];

/** Every kind a session visual can have: the BSG circuit graphs plus the study visuals. */
export const VISUAL_KINDS = [...SCHEMATIC_KINDS, ...STUDY_KINDS] as const;
export type VisualKind = SchematicKind | StudyKind;

export const isGraphKind = (kind: VisualKind): kind is SchematicKind => (SCHEMATIC_KINDS as readonly string[]).includes(kind);

const ID = /^[a-z][a-z0-9_]{0,31}$/;
const segment = z.number().int().min(0).describe('Transcript line number (in brackets) this is based on');

// --- Mind map -------------------------------------------------------------------------------

const leaf = z.object({ label: z.string().min(1).max(60) });
const branch = z.object({ label: z.string().min(1).max(60), children: z.array(leaf).max(6) });

export const mindMapSchema = z
  .object({
    schema: z.literal('mindmap.v1'),
    title: z.string().min(1).max(200),
    root: z.string().min(1).max(60).describe('The central idea of the class'),
    branches: z
      .array(z.object({ label: z.string().min(1).max(60), children: z.array(branch).max(6) }))
      .min(2)
      .max(7)
      .describe('Main ideas; each with up to 6 sub-ideas, each with up to 6 details'),
  })
  .meta({ title: 'mindmap.v1' });
export type MindMap = z.infer<typeof mindMapSchema>;

export const MAX_MIND_MAP_NODES = 60;

export function mindMapProblems(m: MindMap): string[] {
  const count = 1 + m.branches.reduce((n, b) => n + 1 + b.children.reduce((k, c) => k + 1 + c.children.length, 0), 0);
  return count > MAX_MIND_MAP_NODES ? [`the mind map has ${count} nodes; keep it at ${MAX_MIND_MAP_NODES} or fewer`] : [];
}

// --- Diagnostic flow ------------------------------------------------------------------------

export const FLOW_STEP_TYPES = ['CHECK', 'ACTION', 'RESULT'] as const;

export const diagnosticFlowSchema = z
  .object({
    schema: z.literal('diagflow.v1'),
    title: z.string().min(1).max(200),
    symptom: z.string().min(1).max(160).describe('The fault this flow diagnoses, e.g. "La placa no enciende"'),
    steps: z
      .array(
        z.object({
          id: z.string().regex(ID).describe('lower_snake_case, unique; the first step is the start'),
          type: z.enum(FLOW_STEP_TYPES).describe('CHECK = yes/no question; ACTION = do something; RESULT = conclusion'),
          text: z.string().min(1).max(120),
          measure: z.string().max(120).nullable().describe('What to measure and where, when the step is a measurement'),
          expected: z.string().max(60).nullable().describe('Expected value, e.g. "5 V", "0.4–0.7 V en modo diodo"'),
          yes: z.string().regex(ID).nullable().describe('CHECK only: next step when the answer is yes'),
          no: z.string().regex(ID).nullable().describe('CHECK only: next step when the answer is no'),
          next: z.string().regex(ID).nullable().describe('ACTION only: the step after it'),
          segment: segment.nullable(),
        }),
      )
      .min(3)
      .max(25),
  })
  .meta({ title: 'diagflow.v1' });
export type DiagnosticFlow = z.infer<typeof diagnosticFlowSchema>;

export function diagnosticFlowProblems(f: DiagnosticFlow): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of f.steps) {
    if (ids.has(s.id)) problems.push(`duplicate step id "${s.id}"`);
    ids.add(s.id);
  }
  const target = (from: string, field: string, to: string | null) => {
    if (to !== null && !ids.has(to)) problems.push(`step "${from}".${field} "${to}" is not a step`);
    if (to === from) problems.push(`step "${from}".${field} points to itself`);
  };
  for (const s of f.steps) {
    if (s.type === 'CHECK' && (s.yes === null || s.no === null)) problems.push(`CHECK step "${s.id}" needs both yes and no`);
    if (s.type !== 'CHECK' && (s.yes !== null || s.no !== null)) problems.push(`only CHECK steps have yes/no ("${s.id}")`);
    if (s.type === 'RESULT' && s.next !== null) problems.push(`RESULT step "${s.id}" ends the flow (next must be null)`);
    target(s.id, 'yes', s.yes);
    target(s.id, 'no', s.no);
    target(s.id, 'next', s.next);
  }
  if (!f.steps.some((s) => s.type === 'RESULT')) problems.push('the flow needs at least one RESULT step');
  if (problems.length === 0 && hasCycle(f)) problems.push('the flow has a cycle; it must always move towards a result');
  return problems;
}

function hasCycle(f: DiagnosticFlow): boolean {
  const next = new Map(f.steps.map((s) => [s.id, [s.yes, s.no, s.next].filter((x): x is string => x !== null)]));
  const state = new Map<string, 'open' | 'done'>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 'open') return true;
    if (state.get(id) === 'done') return false;
    state.set(id, 'open');
    const cyclic = (next.get(id) ?? []).some(visit);
    state.set(id, 'done');
    return cyclic;
  };
  return f.steps.some((s) => visit(s.id));
}

// --- Class timeline -------------------------------------------------------------------------

export const timelineSchema = z
  .object({
    schema: z.literal('timeline.v1'),
    title: z.string().min(1).max(200),
    sections: z
      .array(
        z.object({
          title: z.string().min(1).max(80),
          summary: z.string().min(1).max(300).describe('One or two sentences: what was explained'),
          segmentFrom: segment,
          segmentTo: segment,
          keyTerms: z.array(z.string().min(1).max(40)).max(5),
        }),
      )
      .min(2)
      .max(20)
      .describe('Topics in the order they were explained; sections do not overlap'),
  })
  .meta({ title: 'timeline.v1' });
export type Timeline = z.infer<typeof timelineSchema>;

export function timelineProblems(t: Timeline, lastSegment: number): string[] {
  const problems: string[] = [];
  t.sections.forEach((s, i) => {
    if (s.segmentTo < s.segmentFrom) problems.push(`sections[${i}] ends before it starts`);
    if (s.segmentTo > lastSegment) problems.push(`sections[${i}].segmentTo ${s.segmentTo} is past the last line (${lastSegment})`);
    const prev = t.sections[i - 1];
    if (prev && s.segmentFrom <= prev.segmentFrom) problems.push(`sections[${i}] must start after sections[${i - 1}]`);
  });
  return problems;
}

/** Timeline as stored and served: each section with its start/end time in the class audio. */
export interface TimedTimeline extends Timeline {
  readonly sections: (Timeline['sections'][number] & { readonly startMs: number; readonly endMs: number })[];
}

export function timeTimeline(t: Timeline, segments: readonly { readonly idx: number; readonly startMs: number }[]): TimedTimeline {
  const startOf = new Map(segments.map((s) => [s.idx, s.startMs]));
  const last = segments.at(-1)?.startMs ?? 0;
  return {
    ...t,
    sections: t.sections.map((s) => ({
      ...s,
      startMs: startOf.get(s.segmentFrom) ?? 0,
      endMs: startOf.get(s.segmentTo + 1) ?? startOf.get(s.segmentTo) ?? last,
    })),
  };
}

// --- Key components -------------------------------------------------------------------------

export { COMPONENT_SYMBOLS } from './component-symbols';

export const componentsSchema = z
  .object({
    schema: z.literal('components.v1'),
    title: z.string().min(1).max(200),
    components: z
      .array(
        z.object({
          name: z.string().min(1).max(80).describe('As said in class, e.g. "MOSFET de lado alto"'),
          symbol: z.enum(COMPONENT_SYMBOLS),
          package: z.enum(COMPONENT_PACKAGES).nullable().describe('Physical package when the class says or it is obvious, else null'),
          partNumber: z.string().max(40).nullable(),
          role: z.string().min(1).max(200).describe('What it does in this circuit'),
          whyCritical: z.string().min(1).max(200).describe('Why it matters for diagnosis or repair'),
          typicalValues: z.string().max(120).nullable(),
          failureSymptoms: z.string().max(200).nullable(),
          howToTest: z.string().max(200).nullable(),
          evidence: z.object({ segmentFrom: segment, segmentTo: segment, quote: z.string().min(1).max(300) }).describe('Exact words from the transcript'),
        }),
      )
      .min(1)
      .max(8)
      .describe('Only the most important or critical components of this class, most critical first'),
  })
  .meta({ title: 'components.v1' });
export type KeyComponents = z.infer<typeof componentsSchema>;

/** Key components as stored: only grounded ones, each with the class time of its evidence. */
export interface PlacedComponents extends KeyComponents {
  readonly components: (KeyComponents['components'][number] & { readonly startMs: number })[];
}

/** What a study visual stores in `content`. */
export type StudyContent = MindMap | DiagnosticFlow | TimedTimeline | PlacedComponents | TimedSimulation;

/** Key components stored before packages existed (key-components@v1) read with nulls. */
export function storedComponents(raw: PlacedComponents): PlacedComponents {
  return { ...raw, components: raw.components.map((c) => ({ ...c, package: c.package ?? null })) };
}

export function componentsProblems(c: KeyComponents): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const item of c.components) {
    const key = item.name.toLowerCase();
    if (seen.has(key)) problems.push(`component "${item.name}" appears twice`);
    seen.add(key);
  }
  return problems;
}

// --- Suggestions ----------------------------------------------------------------------------

export const suggestionsSchema = z
  .object({
    schema: z.literal('visual-suggestions.v1'),
    suggestions: z
      .array(
        z.object({
          kind: z.enum(VISUAL_KINDS),
          title: z.string().min(1).max(120).describe('What the visual would show, e.g. "Árbol de alimentación del VRM"'),
          reason: z.string().min(1).max(240).describe('Why this visual helps to study this class'),
          focus: z.string().max(160).nullable().describe('Part of the class to focus on, passed to the generator'),
        }),
      )
      .min(2)
      .max(5),
  })
  .meta({ title: 'visual-suggestions.v1' });
export type VisualSuggestions = z.infer<typeof suggestionsSchema>;

export function suggestionsProblems(s: VisualSuggestions): string[] {
  const kinds = s.suggestions.map((x) => x.kind);
  return new Set(kinds).size === kinds.length ? [] : ['suggest each kind at most once'];
}

// --- Renderers ------------------------------------------------------------------------------

/** Same escaping rules as the BSG renderer: model text never becomes Mermaid syntax. */
const text = (s: string) =>
  s
    .replace(/["`]/g, "'")
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[{}[\]()|#;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Mermaid `mindmap` (indentation = depth; ids keep labels free of shape syntax). */
export function mindMapToMermaid(m: MindMap): string {
  let n = 0;
  const id = () => `n${(n += 1)}`;
  const lines = ['mindmap', `  root((${text(m.root)}))`];
  for (const b of m.branches) {
    lines.push(`    ${id()}[${text(b.label)}]`);
    for (const c of b.children) {
      lines.push(`      ${id()}(${text(c.label)})`);
      for (const l of c.children) lines.push(`        ${id()}[${text(l.label)}]`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Mermaid `flowchart TD`: checks as diamonds with Sí/No edges, results as stadiums. */
export function diagnosticFlowToMermaid(f: DiagnosticFlow): string {
  const lines = ['flowchart TD', `  symptom(["${text(f.symptom)}"])`, `  symptom --> ${f.steps[0]!.id}`];
  for (const s of f.steps) {
    const detail = [s.text, s.measure, s.expected ? `Esperado ${s.expected}` : null].filter(Boolean).map((x) => text(x!));
    const label = detail.join('<br/>');
    if (s.type === 'CHECK') lines.push(`  ${s.id}{"${label}"}`);
    else if (s.type === 'RESULT') lines.push(`  ${s.id}(["${label}"])`);
    else lines.push(`  ${s.id}["${label}"]`);
  }
  for (const s of f.steps) {
    if (s.yes) lines.push(`  ${s.id} -->|Sí| ${s.yes}`);
    if (s.no) lines.push(`  ${s.id} -->|No| ${s.no}`);
    if (s.next) lines.push(`  ${s.id} --> ${s.next}`);
  }
  lines.push('  classDef check fill:#fff7e6,stroke:#d97706');
  lines.push('  classDef result fill:#ecfdf5,stroke:#059669');
  const checks = f.steps.filter((s) => s.type === 'CHECK').map((s) => s.id);
  const results = f.steps.filter((s) => s.type === 'RESULT').map((s) => s.id);
  if (checks.length) lines.push(`  class ${checks.join(',')} check`);
  if (results.length) lines.push(`  class ${results.join(',')} result`);
  return `${lines.join('\n')}\n`;
}
