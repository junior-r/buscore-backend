import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type FakeMode = 'ok' | 'quota' | 'down' | 'paid-model';

/**
 * Builds a concept extraction from the transcript lines in the prompt, like a model would:
 * - a grounded concept for every line that mentions a known term (quote = words of that line);
 * - one invented concept whose quote the teacher never said (must fail grounding);
 * - a POWERS relation and a measurement when the excerpt mentions them.
 */
export function cannedExtraction(prompt: string): unknown {
  const lines = [...prompt.matchAll(/^\[(\d+)\] \([\d:]+\) (?:[^:]+: )?(.*)$/gm)].map((m) => ({ idx: Number(m[1]), text: m[2]! }));
  const known: [RegExp, string, string, string][] = [
    [/IRF3205/i, 'IRF3205', 'COMPONENT', 'MOSFET de potencia usado en el lado alto de la fase.'],
    [/fase/i, 'VRM phase', 'CIRCUIT_STAGE', 'Etapa buck del VRM: dos MOSFET y una bobina.'],
    [/VCORE/i, 'VCORE', 'RAIL', 'Rail de alimentación del núcleo de la CPU.'],
  ];
  const concepts: unknown[] = [];
  for (const [re, canonical, kind, definition] of known) {
    const line = lines.find((l) => re.test(l.text));
    if (!line) continue;
    concepts.push({
      localId: `c${concepts.length + 1}`,
      name: canonical,
      canonicalName: canonical,
      kind,
      aliases: canonical === 'VRM phase' ? ['fase del VRM'] : [],
      definition,
      partNumbers: canonical === 'IRF3205' ? ['IRF3205'] : [],
      // Models wrap quotes in extra quotation marks (Phase 0 spike): grounding must cope.
      evidence: [{ segmentFrom: line.idx, segmentTo: line.idx, quote: `"${line.text.split(' ').slice(0, 7).join(' ')}"` }],
      confidence: 0.9,
    });
  }
  if (lines.length > 0) {
    concepts.push({
      localId: 'cx',
      name: 'Rail fantasma',
      canonicalName: 'Phantom rail',
      kind: 'RAIL',
      aliases: [],
      definition: 'Inventado por el modelo.',
      partNumbers: [],
      evidence: [{ segmentFrom: lines[0]!.idx, segmentTo: lines[0]!.idx, quote: 'el rail fantasma alimenta el chipset entero' }],
      confidence: 0.4,
    });
  }
  const phase = concepts.find((c) => (c as { canonicalName: string }).canonicalName === 'VRM phase') as { localId: string } | undefined;
  const vcore = concepts.find((c) => (c as { canonicalName: string }).canonicalName === 'VCORE') as { localId: string; evidence: unknown[] } | undefined;
  const relations = phase && vcore ? [{ from: phase.localId, to: vcore.localId, type: 'POWERS', evidence: vcore.evidence, confidence: 0.8 }] : [];
  const volts = lines.find((l) => /1,2 V|uno punto dos/i.test(l.text));
  const measurements = volts ? [{ subject: 'VCORE', quantity: 'voltage', value: 1.2, unit: 'V', condition: null, segment: volts.idx }] : [];
  return { concepts, relations, measurements };
}

/** A small, valid power tree built from the lines that mention VRM/VCORE (BSG v1). */
export function cannedSchematic(prompt: string): unknown {
  const matches = [...prompt.matchAll(/^\[(\d+)\] (.*)$/gm)];
  const lines = matches.map((m) => Number(m[1]));
  // The VCORE node cites its line verbatim (grounded); the PSU node invents one (dropped).
  const vcoreLine = matches.find((m) => /vcore/i.test(m[2]!));
  const vcoreEvidence = vcoreLine ? { segmentFrom: Number(vcoreLine[1]), segmentTo: Number(vcoreLine[1]), quote: vcoreLine[2]!.trim() } : null;
  return {
    schema: 'bsg.v1',
    kind: 'POWER_TREE',
    title: 'Alimentación del VCORE',
    nodes: [
      { id: 'psu12v', label: 'PSU 12 V', type: 'RAIL', symbol: null, package: null, level: 0, voltage: '12 V', conceptName: null, evidence: { segmentFrom: 0, segmentTo: 0, quote: 'la fuente entrega doce voltios estables siempre' } },
      { id: 'vrm_phase', label: 'Fase del VRM', type: 'STAGE', symbol: null, package: null, level: 0, voltage: null, conceptName: 'VRM phase', evidence: null },
      { id: 'vcore', label: 'VCORE', type: 'RAIL', symbol: null, package: null, level: 0, voltage: '1.2 V', conceptName: 'VCORE', evidence: vcoreEvidence },
    ],
    edges: [
      { from: 'psu12v', to: 'vrm_phase', type: 'POWERS', label: null },
      { from: 'vrm_phase', to: 'vcore', type: 'POWERS', label: 'buck' },
    ],
    sequence: [],
    sources: lines.length > 0 ? [{ segmentFrom: lines[0], segmentTo: lines.at(-1) }] : [],
  };
}

/** Flashcards: one grounded QA card about the VRM phase, one invented (must be discarded). */
export function cannedCards(prompt: string): unknown {
  const line = [...prompt.matchAll(/^\[(\d+)\] (.*)$/gm)].find((m) => /fase/i.test(m[2]!));
  const cards: unknown[] = [
    { conceptName: 'VRM phase', front: '¿Cuántos MOSFET inventados tiene el puente H?', back: 'Ocho', evidence: { segmentFrom: 0, segmentTo: 0, quote: 'el puente H usa ocho MOSFET inventados' } },
  ];
  if (line) {
    const idx = Number(line[1]);
    cards.unshift({ conceptName: 'VRM phase', front: '¿Qué componentes forman la fase del VRM según la clase?', back: line[2], evidence: { segmentFrom: idx, segmentTo: idx, quote: line[2]!.split(' ').slice(0, 8).join(' ') } });
  }
  return { cards };
}

/** Grounded answer citing excerpt [1], or "not covered" when the question says so. */
export function cannedAnswer(prompt: string): unknown {
  if (/receta|pastel/i.test(prompt)) return { notCovered: true, answer: 'Las clases no tratan ese tema.', short: 'Las clases no tratan ese tema.', citations: [] };
  return { notCovered: false, answer: 'La fase del VRM tiene MOSFET de lado alto y bajo [1].', short: 'La fase del VRM tiene dos MOSFET, uno alto y uno bajo.', citations: [1] };
}

const cannedPhoto = (): unknown => ({
  title: 'Fase de VRM con MOSFET',
  summary: 'Se ve una fase del VRM con dos MOSFET y una bobina.',
  components: [{ kind: 'MOSFET', designator: 'PQ12', marking: null, notes: null }],
  observations: ['Residuo de flux junto a PQ12.'],
  possibleIssues: [],
  suggestedTags: ['vrm', 'mosfet'],
  confidence: 0.7,
});

/** Two visual suggestions for the class. */
const cannedSuggestions = (): unknown => ({
  schema: 'visual-suggestions.v1',
  suggestions: [
    { kind: 'POWER_TREE', title: 'De dónde sale el VCORE', reason: 'La clase sigue la energía del 12 V a la fase.', focus: null },
    { kind: 'KEY_COMPONENTS', title: 'Piezas críticas de la fase', reason: 'Son las que más fallan.', focus: 'la fase del VRM' },
  ],
});

/** Key components: one quoted from a line about the phase (grounded), one invented (dropped). */
function cannedComponents(prompt: string): unknown {
  const line = [...prompt.matchAll(/^\[(\d+)\] (.*)$/gm)].find((m) => /fase|mosfet/i.test(m[2]!));
  const item = (name: string, quote: string, idx: number) => ({
    name,
    symbol: 'MOSFET_N',
    package: 'TO_252',
    partNumber: null,
    role: 'Conmuta la fase',
    whyCritical: 'Se pone en corto',
    typicalValues: null,
    failureSymptoms: null,
    howToTest: null,
    evidence: { segmentFrom: idx, segmentTo: idx, quote },
  });
  const components = [item('Diodo inventado', 'el diodo azul controla la placa entera', 0)];
  if (line) components.unshift(item('MOSFET de la fase', line[2]!.split(' ').slice(0, 8).join(' '), Number(line[1])));
  return { schema: 'components.v1', title: 'Componentes clave', components };
}

/** Answer for whichever prompt arrived (concepts, diagram, cards, Q&A or a photo). */
const answerFor = (prompt: string): unknown => {
  if (prompt.includes('Analiza la foto adjunta')) return cannedPhoto();
  if (prompt.includes('Tipo de diagrama:')) return cannedSchematic(prompt);
  if (prompt.includes('Tarea: sugerir visuales')) return cannedSuggestions();
  if (prompt.includes('Tarea: componentes clave')) return cannedComponents(prompt);
  if (prompt.includes('Extractos de clase:')) return cannedAnswer(prompt);
  if (prompt.includes('Conceptos verificados:\n')) return cannedCards(prompt);
  return cannedExtraction(prompt);
};

/**
 * One server playing both remote AI providers:
 * - `/v1/generate`: the llm-cli-bridge (checks X-Internal-Token and the HMAC signature);
 * - `/api/v1/chat/completions` + `/api/v1/models`: OpenRouter (checks the bearer key and that
 *   every requested model is `:free` with data_collection=deny).
 */
export class FakeLlm {
  baseUrl = '';
  bridgeMode: FakeMode = 'ok';
  openRouterMode: FakeMode = 'ok';
  /** Reset time sent with quota/rate-limit errors. */
  resetAt = new Date(Date.now() + 2_000);
  bridgeCalls = 0;
  openRouterCalls = 0;
  readonly openRouterBodies: Record<string, unknown>[] = [];
  /** Images the bridge received (vision requests), as sent. */
  readonly bridgeImages: { mediaType: string; data: string }[][] = [];
  private server?: Server;

  constructor(
    private readonly internalToken: string,
    private readonly openRouterKey: string,
  ) {}

  get bridgeUrl(): string {
    return this.baseUrl;
  }

  get openRouterUrl(): string {
    return `${this.baseUrl}/api/v1`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(parts).toString();
        const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(status, { 'content-type': 'application/json', ...headers });
          res.end(JSON.stringify(body));
        };
        if (req.url === '/v1/generate') return this.bridge(req.headers, raw, json);
        if (req.url === '/api/v1/models') return json(200, { data: [{ id: 'fake/strong:free' }, { id: 'fake/backup:free' }, { id: 'fake/eye:free' }] });
        if (req.url === '/api/v1/chat/completions') return this.openRouter(req.headers, raw, json);
        json(404, {});
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private bridge(headers: NodeJS.Dict<string | string[]>, raw: string, json: (s: number, b: unknown, h?: Record<string, string>) => void): void {
    const ts = String(headers['x-bridge-timestamp'] ?? '');
    const expected = createHmac('sha256', this.internalToken).update(`${ts}.${raw}`).digest('hex');
    if (headers['x-internal-token'] !== this.internalToken || headers['x-bridge-signature'] !== expected) return json(401, { code: 'UNAUTHENTICATED' });
    this.bridgeCalls += 1;
    if (this.bridgeMode === 'quota') return json(429, { code: 'QUOTA_EXHAUSTED', title: 'usage limit', resetAt: this.resetAt.toISOString() });
    if (this.bridgeMode === 'down') return json(503, { code: 'UNAVAILABLE', title: 'overloaded' });
    const body = JSON.parse(raw) as { prompt: string; profile: string; images?: { mediaType: string; data: string }[] };
    if (body.images) this.bridgeImages.push(body.images);
    json(200, { structuredOutput: answerFor(body.prompt), models: ['claude-sonnet-5-5'], durationMs: 1200, notionalCostUsd: 0.01, inputTokens: 900, outputTokens: 300 });
  }

  private openRouter(headers: NodeJS.Dict<string | string[]>, raw: string, json: (s: number, b: unknown, h?: Record<string, string>) => void): void {
    if (headers['authorization'] !== `Bearer ${this.openRouterKey}`) return json(401, { error: { message: 'bad key' } });
    this.openRouterCalls += 1;
    const body = JSON.parse(raw) as { models: string[]; messages: { role: string; content: string | { type: string; text?: string }[] }[]; provider: { data_collection: string } };
    this.openRouterBodies.push(body);
    if (!body.models.every((m) => m.endsWith(':free')) || body.provider.data_collection !== 'deny') return json(400, { error: { message: 'test: paid model or data collection allowed' } });
    if (this.openRouterMode === 'quota') return json(429, { error: { code: 429, message: 'Rate limit exceeded: upstream' } }, { 'x-ratelimit-reset': String(this.resetAt.getTime()) });
    if (this.openRouterMode === 'down') return json(502, { error: { message: 'upstream down' } });
    const content = body.messages.find((m) => m.role === 'user')?.content ?? '';
    const user = typeof content === 'string' ? content : content.map((p) => p.text ?? '').join('\n');
    const model = this.openRouterMode === 'paid-model' ? 'openai/gpt-5' : body.models[0];
    json(200, { model, choices: [{ message: { content: JSON.stringify(answerFor(user)) }, finish_reason: 'stop' }], usage: { prompt_tokens: 800, completion_tokens: 200, cost: 0 } });
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }
}
