import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import { ConceptQueries } from '../../knowledge/application';
import { HybridSearch } from '../application/hybrid-search.use-case';

const matchKind = z.enum(['semantic', 'keyword', 'term', 'title']);

const hitSchema = z.object({
  sessionId: z.uuid(),
  sessionTitle: z.string(),
  topic: z.object({ id: z.uuid(), name: z.string() }),
  chunkId: z.uuid().nullable().describe('Matched passage; null for a title match or a transcript not indexed yet'),
  segment: z
    .object({ idx: z.number().int(), startMs: z.number().int(), endMs: z.number().int(), speaker: z.string().nullable() })
    .nullable()
    .describe('First segment of the matched passage (play from startMs); null when the match is in the session title'),
  segmentTo: z.number().int().nullable(),
  snippet: z.string().describe('Highlighted terms are wrapped in U+E000 … U+E001 (render as <mark>, never as HTML)'),
  rank: z.number().describe('Fused score, higher is better (RRF, or reranker score when enabled)'),
  matchedBy: z.array(matchKind).describe('semantic = meaning (bge-m3), keyword = words, term = part number/rail/value, title = session title'),
});

export class SearchResultDto extends createZodDto(
  z
    .object({
      query: z.string(),
      terms: z.array(z.string()).describe('Electronics terms recognized in the query (IRF3205, SLP_S3#, 1.2V…)'),
      hits: z.array(hitSchema),
      concepts: z
        .array(z.object({ id: z.uuid(), canonicalName: z.string(), kind: z.string(), definition: z.string() }))
        .describe('Concepts whose name or alias matches the query'),
      degraded: z.array(matchKind).describe('Branches that could not run this time (e.g. semantic while the ML worker is down)'),
    })
    .meta({ id: 'SearchResult' }),
) {}

export class SearchQueryDto extends createZodDto(
  z.object({
    q: z.string().max(500).describe('Words, part numbers, rails or a question. Web syntax: "exact phrase", OR, -exclude. Accents are ignored'),
    topicId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
) {}

@ApiTags('search')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('search')
export class SearchController {
  constructor(
    private readonly search: HybridSearch,
    private readonly concepts: ConceptQueries,
  ) {}

  @Get()
  @ZodResponse({ status: 200, type: SearchResultDto, description: 'Hybrid search (meaning + words + electronics terms) over lectures you may read, best first' })
  async get(@CurrentPrincipal() actor: Principal, @Query() query: SearchQueryDto): Promise<SearchResultDto> {
    const [result, concepts] = await Promise.all([
      this.search.execute(actor, query),
      this.concepts.list(actor, { q: query.q, topicId: query.topicId, limit: 5 }).catch(() => []),
    ]);
    return {
      query: result.query,
      terms: [...result.terms],
      hits: result.hits.map(({ passage: _passage, ...h }) => ({ ...h, matchedBy: [...h.matchedBy] })),
      concepts: concepts.map((c) => ({ id: c.id, canonicalName: c.canonicalName, kind: c.kind, definition: c.definition })),
      degraded: [...result.degraded],
    };
  }
}
