/** Postgres errors as Prisma reports them, for the few writes that answer one in words instead of a 500. */

/** A foreign key violation (Postgres 23503), however Prisma reports it: P2003, or a raw query's P2010 carrying the code. */
export function isForeignKeyViolation(error: unknown): boolean {
  const e = error as {code?: unknown; meta?: {code?: unknown}; message?: unknown} | null;
  if (!e || typeof e !== 'object') return false;
  if (e.code === 'P2003' || e.code === '23503' || e.meta?.code === '23503') return true;
  return e.code === 'P2010' && typeof e.message === 'string' && /23503|foreign key/i.test(e.message);
}
