import {readdirSync, readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {FLOW_EVENTS_LIST} from '../src/server/after-response';
import {background} from '../src/server/background';
import {ACCESS_REQUEST_EMAIL_LIST} from '../src/server/jobs/access-request-email';
import {BILLING_ALERT_EMAIL_LIST} from '../src/server/jobs/billing-alert-email';
import {DUE_REMINDERS_LIST, TIMED_REMINDER_LIST} from '../src/server/jobs/due-reminders';
import {FLOWS_LIST} from '../src/server/jobs/flows';
import {INVITE_EMAIL_LIST} from '../src/server/jobs/invite-email';
import {MORNING_DIGEST_LIST} from '../src/server/jobs/morning-digest';
import {NOTIFICATION_EMAIL_LIST} from '../src/server/jobs/notification-email';
import {NOTIFY_RETRY_LIST} from '../src/server/notifications';
import {RECURRING_CARDS_LIST} from '../src/server/jobs/recurring-cards';
import {STALE_CARDS_LIST} from '../src/server/jobs/stale-cards';

type Manifest = {lists: Record<string, unknown>; schedules: Record<string, {list?: string}>};
const manifest = JSON.parse(readFileSync(new URL('../background.json', import.meta.url), 'utf8')) as Manifest;
const source = readFileSync(new URL('../src/server/background.ts', import.meta.url), 'utf8');

describe('background handlers match background.json (OPS-7)', () => {
  it('has exactly one handler per list and schedule', () => {
    const needed = new Set([...Object.keys(manifest.lists), ...Object.entries(manifest.schedules).map(([name, s]) => s.list ?? name)]);
    expect(Object.keys(background.handlers).sort()).toEqual([...needed].sort());
  });

  it('names every handler with a literal key, so `npm run platform -- jobs` sees it', () => {
    expect(source).not.toMatch(/^\s*\[[A-Z_]+\]\s*:/m);
    for (const name of Object.keys(background.handlers)) expect(source).toContain(`'${name}':`);
  });

  it('keeps the list constants that routes send to in step with the handler names', () => {
    const constants = [
      INVITE_EMAIL_LIST,
      ACCESS_REQUEST_EMAIL_LIST,
      BILLING_ALERT_EMAIL_LIST,
      NOTIFICATION_EMAIL_LIST,
      RECURRING_CARDS_LIST,
      DUE_REMINDERS_LIST,
      TIMED_REMINDER_LIST,
      MORNING_DIGEST_LIST,
      STALE_CARDS_LIST,
      FLOWS_LIST,
      FLOW_EVENTS_LIST,
      NOTIFY_RETRY_LIST,
    ];
    for (const list of constants) expect(Object.keys(background.handlers)).toContain(list);
  });

  it('the owner docs name every list, with the right count (OPS-7)', () => {
    const lists = Object.keys(manifest.lists);
    const schedules = Object.keys(manifest.schedules).length;
    const doc = (path: string) => readFileSync(new URL(`../docs/product/${path}`, import.meta.url), 'utf8');
    const runbook = doc('RUNBOOK.md');
    const jobs = runbook.slice(runbook.indexOf('## 8. Background jobs'), runbook.indexOf('## 8b.'));
    for (const list of lists) expect(jobs, `RUNBOOK §8 names ${list}`).toContain(`\`${list}\``);
    const guide = doc('OWNER-PUBLISH-GUIDE.md');
    for (const list of lists) expect(guide, `OWNER-PUBLISH-GUIDE names ${list}`).toContain(`\`${list}\``);
    for (const path of ['RUNBOOK.md', 'OWNER-PUBLISH-GUIDE.md', 'ARCHITECTURE.md', 'STATUS.md']) {
      const counts = [...doc(path).matchAll(/\b(\d+) lists\b/g)].map(m => Number(m[1]));
      expect(counts.length, `${path} says how many lists`).toBeGreaterThan(0);
      expect(counts.every(n => n === lists.length), `${path}: ${counts.join(', ')} lists, background.json has ${lists.length}`).toBe(true);
    }
    expect(jobs).toContain(`${schedules} of them scheduled`);
  });

  it('the owner docs name every owner secret the server reads (PRIV-6)', () => {
    const dir = new URL('../src/server/', import.meta.url);
    const files = readdirSync(dir, {recursive: true, encoding: 'utf8'}).filter(f => f.endsWith('.ts'));
    const names = new Set(files.flatMap(f => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/ownerSecret\('([A-Z0-9_]+)'\)/g)].map(m => m[1]!)));
    expect(names.has('RESEND_WEBHOOK_SECRET')).toBe(true);
    const ownerActions = readFileSync(new URL('../docs/product/owner-actions.md', import.meta.url), 'utf8');
    const runbook = readFileSync(new URL('../docs/product/RUNBOOK.md', import.meta.url), 'utf8');
    for (const name of names) {
      expect(ownerActions, `owner-actions.md names ${name}`).toContain(`\`${name}\``);
      expect(runbook, `RUNBOOK §3b names ${name}`).toContain(`owner secret \`${name}\``);
    }
    expect(ownerActions).toMatch(/DMARC/);
  });
});
