import type {PrismaClient} from '../../generated/prisma/client';

/**
 * Retention of the Flows tables (docs/product/features/flows-expansion.md "Data"), run by the hourly `old-data-cleanup`
 * job after its own purges:
 *  - `flow_runs` (the run log, ids and codes only): 30 days (the newest 50 per flow are trimmed when written);
 *  - `flow_email_sends` (the hourly email cap's claims): 2 days, long past the hour they guard;
 *  - `flow_email_days` (the daily email cap): 7 days.
 * Each in batches of BATCH rows (`FOR UPDATE SKIP LOCKED`: an overlapping run takes other rows), at most MAX_BATCHES
 * per table per run; what is left goes on the next run. Never throws (the cleanup's other work must not fail with it).
 */
export const RUN_LOG_DAYS = 30;
const BATCH = 2000;
const MAX_BATCHES = 10;

export async function sweepFlowData(db: PrismaClient, now = Date.now()): Promise<{runs: number; sends: number; days: number}> {
  const runsBefore = new Date(now - RUN_LOG_DAYS * 86_400_000);
  const sendsBefore = new Date(now - 2 * 86_400_000);
  const daysBefore = new Date(now - 7 * 86_400_000).toISOString().slice(0, 10);
  const out = {runs: 0, sends: 0, days: 0};
  try {
    for (let i = 0; i < MAX_BATCHES; i++) {
      // Index (created_at).
      const n = await db.$executeRaw`
        WITH b AS (SELECT id FROM flow_runs WHERE created_at < ${runsBefore} ORDER BY created_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        DELETE FROM flow_runs WHERE id IN (SELECT id FROM b)`;
      out.runs += n;
      if (n < BATCH) break;
    }
    for (let i = 0; i < MAX_BATCHES; i++) {
      const n = await db.$executeRaw`
        WITH b AS (
          SELECT flow_id, card_id, user_id, hour FROM flow_email_sends WHERE created_at < ${sendsBefore} ORDER BY created_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        DELETE FROM flow_email_sends s USING b
        WHERE s.flow_id = b.flow_id AND s.card_id = b.card_id AND s.user_id = b.user_id AND s.hour = b.hour`;
      out.sends += n;
      if (n < BATCH) break;
    }
    out.days = await db.$executeRaw`DELETE FROM flow_email_days WHERE day < ${daysBefore}::date`;
  } catch (err) {
    console.error(`[flows] cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return out;
}
