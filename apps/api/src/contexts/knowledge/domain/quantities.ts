import { foldText } from './text-normalization';

/**
 * Electrical quantities in Spanish/English speech and writing (PROJECT_PROPOSAL §5.5):
 * "1,2 V", "1.2V", "uno punto dos voltios", "cien nanofaradios", "4.7 uF", "10 kilohmios".
 * Output keeps the unit as spoken (with SI prefix) and the SI base value for comparisons.
 */
export type QuantityKind = 'voltage' | 'current' | 'resistance' | 'capacitance' | 'inductance' | 'frequency' | 'power';

export interface Quantity {
  readonly quantity: QuantityKind;
  /** Value in `unit` (as written/spoken). */
  readonly value: number;
  /** Canonical unit with prefix: V, mV, nF, kΩ, MHz… */
  readonly unit: string;
  /** Value in the SI base unit (V, A, Ω, F, H, Hz, W). */
  readonly si: number;
}

const BASE: Record<string, { kind: QuantityKind; symbol: string }> = {
  v: { kind: 'voltage', symbol: 'V' },
  volt: { kind: 'voltage', symbol: 'V' },
  voltio: { kind: 'voltage', symbol: 'V' },
  a: { kind: 'current', symbol: 'A' },
  amp: { kind: 'current', symbol: 'A' },
  amperio: { kind: 'current', symbol: 'A' },
  ampere: { kind: 'current', symbol: 'A' },
  ohm: { kind: 'resistance', symbol: 'Ω' },
  ohmio: { kind: 'resistance', symbol: 'Ω' },
  'ω': { kind: 'resistance', symbol: 'Ω' },
  f: { kind: 'capacitance', symbol: 'F' },
  farad: { kind: 'capacitance', symbol: 'F' },
  faradio: { kind: 'capacitance', symbol: 'F' },
  h: { kind: 'inductance', symbol: 'H' },
  henry: { kind: 'inductance', symbol: 'H' },
  henrio: { kind: 'inductance', symbol: 'H' },
  hz: { kind: 'frequency', symbol: 'Hz' },
  hertz: { kind: 'frequency', symbol: 'Hz' },
  hercio: { kind: 'frequency', symbol: 'Hz' },
  w: { kind: 'power', symbol: 'W' },
  watt: { kind: 'power', symbol: 'W' },
  vatio: { kind: 'power', symbol: 'W' },
};

const PREFIX_SYMBOL: Record<string, { symbol: string; factor: number }> = {
  p: { symbol: 'p', factor: 1e-12 },
  pico: { symbol: 'p', factor: 1e-12 },
  n: { symbol: 'n', factor: 1e-9 },
  nano: { symbol: 'n', factor: 1e-9 },
  u: { symbol: 'µ', factor: 1e-6 },
  'µ': { symbol: 'µ', factor: 1e-6 },
  micro: { symbol: 'µ', factor: 1e-6 },
  m: { symbol: 'm', factor: 1e-3 },
  mili: { symbol: 'm', factor: 1e-3 },
  milli: { symbol: 'm', factor: 1e-3 },
  k: { symbol: 'k', factor: 1e3 },
  kilo: { symbol: 'k', factor: 1e3 },
  M: { symbol: 'M', factor: 1e6 },
  mega: { symbol: 'M', factor: 1e6 },
};

const WORDS: Record<string, number> = {
  cero: 0, zero: 0, un: 1, uno: 1, una: 1, one: 1, dos: 2, two: 2, tres: 3, three: 3, cuatro: 4, four: 4,
  cinco: 5, five: 5, seis: 6, six: 6, siete: 7, seven: 7, ocho: 8, eight: 8, nueve: 9, nine: 9,
  diez: 10, ten: 10, once: 11, eleven: 11, doce: 12, twelve: 12, quince: 15, fifteen: 15,
  veinte: 20, twenty: 20, treinta: 30, thirty: 30, cuarenta: 40, forty: 40, cincuenta: 50, fifty: 50,
  cien: 100, ciento: 100, hundred: 100, doscientos: 200, trescientos: 300, quinientos: 500, mil: 1000, thousand: 1000,
};

// Spoken: "<words> [punto|coma|point <words>] <prefix?><unit word>s?"
const NUMBER_WORD = Object.keys(WORDS).join('|');
const SPOKEN = new RegExp(
  `\\b((?:(?:${NUMBER_WORD})\\s+(?:y\\s+)?)*(?:${NUMBER_WORD}))(?:\\s+(?:punto|coma|point)\\s+((?:(?:${NUMBER_WORD})\\s+)*(?:${NUMBER_WORD})))?\\s+(pico|nano|micro|mili|milli|kilo|mega)?(voltio|volt|amperio|ampere|amp|ohmio|ohm|faradio|farad|henrio|henry|hercio|hertz|vatio|watt)s?\\b`,
  'g',
);
// Written: "1,2 V", "1.2V", "4.7 uF", "100nF", "10 kΩ", "3.3 voltios"
const WRITTEN =
  /(?<![\w.,])(\d+(?:[.,]\d+)?)\s?(p|n|u|µ|m|k|M|pico|nano|micro|mili|milli|kilo|mega)?(V|A|Ω|ohms?|ohmios?|F|H|Hz|W|voltios?|volts?|amperios?|amps?|faradios?|henrios?|hercios?|vatios?|watts?)(?![\w])/g;

function wordsToNumber(text: string): number | null {
  let total = 0;
  let current = 0;
  for (const word of text.split(/\s+/).filter((w) => w && w !== 'y')) {
    const n = WORDS[word];
    if (n === undefined) return null;
    if (n === 1000) {
      total += (current || 1) * 1000;
      current = 0;
    } else {
      current += n;
    }
  }
  return total + current;
}

function digitsAfterPoint(text: string): number | null {
  // "uno punto dos" = 1.2, "uno punto cero cinco" = 1.05, "tres punto treinta y tres" = 3.33
  const words = text.split(/\s+/).filter((w) => w && w !== 'y');
  if (words.every((w) => (WORDS[w] ?? 99) < 10)) {
    const digits = words.map((w) => WORDS[w]).join('');
    return Number(`0.${digits}`);
  }
  const n = wordsToNumber(text);
  return n === null ? null : Number(`0.${n}`);
}

function unitFor(prefixRaw: string | undefined, unitRaw: string): { kind: QuantityKind; unit: string; factor: number } | null {
  const word = unitRaw.toLowerCase().replace(/s$/, '');
  const base = BASE[word] ?? BASE[word === 'ohms' ? 'ohm' : word];
  if (!base) return null;
  if (!prefixRaw) return { kind: base.kind, unit: base.symbol, factor: 1 };
  // "M" is mega and "m" is milli only for symbols; words are unambiguous.
  const prefix = PREFIX_SYMBOL[prefixRaw.length === 1 ? prefixRaw : prefixRaw.toLowerCase()];
  if (!prefix) return null;
  return { kind: base.kind, unit: `${prefix.symbol}${base.symbol}`, factor: prefix.factor };
}

const round = (n: number) => Number(n.toPrecision(6));

export function extractQuantities(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(WRITTEN)) {
    const value = Number((m[1] ?? '').replace(',', '.'));
    const unit = unitFor(m[2], m[3] ?? '');
    // A lone "A"/"F"/"H"/"W" after a number is ambiguous in prose ("2 A" is fine, "a" never).
    if (!unit || !Number.isFinite(value)) continue;
    out.push({ quantity: unit.kind, value, unit: unit.unit, si: round(value * unit.factor) });
  }
  const spoken = foldText(text).replace(/#/g, ' ');
  for (const m of spoken.matchAll(SPOKEN)) {
    const whole = wordsToNumber(m[1] ?? '');
    if (whole === null) continue;
    const fraction = m[2] ? digitsAfterPoint(m[2]) : 0;
    if (fraction === null) continue;
    const unit = unitFor(m[3], m[4] ?? '');
    if (!unit) continue;
    const value = round(whole + fraction);
    out.push({ quantity: unit.kind, value, unit: unit.unit, si: round(value * unit.factor) });
  }
  return out;
}

/**
 * Search term for a quantity: "1.2V", "100nF", "10kΩ" (same for "uno punto dos voltios" and
 * "1,2 V"). Case is kept: "mV" and "MV" are different units.
 */
export const quantityTerm = (q: Quantity): string => `${q.value}${q.unit}`;
