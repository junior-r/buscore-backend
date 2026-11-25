/**
 * Electronics pronunciation for Spanish TTS (PROJECT_PROPOSAL §5.10): expands tokens a voice would
 * mangle. "SLP_S3#" → "S L P S 3 negado", "100nF" → "100 nanofaradios", "IRF3205" →
 * "I R F 3 2 0 5", "1,2 V" → "1,2 voltios". Deterministic, no I/O.
 */
const UNITS: Record<string, string> = {
  V: 'voltios',
  mV: 'milivoltios',
  kV: 'kilovoltios',
  A: 'amperios',
  mA: 'miliamperios',
  W: 'vatios',
  Hz: 'hercios',
  kHz: 'kilohercios',
  MHz: 'megahercios',
  F: 'faradios',
  mF: 'milifaradios',
  uF: 'microfaradios',
  µF: 'microfaradios',
  nF: 'nanofaradios',
  pF: 'picofaradios',
  H: 'henrios',
  mH: 'milihenrios',
  uH: 'microhenrios',
  µH: 'microhenrios',
  Ω: 'ohmios',
  kΩ: 'kilohmios',
  MΩ: 'megohmios',
};
/** Acronyms read as words (kept), so they are not spelled letter by letter. */
const WORDS = new Set(['MOSFET', 'MOSFETS', 'VRM', 'CPU', 'GPU', 'PCH', 'BIOS', 'LED', 'PWM', 'LDO', 'USB', 'RAM', 'DDR']);

const spell = (s: string) => s.split('').join(' ');

export function speakable(text: string): string {
  let out = text;
  // Quantities: number + unit (decimal comma or point).
  out = out.replace(/(\d+(?:[.,]\d+)?)\s?(mV|kV|mA|kHz|MHz|mF|uF|µF|nF|pF|mH|uH|µH|kΩ|MΩ|Hz|V|A|W|F|H|Ω)(?![\p{L}\d])/gu, (_, n: string, unit: string) => `${n.replace('.', ',')} ${UNITS[unit] ?? unit}`);
  // Active-low signals: SLP_S3# / PWR_BTN_N → "... negado".
  out = out.replace(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)(#|_N\b)/g, (_, name: string) => `${name.replace(/_/g, ' ')} negado`);
  // Rails/signals with underscores: PP3V3_S5 → "PP3V3 S5".
  out = out.replace(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g, (m: string) => m.replace(/_/g, ' '));
  // Part numbers and other capital+digit tokens are spelled: IRF3205 → "I R F 3 2 0 5".
  out = out.replace(/\b([A-Z]{2,5}\d{2,5}[A-Z]{0,3})\b/g, (m: string) => spell(m));
  // Remaining all-caps tokens of 2–5 letters that are not words (PG, EN, SIO) are spelled.
  out = out.replace(/\b([A-Z]{2,5})\b/g, (m: string) => (WORDS.has(m) ? m : spell(m)));
  // VCORE, VDDQ… read as "V core", "V D D Q".
  out = out.replace(/\bV (C O R E)\b/g, 'V core');
  return out.replace(/\s+/g, ' ').trim();
}
