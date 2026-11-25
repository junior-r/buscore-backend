import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { groundEvidence } from '../src/contexts/knowledge/domain/grounding';
import { foldText } from '../src/contexts/knowledge/domain/text-normalization';

/**
 * Golden-set evaluation for search and concepts (PROJECT_PROPOSAL §5.8), against a running API:
 *   pnpm --filter @buscore/api eval:knowledge -- --base http://localhost:3010 --credentials ../../.dev/credentials.json --as owner
 * (or EVAL_EMAIL / EVAL_PASSWORD). Writes eval/reports/knowledge-<timestamp>.md and exits 1 when
 * a gate fails. Read-only: it only signs in and calls GET endpoints.
 */

interface Golden {
  lecture: { title: string; segments: string[] };
  grounding: { id: string; segmentFrom: number; segmentTo: number; quote: string; grounded: boolean }[];
  search: { query: string; segment: number; note?: string }[];
  concepts: { minShownGrounded: number; expected: string[][] };
}
interface Hit {
  sessionId: string;
  sessionTitle: string;
  segment: { idx: number } | null;
  segmentTo: number | null;
  matchedBy: string[];
}
interface ConceptSummary {
  id: string;
  canonicalName: string;
  status: string;
}

const GATES = { groundingAccuracy: 1, searchHitAt5: 0.9, conceptRecall: 0.6 };

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const root = resolve(__dirname, '../../../..');
  const golden = JSON.parse(readFileSync(resolve(root, 'eval/golden/knowledge.v1.json'), 'utf8')) as Golden;
  const base = (arg('base') ?? process.env['EVAL_BASE_URL'] ?? 'http://localhost:3010').replace(/\/$/, '');
  const who = arg('as') ?? 'owner';
  let email = process.env['EVAL_EMAIL'];
  let password = process.env['EVAL_PASSWORD'];
  const credentials = arg('credentials');
  if (credentials) {
    const all = JSON.parse(readFileSync(credentials, 'utf8')) as Record<string, { email: string; password: string }>;
    ({ email, password } = all[who] ?? {});
  }
  if (!email || !password) throw new Error('set EVAL_EMAIL/EVAL_PASSWORD or pass --credentials <file> --as <role>');

  const signIn = await fetch(`${base}/api/v1/auth/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, client: 'mobile' }) });
  if (!signIn.ok) throw new Error(`sign-in failed: HTTP ${signIn.status}`);
  const token = ((await signIn.json()) as { accessToken: string }).accessToken;
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  };

  // 1. Grounding (deterministic, no API).
  const segments = new Map(golden.lecture.segments.map((t, i) => [i, t]));
  const grounding = golden.grounding.map((c) => {
    const r = groundEvidence(c, segments);
    return { id: c.id, expected: c.grounded, got: r.grounded, score: r.score };
  });
  const groundingAccuracy = grounding.filter((g) => g.expected === g.got).length / grounding.length;

  // 2. Search: rank of the first hit covering the expected segment of the golden lecture.
  let sessionId: string | null = null;
  const search: { query: string; segment: number; rank: number | null; matchedBy: string[]; degraded: string[] }[] = [];
  for (const c of golden.search) {
    const res = await get<{ hits: Hit[]; degraded: string[] }>(`/api/v1/search?q=${encodeURIComponent(c.query)}&limit=10`);
    const rank = res.hits.findIndex((h) => {
      if (h.sessionTitle !== golden.lecture.title || !h.segment) return false;
      sessionId ??= h.sessionId;
      return h.segment.idx <= c.segment && c.segment <= (h.segmentTo ?? h.segment.idx);
    });
    search.push({ ...c, rank: rank >= 0 ? rank + 1 : null, matchedBy: rank >= 0 ? res.hits[rank]!.matchedBy : [], degraded: res.degraded });
  }
  const hitAt = (k: number) => search.filter((s) => s.rank !== null && s.rank <= k).length / search.length;
  const mrr = search.reduce((sum, s) => sum + (s.rank ? 1 / s.rank : 0), 0) / search.length;

  // 3. Concepts of the golden lecture: recall of expected ones, and grounding of those shown.
  const concepts: (ConceptSummary & { names: string[]; grounded: boolean })[] = [];
  if (sessionId) {
    const list = await get<{ items: ConceptSummary[] }>(`/api/v1/concepts?sessionId=${sessionId}&limit=100`);
    for (const c of list.items) {
      const d = await get<{ aliases: string[]; mentions: { groundingScore: number }[] }>(`/api/v1/concepts/${c.id}`);
      concepts.push({ ...c, names: [c.canonicalName, ...d.aliases].map(foldText), grounded: d.mentions.some((m) => m.groundingScore >= 0.8) });
    }
  }
  const matches = (alternatives: string[]) => concepts.some((c) => alternatives.map(foldText).some((a) => c.names.some((n) => n === a || n.includes(a) || a.includes(n))));
  const recall = golden.concepts.expected.filter(matches).length / golden.concepts.expected.length;
  const shown = concepts.filter((c) => c.status === 'VERIFIED');
  const shownGrounded = shown.length === 0 ? 0 : shown.filter((c) => c.grounded).length / shown.length;

  const gates = {
    groundingAccuracy: groundingAccuracy >= GATES.groundingAccuracy,
    searchHitAt5: hitAt(5) >= GATES.searchHitAt5,
    shownGrounded: shownGrounded >= golden.concepts.minShownGrounded,
    conceptRecall: recall >= GATES.conceptRecall,
  };
  const pct = (x: number) => `${(x * 100).toFixed(0)} %`;
  const ok = (b: boolean) => (b ? 'PASS' : 'FAIL');
  const report = [
    `# Knowledge evaluation — ${new Date().toISOString()}`,
    '',
    `API: ${base} as ${who}. Golden: eval/golden/knowledge.v1.json (lecture "${golden.lecture.title}").`,
    '',
    '| Metric | Value | Gate |',
    '|---|---|---|',
    `| Grounding golden accuracy | ${pct(groundingAccuracy)} (${grounding.length} cases) | ${ok(gates.groundingAccuracy)} (= 100 %) |`,
    `| Search hit@1 | ${pct(hitAt(1))} | — |`,
    `| Search hit@5 | ${pct(hitAt(5))} | ${ok(gates.searchHitAt5)} (≥ ${pct(GATES.searchHitAt5)}) |`,
    `| Search MRR | ${mrr.toFixed(2)} | — |`,
    `| Shown concepts grounded | ${pct(shownGrounded)} (${shown.length} shown) | ${ok(gates.shownGrounded)} (≥ ${pct(golden.concepts.minShownGrounded)}) |`,
    `| Expected concept recall | ${pct(recall)} | ${ok(gates.conceptRecall)} (≥ ${pct(GATES.conceptRecall)}) |`,
    '',
    '## Search',
    '',
    '| Query | Rank | Matched by |',
    '|---|---|---|',
    ...search.map((s) => `| ${s.query} | ${s.rank ?? 'miss'} | ${s.matchedBy.join(', ')}${s.degraded.length ? ` (degraded: ${s.degraded.join(', ')})` : ''} |`),
    '',
    '## Grounding cases',
    '',
    ...grounding.map((g) => `- ${g.expected === g.got ? '✓' : '✗'} ${g.id}: expected ${g.expected}, got ${g.got} (score ${g.score.toFixed(2)})`),
    '',
    '## Concepts of the lecture',
    '',
    ...concepts.map((c) => `- ${c.canonicalName} — ${c.status}${c.grounded ? '' : ' (no grounded mention)'}`),
    ...golden.concepts.expected.filter((e) => !matches(e)).map((e) => `- missing: ${e.join(' / ')}`),
    '',
  ].join('\n');

  const dir = resolve(root, 'eval/reports');
  mkdirSync(dir, { recursive: true });
  const file = resolve(dir, `knowledge-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, report);
  console.log(report);
  console.log(`report: ${file}`);
  process.exit(Object.values(gates).every(Boolean) ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(2);
});
