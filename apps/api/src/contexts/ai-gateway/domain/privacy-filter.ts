/**
 * Privacy filter applied before any external AI call (PROJECT_PROPOSAL §5.15): e-mail addresses,
 * phone numbers and URLs with credentials are masked. Speaker names are replaced by the caller
 * (it knows the speakers) with `relabelSpeakers`. Pure and deterministic.
 */
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
// 8+ digits with optional separators, optionally with a leading + (international). Part numbers
// (IRF3205) and quantities (1.2 V) never match: they start with letters or have < 8 digits.
const PHONE = /(?<![\p{L}\p{N}])\+?\d(?:[\s().-]?\d){7,14}(?![\p{L}\p{N}])/gu;
const URL_WITH_USERINFO = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@[^\s]+/gi;

export function redactText(text: string): string {
  return text.replace(URL_WITH_USERINFO, '[url]').replace(EMAIL, '[email]').replace(PHONE, '[teléfono]');
}

/**
 * Maps diarization labels (SPEAKER_00…) or real names to neutral roles: the speaker with the most
 * words is "Profesor", the others "Estudiante 1", "Estudiante 2"…
 */
export function relabelSpeakers(segments: readonly { readonly speaker: string | null; readonly text: string }[]): Map<string, string> {
  const words = new Map<string, number>();
  for (const s of segments) {
    if (!s.speaker) continue;
    words.set(s.speaker, (words.get(s.speaker) ?? 0) + s.text.split(/\s+/).length);
  }
  const ordered = [...words.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return new Map(ordered.map(([speaker], i) => [speaker, i === 0 ? 'Profesor' : `Estudiante ${i}`]));
}
