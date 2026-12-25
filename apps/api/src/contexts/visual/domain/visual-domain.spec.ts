import { describe, expect, it } from 'vitest';
import { bsgProblems, placeBsg, storedBsg, validBsgSchema, type Bsg } from './bsg';
import { toDot, toMermaid, toWaveDrom } from './renderers';

const tree: Bsg = {
  schema: 'bsg.v1',
  kind: 'POWER_TREE',
  title: 'Árbol de alimentación de la CPU',
  nodes: [
    { id: 'psu12v', label: 'PSU 12 V', type: 'RAIL', symbol: null, package: null, level: 0, voltage: '12 V', conceptName: null, evidence: null },
    { id: 'vrm', label: 'VRM "fase"', type: 'STAGE', symbol: null, package: null, level: 0, voltage: null, conceptName: 'VRM phase', evidence: null },
    { id: 'vcore', label: 'VCORE', type: 'RAIL', symbol: null, package: null, level: 1, voltage: '1.2 V', conceptName: 'VCORE', evidence: null },
  ],
  edges: [
    { from: 'psu12v', to: 'vrm', type: 'POWERS', label: null },
    { from: 'vrm', to: 'vcore', type: 'POWERS', label: 'buck <PWM>' },
  ],
  sequence: [],
  sources: [{ segmentFrom: 1, segmentTo: 3 }],
};

const sequence: Bsg = {
  ...tree,
  kind: 'POWER_SEQUENCE',
  title: 'S5 → S0',
  edges: [],
  nodes: [{ id: 'pch', label: 'PCH', type: 'IC', symbol: null, package: null, level: 0, voltage: null, conceptName: null, evidence: null }],
  sequence: [
    { order: 1, signal: '5VSB', event: 'RISES', after: null },
    { order: 2, signal: 'RSMRST#', event: 'DEASSERTS', after: '5VSB' },
    { order: 3, signal: 'PWR_BTN#', event: 'PULSES_LOW', after: null },
    { order: 4, signal: 'SLP_S3#', event: 'DEASSERTS', after: 'PWR_BTN#' },
    { order: 5, signal: 'VCORE', event: 'RISES', after: 'SLP_S3#' },
  ],
};

describe('BSG validation', () => {
  it('accepts a well-formed graph', () => {
    expect(bsgProblems(tree)).toEqual([]);
    expect(validBsgSchema.safeParse(tree).success).toBe(true);
  });

  it('reports duplicate ids, dangling edges, self-loops and unordered sequences', () => {
    const bad: Bsg = {
      ...sequence,
      nodes: [...tree.nodes, tree.nodes[0]!],
      edges: [
        { from: 'vrm', to: 'ghost', type: 'POWERS', label: null },
        { from: 'vrm', to: 'vrm', type: 'FEEDS', label: null },
      ],
      sequence: [sequence.sequence[1]!, sequence.sequence[0]!],
    };
    expect(bsgProblems(bad)).toEqual([
      'duplicate node id "psu12v"',
      'edges[0].to "ghost" is not a node',
      'edges[1] is a self-loop',
      'sequence[1].order must be greater than the previous step',
    ]);
    expect(validBsgSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects more than 40 nodes (cognitive-load rule) and bad ids', () => {
    const many = { ...tree, nodes: Array.from({ length: 41 }, (_, i) => ({ ...tree.nodes[0]!, id: `n${i}` })), edges: [] };
    expect(validBsgSchema.safeParse(many).success).toBe(false);
    expect(validBsgSchema.safeParse({ ...tree, nodes: [{ ...tree.nodes[0]!, id: 'Bad Id' }] }).success).toBe(false);
  });
});

describe('renderers', () => {
  it('Mermaid: shapes by type, levels as subgraphs, escaped labels', () => {
    expect(toMermaid(tree)).toBe(
      [
        'flowchart LR',
        '  subgraph level_0["Nivel 0"]',
        '    psu12v(["PSU 12 V (12 V)"])',
        '    vrm[["VRM \'fase\'"]]',
        '  end',
        '  subgraph level_1["Nivel 1"]',
        '    vcore(["VCORE (1.2 V)"])',
        '  end',
        '  psu12v ==> vrm',
        '  vrm ==>|"buck ＜PWM＞"| vcore',
        '',
      ].join('\n'),
    );
  });

  it('DOT: escaped, deterministic', () => {
    const dot = toDot(tree);
    expect(dot).toContain('vrm [label="VRM \\"fase\\"", shape=box];');
    expect(dot).toContain('psu12v -> vrm [label="powers", penwidth=2];');
    expect(toDot(tree)).toBe(dot);
  });

  it('WaveDrom: idle levels, active-low names and pulses', () => {
    expect(toWaveDrom(tree)).toBeNull();
    expect(toWaveDrom(sequence)).toEqual({
      head: { text: 'S5 → S0' },
      signal: [
        { name: '5VSB', wave: '01....' },
        { name: 'RSMRST#', wave: '0.1...' },
        { name: 'PWR_BTN#', wave: '1..01.' },
        { name: 'SLP_S3#', wave: '0...1.' },
        { name: 'VCORE', wave: '0....1' },
      ],
    });
  });
});

describe('node evidence', () => {
  const g: Bsg = {
    schema: 'bsg.v1',
    kind: 'POWER_TREE',
    title: 'VRM',
    nodes: [
      { id: 'vrm', label: 'VRM', type: 'STAGE', symbol: null, package: null, level: 0, voltage: null, conceptName: null, evidence: { segmentFrom: 2, segmentTo: 3, quote: '«el VRM baja a 1.2 V»' } },
      { id: 'cpu', label: 'CPU', type: 'IC', symbol: null, package: null, level: 0, voltage: null, conceptName: null, evidence: { segmentFrom: 1, segmentTo: 1, quote: 'inventado' } },
      { id: 'ram', label: 'RAM', type: 'IC', symbol: null, package: null, level: 0, voltage: null, conceptName: null, evidence: null },
    ],
    edges: [
      { from: 'vrm', to: 'cpu', type: 'POWERS', label: null },
      { from: 'vrm', to: 'ram', type: 'POWERS', label: null },
    ],
    sequence: [],
    sources: [],
  };

  it('keeps grounded evidence with its class time, drops the rest', () => {
    const segments = [0, 1, 2, 3].map((idx) => ({ idx, startMs: idx * 1000 }));
    const placed = placeBsg(g, segments, (e) => (e.quote.includes('VRM') ? 'el VRM baja a 1.2 V' : null));
    expect(placed.nodes.map((n) => [n.id, n.startMs, n.evidence?.quote ?? null])).toEqual([
      ['vrm', 2000, 'el VRM baja a 1.2 V'],
      ['cpu', null, null],
      ['ram', null, null],
    ]);
  });

  it('reports evidence ranges that end before they start', () => {
    const bad = { ...g, nodes: [{ ...g.nodes[0]!, evidence: { segmentFrom: 4, segmentTo: 3, quote: 'x' } }, g.nodes[1]!, g.nodes[2]!] };
    expect(bsgProblems(bad)).toContain('node "vrm" evidence ends before it starts');
  });

  it('reads graphs stored before node evidence existed', () => {
    const legacy = { ...g, nodes: g.nodes.map(({ evidence: _e, ...n }) => n) };
    expect(storedBsg(legacy)?.nodes.every((n) => n.evidence === null && n.startMs === null)).toBe(true);
    expect(storedBsg(null)).toBeNull();
  });
});
