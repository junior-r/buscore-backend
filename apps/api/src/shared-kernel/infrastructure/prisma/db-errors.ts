import { Prisma } from '../../../generated/prisma/client';

/** Unique violation from the client (P2002) or from a raw query (Postgres 23505). */
export function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return error.code === 'P2002' || (error.code === 'P2010' && /23505/.test(error.message));
}

/** Foreign-key violation (P2003, or 23503 from a raw query). */
export function isForeignKeyViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return error.code === 'P2003' || (error.code === 'P2010' && /23503/.test(error.message));
}
