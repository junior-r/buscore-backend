import { describe, expect, it } from 'vitest';
import {
  componentsProblems,
  diagnosticFlowProblems,
  diagnosticFlowSchema,
  diagnosticFlowToMermaid,
  isGraphKind,
  mindMapProblems,
  mindMapToMermaid,
  suggestionsProblems,
  timelineProblems,
  timeTimeline,
  type DiagnosticFlow,
  type MindMap,
} from './study-visuals';

const step = (id: string, type: 'CHECK' | 'ACTION' | 'RESULT', links: Partial<Record<'yes' | 'no' | 'next', string>> = {}) => ({
  id,
  type,
  text: id,
  measure: null,
  expected: null,
  yes: links.yes ?? null,
  no: links.no ?? null,
  next: links.next ?? null,
  segment: null,
});

const flow = (steps: DiagnosticFlow['steps']): DiagnosticFlow => ({ schema: 'diagflow.v1', title: 'No enciende', symptom: 'La placa no enciende', steps });

describe('diagnostic flow', () => {
  const good = flow([step('check_3vsb', 'CHECK', { yes: 'check_pson', no: 'fix_psu' }), step('check_pson', 'CHECK', { yes: 'ok', no: 'fix_sio' }), step('fix_psu', 'RESULT'), step('fix_sio', 'RESULT'), step('ok', 'RESULT')]);

  it('accepts a tree that always ends in a result', () => {
    expect(diagnosticFlowSchema.parse(good)).toEqual(good);
    expect(diagnosticFlowProblems(good)).toEqual([]);
  });

  it('rejects missing branches, dangling ids, results that continue and cycles', () => {
    expect(diagnosticFlowProblems(flow([step('a', 'CHECK', { yes: 'b' }), step('b', 'RESULT'), step('c', 'RESULT')]))).toContain('CHECK step "a" needs both yes and no');
    expect(diagnosticFlowProblems(flow([step('a', 'ACTION', { next: 'zz' }), step('b', 'RESULT'), step('c', 'RESULT')]))).toContain('step "a".next "zz" is not a step');
    expect(diagnosticFlowProblems(flow([step('a', 'ACTION', { next: 'b' }), step('b', 'RESULT', { next: 'a' }), step('c', 'RESULT')]))).toContain('RESULT step "b" ends the flow (next must be null)');
    const loop = flow([step('a', 'ACTION', { next: 'b' }), step('b', 'CHECK', { yes: 'a', no: 'c' }), step('c', 'RESULT')]);
    expect(diagnosticFlowProblems(loop)).toEqual(['the flow has a cycle; it must always move towards a result']);
  });

  it('renders checks as diamonds with Sí/No edges and escapes labels', () => {
    const out = diagnosticFlowToMermaid(flow([{ ...step('a', 'CHECK', { yes: 'b', no: 'c' }), text: '¿Hay 3VSB? {x}', expected: '3.3 V' }, step('b', 'RESULT'), step('c', 'RESULT')]));
    expect(out).toContain('a{"¿Hay 3VSB? x<br/>Esperado 3.3 V"}');
    expect(out).toContain('a -->|Sí| b');
    expect(out).toContain('a -->|No| c');
    expect(out).toContain('symptom --> a');
  });
});

describe('mind map', () => {
  const map: MindMap = {
    schema: 'mindmap.v1',
    title: 'VRM',
    root: 'VRM (CPU)',
    branches: [
      { label: 'Fases', children: [{ label: 'MOSFET alto', children: [{ label: 'Rds(on)' }] }] },
      { label: 'Controlador', children: [] },
    ],
  };

  it('renders an indented mindmap with ids and no shape syntax inside labels', () => {
    expect(mindMapToMermaid(map)).toBe('mindmap\n  root((VRM CPU))\n    n1[Fases]\n      n2(MOSFET alto)\n        n3[Rds on]\n    n4[Controlador]\n');
  });

  it('caps the size', () => {
    const big: MindMap = { ...map, branches: Array.from({ length: 7 }, () => ({ label: 'b', children: Array.from({ length: 6 }, () => ({ label: 'c', children: [{ label: 'd' }, { label: 'e' }] })) })) };
    expect(mindMapProblems(map)).toEqual([]);
    expect(mindMapProblems(big)[0]).toMatch(/keep it at 60 or fewer/);
  });
});

describe('timeline', () => {
  const t = {
    schema: 'timeline.v1' as const,
    title: 'Clase',
    sections: [
      { title: 'Intro', summary: 's', segmentFrom: 0, segmentTo: 1, keyTerms: [] },
      { title: 'VRM', summary: 's', segmentFrom: 2, segmentTo: 3, keyTerms: ['VCORE'] },
    ],
  };

  it('needs increasing, in-range sections', () => {
    expect(timelineProblems(t, 3)).toEqual([]);
    expect(timelineProblems(t, 2)).toEqual(['sections[1].segmentTo 3 is past the last line (2)']);
    expect(timelineProblems({ ...t, sections: [t.sections[1]!, t.sections[0]!] }, 3)).toContain('sections[1] must start after sections[0]');
  });

  it('turns line numbers into class times', () => {
    const timed = timeTimeline(t, [0, 1, 2, 3].map((idx) => ({ idx, startMs: idx * 1000 })));
    expect(timed.sections.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 2000],
      [2000, 3000],
    ]);
  });
});

describe('components and suggestions', () => {
  it('rejects duplicates', () => {
    const c = { name: 'Bobina', symbol: 'INDUCTOR' as const, package: null, partNumber: null, role: 'r', whyCritical: 'w', typicalValues: null, failureSymptoms: null, howToTest: null, evidence: { segmentFrom: 0, segmentTo: 0, quote: 'q' } };
    expect(componentsProblems({ schema: 'components.v1', title: 't', components: [c, { ...c, name: 'bobina' }] })).toEqual(['component "bobina" appears twice']);
    const s = { kind: 'MIND_MAP' as const, title: 't', reason: 'r', focus: null };
    expect(suggestionsProblems({ schema: 'visual-suggestions.v1', suggestions: [s, s] })).toEqual(['suggest each kind at most once']);
  });

  it('tells graph kinds from study kinds', () => {
    expect(isGraphKind('POWER_TREE')).toBe(true);
    expect(isGraphKind('MIND_MAP')).toBe(false);
  });
});
