import { extractQuantities, quantityTerm } from './quantities';

/**
 * Electronics term normalization (PROJECT_PROPOSAL §5.5, indexing step 3). Exact technical tokens
 * that embeddings blur: part numbers, rails, active-low signals, component values. The same
 * function runs on chunks (stored in `transcript_chunks.terms`) and on search queries, so both
 * sides normalize identically. Deterministic, no I/O.
 */

/** Words that look like part numbers in Spanish speech ("las 2000", "mp3") but are not. */
const NOT_PART_PREFIXES = new Set(['las', 'los', 'del', 'con', 'por', 'una', 'uno', 'mas', 'sin', 'son', 'que', 'mp', 'top', 'año', 'ano', 'pag', 'tel', 'nro', 'num']);

/** Known power-sequencing signals that are written without the active-low suffix. */
const KNOWN_SIGNALS = new Set(['PWROK', 'PWRGD', 'PGOOD', 'PG', 'VR_EN', 'VR_READY', 'VRHOT', 'PROCHOT', 'ALL_SYS_PWRGD', 'SYS_PWROK', 'PCH_PWROK', 'DPWROK', 'RSMRST', 'PLTRST', 'BATLOW', 'ACOK', 'ACIN', 'CHGEN']);
/** Rails named by their function rather than a voltage. */
const RAIL = /^(V(CORE|CCIO|DDQ|CCSA|TT|CCGT|CCST|CCPLL|CCIN|PP|SB|IN|OUT|BAT|CC|DD|SS)|\d+VSB|\d+V\d*_?(S[0-5]|ALW|SUS|RUN|MAIN|STBY|DUAL|A))$/;

const PART_NUMBER = /\b([A-Za-z]{2,5})[\s-]?(\d{2,5})([A-Za-z]{0,3})\b/g;
/** Uppercase identifiers with underscores or an active-low marker: SLP_S3#, PWR_BTN_N, PP3V3_S5. */
const IDENTIFIER = /(?<![\w#])([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[A-Z][A-Z0-9]{1,15})(#|_N\b|_L\b)?/g;
const PP_RAIL = /\bPP\d+V\d+(?:_[A-Z0-9]+)*\b/gi;

/**
 * Active-low signals are stored twice, `SLP_S3#` and `SLP_S3`, because speech and transcripts
 * often drop the marker; a query in either form then matches.
 */
function normalizeSignal(raw: string, suffix: string | undefined): string[] {
  const upper = raw.toUpperCase();
  const lowSuffix = suffix === '#' || suffix === '_N' || suffix === '_L' || (raw.includes('_') && raw === upper && /_(N|L)$/.test(upper));
  if (lowSuffix) {
    const bare = upper.replace(/_(N|L)$/, '');
    return [`${bare}#`, bare];
  }
  return normalizePlain(raw, upper);
}

function normalizePlain(raw: string, upper: string): string[] {
  if (RAIL.test(upper) || KNOWN_SIGNALS.has(upper)) return [upper];
  // Other multi-part identifiers (SLP_S3, PWR_BTN): keep only when written in capitals in the
  // source, so ordinary words joined by an underscore do not become terms.
  if (raw.includes('_') && raw === upper && /[A-Z]/.test(upper)) return [upper];
  return [];
}

/** Part numbers (IRF3205, RT8894A, "irf 3205"), uppercase-normalized and joined. */
export function extractPartNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PART_NUMBER)) {
    const [whole, letters = '', digits = '', tail = ''] = m;
    const separated = whole.length > letters.length + digits.length + tail.length;
    // "las 2000": with a space, only accept capitals as written ("IRF 3205").
    if (separated && letters !== letters.toUpperCase()) continue;
    if (NOT_PART_PREFIXES.has(letters.toLowerCase())) continue;
    out.push(`${letters}${digits}${tail}`.toUpperCase());
  }
  return out;
}

/** Rails and signals: PP3V3_S5, VCORE, 5VSB, SLP_S3# (active-low _N/_L normalized to #, plus the bare name). */
export function extractSignals(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PP_RAIL)) out.push(m[0].toUpperCase());
  for (const m of text.matchAll(IDENTIFIER)) {
    out.push(...normalizeSignal(m[1] ?? '', m[2]));
  }
  for (const m of text.matchAll(/\b(\d+)\s?VSB\b/gi)) out.push(`${m[1]}VSB`);
  // Rails spoken/written in mixed case ("Vcore", "vddq").
  for (const m of text.matchAll(/\bv(core|ccio|ddq|ccsa|ccgt|tt)\b/gi)) out.push(`V${(m[1] ?? '').toUpperCase()}`);
  return out;
}

/** All normalized terms of a text, unique, in first-seen order. */
export function extractTerms(text: string): string[] {
  const terms = [...extractPartNumbers(text), ...extractSignals(text), ...extractQuantities(text).map(quantityTerm)];
  return [...new Set(terms)].slice(0, 200);
}
