import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import type { Schematic } from '../application/ports/visual.ports';
import { RequestSchematic, SchematicQueries } from '../application/use-cases/schematic.use-cases';
import { bsgSchema, SCHEMATIC_KINDS } from '../domain/bsg';

const schematicSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  kind: z.enum(SCHEMATIC_KINDS),
  status: z.enum(['PENDING', 'WAITING_QUOTA', 'READY', 'FAILED']).describe('WAITING_QUOTA resumes automatically at retryAt'),
  statusReason: z.string().nullable(),
  title: z.string().nullable(),
  graph: bsgSchema.nullable().describe('BusCore Schematic Graph v1 (source of truth)'),
  mermaid: z.string().nullable().describe('Render client-side with securityLevel "strict"'),
  dot: z.string().nullable(),
  wavedrom: z.object({ signal: z.array(z.object({ name: z.string(), wave: z.string() })), head: z.object({ text: z.string() }) }).nullable(),
  retryAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export class SchematicDto extends createZodDto(schematicSchema.meta({ id: 'Schematic' })) {}
export class SchematicListDto extends createZodDto(z.object({ items: z.array(schematicSchema) }).meta({ id: 'SchematicList' })) {}
export class RequestSchematicDto extends createZodDto(z.object({ kind: z.enum(SCHEMATIC_KINDS).default('POWER_TREE') }).meta({ id: 'RequestSchematic' })) {}

const toDto = (s: Schematic): SchematicDto => ({
  ...s,
  graph: s.graph,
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
  ) {}

  @Post('sessions/:id/schematics')
  @HttpCode(202)
  @ZodResponse({ status: 202, type: SchematicDto, description: 'Diagram requested (or the pending one); generated in the background' })
  async create(@CurrentPrincipal() actor: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: RequestSchematicDto): Promise<SchematicDto> {
    return toDto(await this.request.execute(actor, id, body.kind));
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
