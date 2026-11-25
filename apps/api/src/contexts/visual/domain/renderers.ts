import type { Bsg } from './bsg';

/**
 * Deterministic renderers (PROJECT_PROPOSAL §5.4): same graph, same text, so diagrams can be
 * diffed and re-rendered without another LLM call. Labels are escaped: model output never becomes
 * Mermaid/DOT syntax (clients also render Mermaid with securityLevel "strict").
 */

/** Mermaid-safe label: quotes → ', comparison signs kept readable (＜ ＞), syntax characters dropped. */
const mermaidText = (s: string) =>
  s
    .replace(/["`]/g, "'")
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[{}[\]|#;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const SHAPES: Record<Bsg['nodes'][number]['type'], [string, string]> = {
  RAIL: ['([', '])'],
  IC: ['[', ']'],
  STAGE: ['[[', ']]'],
  COMPONENT: ['(', ')'],
  SIGNAL: ['>', ']'],
  CONNECTOR: ['[/', '/]'],
  BLOCK: ['[', ']'],
};

const EDGE_ARROWS: Record<Bsg['edges'][number]['type'], string> = {
  POWERS: '==>',
  SIGNAL: '-.->',
  ENABLES: '-->',
  FEEDS: '-->',
  PART_OF: '---',
};

/** Mermaid `flowchart LR`, one subgraph per level when the graph has several levels. */
export function toMermaid(g: Bsg): string {
  const lines = ['flowchart LR'];
  const node = (n: Bsg['nodes'][number]) => {
    const [open, close] = SHAPES[n.type];
    const label = mermaidText(n.voltage ? `${n.label} (${n.voltage})` : n.label);
    return `${n.id}${open}"${label}"${close}`;
  };
  const levels = [...new Set(g.nodes.map((n) => n.level))].sort();
  if (levels.length > 1) {
    for (const level of levels) {
      lines.push(`  subgraph level_${level}["Nivel ${level}"]`);
      for (const n of g.nodes.filter((x) => x.level === level)) lines.push(`    ${node(n)}`);
      lines.push('  end');
    }
  } else {
    for (const n of g.nodes) lines.push(`  ${node(n)}`);
  }
  for (const e of g.edges) {
    const arrow = EDGE_ARROWS[e.type];
    const label = e.label ? `|"${mermaidText(e.label)}"|` : '';
    lines.push(`  ${e.from} ${arrow}${label} ${e.to}`);
  }
  return `${lines.join('\n')}\n`;
}

const dotText = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim();

/** Graphviz DOT (`rankdir=LR`, record-like boxes) for dense stage topologies. */
export function toDot(g: Bsg): string {
  const lines = [`digraph "${dotText(g.title)}" {`, '  rankdir=LR;', '  node [shape=box, style=rounded, fontname="Helvetica"];'];
  for (const n of g.nodes) {
    const label = n.voltage ? `${n.label}\\n${n.voltage}` : n.label;
    const shape = n.type === 'RAIL' ? 'ellipse' : n.type === 'SIGNAL' ? 'cds' : 'box';
    lines.push(`  ${n.id} [label="${dotText(label).replace(/\\\\n/g, '\\n')}", shape=${shape}];`);
  }
  for (const e of g.edges) {
    const style = e.type === 'SIGNAL' ? ', style=dashed' : e.type === 'POWERS' ? ', penwidth=2' : '';
    lines.push(`  ${e.from} -> ${e.to} [label="${dotText(e.label ?? e.type.toLowerCase())}"${style}];`);
  }
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

export interface WaveDrom {
  readonly signal: readonly { readonly name: string; readonly wave: string }[];
  readonly head: { readonly text: string };
}

type SeqEvent = Bsg['sequence'][number]['event'];

/** Level an event leaves the signal at; ASSERT/DEASSERT honour active-low names (SLP_S3#). */
function levelAfter(event: SeqEvent, activeLow: boolean): 0 | 1 {
  switch (event) {
    case 'RISES':
    case 'PULSES_HIGH':
      return 1;
    case 'FALLS':
    case 'PULSES_LOW':
      return 0;
    case 'ASSERTS':
      return activeLow ? 0 : 1;
    case 'DEASSERTS':
      return activeLow ? 1 : 0;
  }
}

const isPulse = (e: SeqEvent) => e === 'PULSES_LOW' || e === 'PULSES_HIGH';

/**
 * WaveDrom timing diagram from the power sequence: column 0 is the idle state, then one column
 * per step. A signal stays at its idle level (the opposite of its first event) until its step;
 * a pulse returns to the idle level on the next column.
 */
export function toWaveDrom(g: Bsg): WaveDrom | null {
  if (g.sequence.length === 0) return null;
  const columns = g.sequence.length + 1;
  const signals = [...new Set(g.sequence.map((s) => s.signal))];
  const rows = signals.map((name) => {
    const activeLow = name.endsWith('#');
    const events = new Map(g.sequence.map((s, i) => [i + 1, s] as const).filter(([, s]) => s.signal === name));
    const first = [...events.values()][0]!.event;
    const idle = (1 - levelAfter(first, activeLow)) as 0 | 1;
    const levels: number[] = [idle];
    let current: number = idle;
    let pulseFrom: number | null = null;
    for (let col = 1; col < columns; col += 1) {
      const e = events.get(col);
      if (e) {
        current = levelAfter(e.event, activeLow);
        pulseFrom = isPulse(e.event) ? 1 - current : null;
      } else if (pulseFrom !== null) {
        current = pulseFrom;
        pulseFrom = null;
      }
      levels.push(current);
    }
    const wave = levels.map((l, i) => (i > 0 && l === levels[i - 1] ? '.' : String(l))).join('');
    return { name, wave };
  });
  return { signal: rows, head: { text: g.title } };
}
