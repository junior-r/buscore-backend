import { z } from 'zod';
import type { AccessGrant } from '../domain/access-grant';
import { GRANT_LEVELS, GRANT_SCOPES } from '../domain/access-grant';

/** Shape of invites.grants (jsonb). Parsed at the boundary: the database is not trusted blindly. */
const storedGrantSchema = z.object({
  scopeType: z.enum(GRANT_SCOPES),
  categoryId: z.uuid().nullable(),
  level: z.enum(GRANT_LEVELS),
  expiresAt: z.iso.datetime().nullable(),
});

export const grantsToJson = (grants: readonly AccessGrant[]) =>
  grants.map((g) => ({ ...g, expiresAt: g.expiresAt?.toISOString() ?? null }));

export const grantsFromJson = (value: unknown): AccessGrant[] =>
  z
    .array(storedGrantSchema)
    .parse(value)
    .map((g) => ({ ...g, expiresAt: g.expiresAt ? new Date(g.expiresAt) : null }));
