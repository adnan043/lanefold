import {readFileSync} from 'node:fs';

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
});
