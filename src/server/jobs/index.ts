import {sweepFlowData} from '../flows/cleanup';
import {DontRetry} from '../../platform/background';
import {config} from '../../platform/config';
import {getDb} from '../../platform/db';
import {sweepWebhooks} from '../webhooks/deliver';
import {sweepWorkspaceExports} from '../workspace-export';
import {cleanupDeletedFiles} from './files';
import {cleanupOld, sweepEndedMemberships, sweepGrace} from './sweeps';

function database() {
  const db = getDb();
  if (!db) throw new Error('The Site Database is off; trying again later.');
  return db;
}

/** Handlers for the schedules in background.json. Each is safe to repeat. */
export const scheduledJobs = {
  'plan-sweep': async () => {
    await sweepEndedMemberships(database());
  },
  'grace-sweep': async () => {
    await sweepGrace(database());
  },
  'file-cleanup': async () => {
    await cleanupDeletedFiles(database());
  },
  'old-data-cleanup': async (data: unknown) => {
    if (data !== null && data !== undefined && typeof data !== 'object') throw new DontRetry('The cleanup settings must be an object.');
    const db = database();
    await cleanupOld(db, data);
    // Roadmap item 12: webhook deliveries older than 14 days, old drain slots, and a job for anything overdue.
    // Its own failure never fails the cleanup above (logged, tried again next hour).
    await sweepWebhooks(db, config.siteUrl).catch(err => console.error(`[webhooks] sweep failed: ${err instanceof Error ? err.message : String(err)}`));
    // Roadmap item 11: the Flows run log (30 days) and the email caps' old rows. Never throws.
    await sweepFlowData(db);
    // Roadmap item 18: expired workspace exports (the trigger queues each file for file-cleanup). Never throws.
    await sweepWorkspaceExports(db);
  },
};
