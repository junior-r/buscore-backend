/**
 * Text normalization shared by grounding, merging and glossary lookups: Unicode NFKC, lower case,
 * accents removed, punctuation turned into spaces, whitespace collapsed. Deterministic and pure.
 */
export function foldText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}#]+/gu, ' ')
    .trim();
}

/** Key for name/alias matching ("Fase del VRM" and "fase  del vrm" collide). */
export const nameKey = (name: string): string => foldText(name).slice(0, 160);

const QUOTE_CHARS = `"'\`«»“”„‘’‚‹›`;

/**
 * Removes wrapping quotes the models add around evidence ("\"cada fase…\"", «…», nested), seen
 * in the Phase 0 spike, then trims.
 */
export function stripWrappingQuotes(text: string): string {
  let s = text.trim();
  for (;;) {
    const first = s.at(0);
    const last = s.at(-1);
    if (s.length >= 2 && first !== undefined && last !== undefined && QUOTE_CHARS.includes(first) && QUOTE_CHARS.includes(last)) {
      s = s.slice(1, -1).trim();
    } else if (s.length >= 1 && first !== undefined && QUOTE_CHARS.includes(first) && !s.slice(1).split('').some((c) => QUOTE_CHARS.includes(c))) {
      s = s.slice(1).trim(); // unbalanced opening quote
    } else {
      return s;
    }
  }
}
