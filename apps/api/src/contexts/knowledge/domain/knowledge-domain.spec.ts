import { describe, expect, it } from 'vitest';
import { extractPartNumbers, extractSignals, extractTerms } from './electronics-terms';
import { groundAll, groundEvidence, GROUNDING_THRESHOLD, ratio } from './grounding';
import { extractQuantities, quantityTerm } from './quantities';
import { foldText, nameKey, stripWrappingQuotes } from './text-normalization';
import { glossaryFromConcepts, glossaryPairs, singleToken } from './glossary';

describe('text normalization', () => {
  it('folds case, accents and punctuation', () => {
    expect(foldText('  Señal  “PWR_OK”, ¿listo? ')).toBe('senal pwr ok listo');
    expect(nameKey('Fase del VRM')).toBe(nameKey('fase   del  vrm'));
  });

  it('strips wrapping quotes added by models (Phase 0 spike finding)', () => {
    expect(stripWrappingQuotes('"cada fase tiene dos MOSFET"')).toBe('cada fase tiene dos MOSFET');
    expect(stripWrappingQuotes('«"cada fase"»')).toBe('cada fase');
    expect(stripWrappingQuotes('"sin cierre')).toBe('sin cierre');
    expect(stripWrappingQuotes('dijo "hola" ahí')).toBe('dijo "hola" ahí');
  });
});

describe('electronics terms', () => {
  it('finds part numbers in several spellings', () => {
    expect(extractPartNumbers('cambia el IRF3205 y el rt8894a, también IRF 3205')).toEqual(['IRF3205', 'RT8894A', 'IRF3205']);
  });

  it('ignores Spanish words followed by numbers', () => {
    expect(extractPartNumbers('las 2000 placas y los 300 MOSFET del año 2026')).toEqual([]);
  });

  it('normalizes rails and active-low signals', () => {
    const signals = extractSignals('PP3V3_S5 sube, luego SLP_S3# y PWR_BTN_N; VCORE y Vcore, 5VSB, 3 VSB, PWROK');
    expect(signals).toEqual(expect.arrayContaining(['PP3V3_S5', 'SLP_S3#', 'SLP_S3', 'PWR_BTN#', 'PWR_BTN', 'VCORE', '5VSB', '3VSB', 'PWROK']));
    expect(signals).not.toContain('MOSFET');
  });

  it('does not turn ordinary capitals into terms', () => {
    expect(extractTerms('El MOSFET del VRM y la CPU')).toEqual([]);
  });

  it('collects terms once, query and document sides alike', () => {
    expect(extractTerms('IRF3205 en VCORE a 1,2 V, IRF3205 otra vez')).toEqual(['IRF3205', 'VCORE', '1.2V']);
    expect(extractTerms('¿qué voltaje da VCORE? uno punto dos voltios')).toEqual(['VCORE', '1.2V']);
  });
});

describe('quantities', () => {
  it('parses written values with decimal comma and SI prefixes', () => {
    const q = extractQuantities('1,2 V en VCORE, 100nF, 4.7 uF, 10 kΩ, 3.3 voltios y 500 mV');
    expect(q.map(quantityTerm)).toEqual(['1.2V', '100nF', '4.7µF', '10kΩ', '3.3V', '500mV']);
    expect(q[1]).toMatchObject({ quantity: 'capacitance', si: 1e-7 });
    expect(q[5]).toMatchObject({ quantity: 'voltage', si: 0.5 });
  });

  it('parses Spanish and English number words', () => {
    expect(extractQuantities('uno punto dos voltios').map(quantityTerm)).toEqual(['1.2V']);
    expect(extractQuantities('cien nanofaradios').map(quantityTerm)).toEqual(['100nF']);
    expect(extractQuantities('tres punto tres voltios y cinco amperios').map(quantityTerm)).toEqual(['3.3V', '5A']);
    expect(extractQuantities('twelve volts').map(quantityTerm)).toEqual(['12V']);
  });

  it('keeps milli and mega apart', () => {
    expect(extractQuantities('5 MHz y 5 mV').map(quantityTerm)).toEqual(['5MHz', '5mV']);
  });
});

describe('grounding', () => {
  const segments = new Map<number, string>([
    [40, 'Bueno, sigamos con el regulador.'],
    [41, 'Cada fase tiene dos MOSFET, el del lado alto y el del lado bajo,'],
    [42, 'y una bobina a la salida.'],
    [43, 'El controlador PWM decide cuánto conduce cada uno.'],
  ]);

  it('accepts a quote wrapped in extra quotes (spike finding) and ignores accents/case', () => {
    const g = groundEvidence({ segmentFrom: 41, segmentTo: 42, quote: '"cada fase tiene dos mosfet y una bobina"' }, segments);
    expect(g.quote).toBe('cada fase tiene dos mosfet y una bobina');
    expect(g.score).toBe(1);
    expect(g.grounded).toBe(true);
  });

  it('tolerates an off-by-one segment citation and small spelling differences', () => {
    const g = groundEvidence({ segmentFrom: 42, segmentTo: 42, quote: 'el controlador PWM decide cuanto conducen' }, segments);
    expect(g.grounded).toBe(true);
    expect(g.score).toBeGreaterThanOrEqual(GROUNDING_THRESHOLD);
  });

  it('rejects invented quotes, missing segments, tiny quotes and whole-lecture ranges', () => {
    expect(groundEvidence({ segmentFrom: 41, segmentTo: 41, quote: 'el VRM usa ocho fases con drivers integrados' }, segments).grounded).toBe(false);
    expect(groundEvidence({ segmentFrom: 90, segmentTo: 91, quote: 'cada fase tiene dos MOSFET' }, segments).grounded).toBe(false);
    expect(groundEvidence({ segmentFrom: 41, segmentTo: 41, quote: 'cada fase' }, segments).grounded).toBe(false);
    expect(groundEvidence({ segmentFrom: 0, segmentTo: 400, quote: 'cada fase tiene dos MOSFET' }, segments).grounded).toBe(false);
  });

  it('a concept is grounded when any evidence is', () => {
    const r = groundAll(
      [
        { segmentFrom: 1, segmentTo: 1, quote: 'nada que ver aquí' },
        { segmentFrom: 41, segmentTo: 41, quote: 'el del lado alto y el del lado bajo' },
      ],
      segments,
    );
    expect(r.grounded).toBe(true);
    expect(r.best).toBe(1);
  });

  it('ratio is the indel similarity', () => {
    expect(ratio('mosfet', 'mosfet')).toBe(1);
    expect(ratio('mosfet', 'mosfets')).toBeCloseTo(12 / 13);
    expect(ratio('', 'x')).toBe(0);
  });
});

describe('glossary from verified concepts', () => {
  it('links single-word names and aliases both ways', () => {
    expect(glossaryPairs('Inductor', ['bobina', 'Choke'])).toEqual([
      { termKey: 'inductor', canonical: 'bobina' },
      { termKey: 'inductor', canonical: 'choke' },
      { termKey: 'bobina', canonical: 'inductor' },
      { termKey: 'bobina', canonical: 'choke' },
      { termKey: 'choke', canonical: 'inductor' },
      { termKey: 'choke', canonical: 'bobina' },
    ]);
  });

  it('ignores multi-word names, stop words, numbers, short tokens and duplicates by folding', () => {
    expect(glossaryPairs('VRM phase', ['fase del VRM', 'del', '12', 'ab', 'Fase'])).toEqual([]);
    expect(glossaryPairs('Condensador', ['condensador', 'CONDENSADOR'])).toEqual([]);
    expect(glossaryPairs('Diodo', ['díodo', 'diode'])).toEqual([
      { termKey: 'diodo', canonical: 'diode' },
      { termKey: 'diode', canonical: 'diodo' },
    ]);
  });

  it('caps suspicious concepts and deduplicates across concepts', () => {
    const many = glossaryPairs('alpha', ['bravo', 'charlie', 'delta', 'echoes', 'foxtrot', 'golf', 'hotel']);
    expect(new Set(many.map((p) => p.termKey)).size).toBe(6);
    expect(glossaryFromConcepts([{ canonicalName: 'Inductor', aliases: ['bobina'] }, { canonicalName: 'bobina', aliases: ['inductor'] }])).toHaveLength(2);
    expect(singleToken('SLP_S3#')).toBeNull(); // underscores split words: never a synonym
  });
});
