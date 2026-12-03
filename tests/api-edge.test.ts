import {describe, expect, it} from 'vitest';

import {dbFailure, redactPath} from '../src/server/app';
import {hasUnstorableChars, storedDiffers, textField} from '../src/server/validation';

/** Fix wave "api-edge": the shared validators, the error mapping and the log redaction (no database). */

describe('textField refuses characters the database cannot store (API-2)', () => {
  it('a NUL byte is a field error, not a 500', () => {
    expect(textField('a\u0000b', 1, 60)).toEqual({ok: false, error: {code: 'invalid', message: expect.any(String)}});
  });
  it('a lone surrogate (high or low) is a field error', () => {
    expect(textField('a\ud800b', 1, 60).ok).toBe(false);
    expect(textField('a\udc00b', 1, 60).ok).toBe(false);
    expect(textField('\ud800', 0, 60).ok).toBe(false);
  });
  it('a real emoji (a surrogate PAIR), tabs and new lines still pass', () => {
    expect(textField(' Launch 🚀\tplan\n ', 1, 60)).toEqual({ok: true, value: 'Launch 🚀\tplan'});
    expect(hasUnstorableChars('👍🏽 done')).toBe(false);
  });
});

describe('storedDiffers: the stored file must be the one the upload announced (SEC-3)', () => {
  const row = {size: 1000, contentType: 'image/png'};
  it('the same size and type (case and parameters aside) is no mismatch', () => {
    expect(storedDiffers({size: 1000, contentType: 'IMAGE/PNG; charset=binary'}, row)).toBe(false);
  });
  it('a bigger or smaller real size is a mismatch', () => {
    expect(storedDiffers({size: 5_000_000, contentType: 'image/png'}, row)).toBe(true);
    expect(storedDiffers({size: 10, contentType: 'image/png'}, row)).toBe(true);
  });
  it('another real type is a mismatch', () => {
    expect(storedDiffers({size: 1000, contentType: 'text/html'}, row)).toBe(true);
  });
  it('an answer without size or type is not a mismatch for that field', () => {
    expect(storedDiffers({}, row)).toBe(false);
  });
});

describe('dbFailure: what an error means for the answer (API-4, OPS-4, MAP-15)', () => {
  const raw = (cause: Record<string, unknown>, message = 'Raw query failed.') => ({code: 'P2010', message, meta: {driverAdapterError: {cause}}});

  it('a transaction that could not start or finish in time is busy', () => {
    expect(dbFailure({code: 'P2028', message: 'Transaction API error: Unable to start a transaction in the given time.'}).busy).toBe(true);
    expect(dbFailure({code: 'P2034', message: 'write conflict'}).busy).toBe(true);
  });
  it('serialization, deadlock and lock failures are busy', () => {
    for (const code of ['40001', '40P01', '55P03']) expect(dbFailure(raw({originalCode: code, kind: 'postgres'})).busy).toBe(true);
    expect(dbFailure(raw({originalCode: '40001', kind: 'TransactionWriteConflict'})).busy).toBe(true);
  });
  it('an unreachable database (model or raw query, local or socket transport) is unreachable', () => {
    expect(dbFailure({code: 'P1001', message: "Can't reach database server"}).unreachable).toBe(true);
    expect(dbFailure(raw({kind: 'DatabaseNotReachable', host: 'x', port: 1}, "Raw query failed. Message: `Can't reach database server`")).unreachable).toBe(true);
    expect(dbFailure(new Error('socket did not open')).unreachable).toBe(true);
  });
  it('the account-deletion trigger reasons are blocked deletions', () => {
    const blocked = (reason: string) => dbFailure(raw({originalCode: 'P0001', originalMessage: `${reason}: make someone else an owner of 1 workspace(s) first`, kind: 'postgres'}));
    expect(blocked('last_workspace_owner').blocked).toBe('last_workspace_owner');
    expect(blocked('paid_workspace').blocked).toBe('paid_workspace');
    expect(blocked('workspace_has_guests').blocked).toBe('workspace_has_guests');
    expect(blocked('paying_subscription').blocked).toBe('paying_subscription');
    expect(blocked('workspace_needs_action').blocked).toBe('workspace_needs_action');
    expect(dbFailure(raw({originalCode: 'P0001', originalMessage: 'something_else: no', kind: 'postgres'})).blocked).toBeNull();
  });
  it('a plain bug stays a bug, and the log words never quote a value', () => {
    const bug = dbFailure({code: 'P2002', message: 'Unique constraint failed on the fields: (`email`) ann@example.test', meta: {target: ['email']}});
    expect(bug).toMatchObject({busy: false, unreachable: false, blocked: null});
    expect(bug.detail).toBe('prisma P2002 on email');
    expect(dbFailure(new TypeError('x is undefined'))).toMatchObject({busy: false, unreachable: false, blocked: null, detail: 'x is undefined'});
  });
});

describe('redactPath: no share token in a log line (OPS-13)', () => {
  const token = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z_-AbCdEfG';
  it('a public board token and a /b/ link token become :token', () => {
    expect(redactPath(`/site-api/public/boards/${token}`)).toBe('/site-api/public/boards/:token');
    expect(redactPath(`/b/${token}/`)).toBe('/b/:token/');
  });
  it('any other token-like segment goes too; ids and route words stay', () => {
    expect(redactPath(`/site-api/invites/wi_${token}/accept`)).toBe('/site-api/invites/:token/accept');
    expect(redactPath('/site-api/boards/42/access-requests')).toBe('/site-api/boards/42/access-requests');
    expect(redactPath('/site-api/notification-email/settings')).toBe('/site-api/notification-email/settings');
  });
});
