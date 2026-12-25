import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import { VISUAL_STATUS_CODES, type Schematic, type SuggestionRun } from '../application/ports/visual.ports';
import { RequestSchematic, SchematicQueries } from '../application/use-cases/schematic.use-cases';
import { RequestSuggestions, SessionVisualQueries } from '../application/use-cases/suggestions.use-cases';
import { bsgSchema } from '../domain/bsg';
import { simulationSchema, storedSimulation, type TimedSimulation } from '../domain/simulation';
import { componentsSchema, diagnosticFlowSchema, mindMapSchema, storedComponents, suggestionsSchema, timelineSchema, VISUAL_KINDS, type PlacedComponents } from '../domain/study-visuals';

const status = z.enum(['PENDING', 'WAITING_QUOTA', 'READY', 'FAILED']).describe('WAITING_QUOTA resumes automatically at retryAt');
const statusCode = z
  .enum(VISUAL_STATUS_CODES)
  .nullable()
  .describe('Why it waits or failed (pick the message by code; statusReason is a log line). Null when READY/PENDING or for older rows');

const timedTimeline = timelineSchema.extend({
  sections: z.array(timelineSchema.shape.sections.element.extend({ startMs: z.number().int(), endMs: z.number().int() })),
});
const placedComponents = componentsSchema.extend({
  components: z.array(componentsSchema.shape.components.element.extend({ startMs: z.number().int().describe('Class time of the evidence') })),
});

const timedSimulation = simulationSchema.extend({
  pieces: z.array(simulationSchema.shape.pieces.element.extend({ startMs: z.number().int().nullable().describe('Class time of its grounded evidence (null: no grounded quote)') })),
  steps: z.array(simulationSchema.shape.steps.element.extend({ startMs: z.number().int(), endMs: z.number().int() })),
});

const placedBsg = bsgSchema.extend({
  nodes: z.array(bsgSchema.shape.nodes.element.extend({ startMs: z.number().int().nullable().describe('Class time of its grounded evidence (null: none)') })),
});

const schematicSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  kind: z.enum(VISUAL_KINDS),
  status,
  statusReason: z.string().nullable(),
  statusCode,
  title: z.string().nullable(),
  focus: z.string().nullable().describe('Part of the class it covers (from a suggestion), null = all'),
  graph: placedBsg.nullable().describe('Circuit kinds: BusCore Schematic Graph v1 (source of truth); nodes carry the class time of their grounded evidence'),
  // One typed field per study kind (no polymorphic union: generated clients decode it as is).
  mindMap: mindMapSchema.nullable().describe('MIND_MAP only'),
  diagnosticFlow: diagnosticFlowSchema.nullable().describe('DIAGNOSTIC_FLOW only'),
  timeline: timedTimeline.nullable().describe('CLASS_TIMELINE only: sections with class times'),
  components: placedComponents.nullable().describe('KEY_COMPONENTS only: grounded components with the class time of their evidence'),
  simulation: timedSimulation.nullable().describe('SIMULATION only: pieces, links and timed steps (sim.v1)'),
  mermaid: z.string().nullable().describe('Render client-side with securityLevel "strict" (circuit kinds, MIND_MAP, DIAGNOSTIC_FLOW)'),
  dot: z.string().nullable(),
  wavedrom: z.object({ signal: z.array(z.object({ name: z.string(), wave: z.string() })), head: z.object({ text: z.string() }) }).nullable(),
  retryAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export class SchematicDto extends createZodDto(schematicSchema.meta({ id: 'Schematic' })) {}
export class SchematicListDto extends createZodDto(z.object({ items: z.array(schematicSchema) }).meta({ id: 'SchematicList' })) {}
export class RequestSchematicDto extends createZodDto(
  z.object({ kind: z.enum(VISUAL_KINDS).default('POWER_TREE'), focus: z.string().trim().min(1).max(160).nullable().optional() }).meta({ id: 'RequestSchematic' }),
) {}

const suggestionRunSchema = z
  .object({
    id: z.uuid(),
    sessionId: z.uuid(),
    status,
    statusReason: z.string().nullable(),
    statusCode,
    items: suggestionsSchema.shape.suggestions.nullable().describe('READY only: 2–5 visuals that fit the class, best first'),
    retryAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'VisualSuggestionRun' });
export class SuggestionRunDto extends createZodDto(suggestionRunSchema) {}
export class LatestSuggestionsDto extends createZodDto(z.object({ run: suggestionRunSchema.nullable() }).meta({ id: 'LatestVisualSuggestions' })) {}

export class ConceptMapDto extends createZodDto(
  z
    .object({
      nodes: z.array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          kind: z.string(),
          definition: z.string(),
          verified: z.boolean().describe('false: pending review (reviewers only)'),
          mentions: z.number().int(),
          firstMs: z.number().int().nullable().describe('First time the class talks about it'),
        }),
      ),
      edges: z.array(z.object({ from: z.uuid(), to: z.uuid(), type: z.string().describe('PART_OF, POWERS, ENABLES, DRIVES, CONTROLS, FEEDS_BACK, PRECEDES, MEASURED_AT, FAILS_AS, DIAGNOSED_BY') })),
    })
    .meta({ id: 'ConceptMap' }),
) {}

const toRunDto = (r: SuggestionRun): SuggestionRunDto => ({
  id: r.id,
  sessionId: r.sessionId,
  status: r.status,
  statusReason: r.statusReason,
  statusCode: r.statusCode,
  items: r.items ? [...r.items] : null,
  retryAt: r.retryAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const toDto = ({ content, ...s }: Schematic): SchematicDto => ({
  ...s,
  graph: s.graph,
  mindMap: content?.schema === 'mindmap.v1' ? content : null,
  diagnosticFlow: content?.schema === 'diagflow.v1' ? content : null,
  timeline: content?.schema === 'timeline.v1' ? (content as SchematicDto['timeline']) : null,
  components: content?.schema === 'components.v1' ? storedComponents(content as PlacedComponents) : null,
  simulation: content?.schema === 'sim.v1' ? storedSimulation(content as TimedSimulation) : null,
  wavedrom: s.wavedrom ? { signal: [...s.wavedrom.signal], head: s.wavedrom.head } : null,
  retryAt: s.retryAt?.toISOString() ?? null,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

@ApiTags('visual')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller()
export class SchematicsController {
  constructor(
    private readonly request: RequestSchematic,
    private readonly queries: SchematicQueries,
    private readonly suggest: RequestSuggestions,
    private readonly visuals: SessionVisualQueries,
  ) {}

  @Post('sessions/:id/schematics')
  @HttpCode(202)
  @ZodResponse({ status: 202, type: SchematicDto, description: 'Diagram requested (or the pending one); generated in the background' })
  async create(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: RequestSchematicDto): Promise<SchematicDto> {
    return toDto(await this.request.execute(actor, id, body.kind, body.focus ?? null));
  }

  @Post('sessions/:id/visual-suggestions')
  @HttpCode(202)
  @ZodResponse({ status: 202, type: SuggestionRunDto, description: 'Reviewers: ask the AI which visuals fit this class (background; or the pending run)' })
  async requestSuggestions(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<SuggestionRunDto> {
    return toRunDto(await this.suggest.execute(actor, id));
  }

  @Get('sessions/:id/visual-suggestions')
  @ZodResponse({ status: 200, type: LatestSuggestionsDto, description: 'The newest suggestion run of the class (null when never asked)' })
  async latestSuggestions(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<LatestSuggestionsDto> {
    const run = await this.visuals.latestSuggestions(actor, id);
    return { run: run ? toRunDto(run) : null };
  }

  @Get('sessions/:id/concept-map')
  @ZodResponse({ status: 200, type: ConceptMapDto, description: 'Concepts of the class and their typed relations (no AI call; from the knowledge graph)' })
  async conceptMap(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<ConceptMapDto> {
    const map = await this.visuals.conceptMap(actor, id);
    return { nodes: [...map.nodes], edges: [...map.edges] };
  }

  @Get('sessions/:id/schematics')
  @ZodResponse({ status: 200, type: SchematicListDto, description: 'Diagrams of a session you may read, newest first' })
  async list(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<SchematicListDto> {
    return { items: (await this.queries.forSession(actor, id)).map(toDto) };
  }

  @Get('schematics/:id')
  @ZodResponse({ status: 200, type: SchematicDto, description: 'One diagram: BSG + Mermaid/DOT/WaveDrom renderings' })
  async get(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<SchematicDto> {
    return toDto(await this.queries.get(actor, id));
  }
}
