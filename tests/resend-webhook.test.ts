import {describe, expect, it} from 'vitest';

import {recipientsOf, verifySvix} from '../src/server/routes/resend-webhook';

// A Svix-style secret: `whsec_` + base64 of the key bytes.
const KEY = new Uint8Array(32).map((_, i) => i + 1);
const SECRET = `whsec_${btoa(String.fromCharCode(...KEY))}`;

async function sign(id: string, ts: string, body: string, key = KEY): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return `v1,${btoa(String.fromCharCode(...sig))}`;
}

describe('Resend webhook signature (Svix)', () => {
  const body = JSON.stringify({type: 'email.bounced', data: {to: ['x@example.com']}});
  const now = 1_800_000_000;
  const ts = String(now);

  it('accepts a correct v1 signature, also among several', async () => {
    const good = await sign('msg_1', ts, body);
    expect(await verifySvix(SECRET, 'msg_1', ts, good, body, now)).toBe(true);
    expect(await verifySvix(SECRET, 'msg_1', ts, `v1,AAAA ${good}`, body, now)).toBe(true);
  });

  it('refuses a changed body, another id, another key, or a stale timestamp', async () => {
    const good = await sign('msg_1', ts, body);
    expect(await verifySvix(SECRET, 'msg_1', ts, good, body.replace('x@', 'y@'), now)).toBe(false);
    expect(await verifySvix(SECRET, 'msg_2', ts, good, body, now)).toBe(false);
    const other = await sign('msg_1', ts, body, new Uint8Array(32).fill(9));
    expect(await verifySvix(SECRET, 'msg_1', ts, other, body, now)).toBe(false);
    expect(await verifySvix(SECRET, 'msg_1', ts, good, body, now + 6 * 60)).toBe(false);
    expect(await verifySvix(SECRET, 'msg_1', 'abc', good, body, now)).toBe(false);
    expect(await verifySvix(SECRET, 'msg_1', ts, '', body, now)).toBe(false);
  });
});

describe('Resend webhook events', () => {
  it('handles hard bounces and complaints only, with their recipients', () => {
    expect(recipientsOf({type: 'email.bounced', data: {to: ['a@example.com']}})).toEqual({type: 'email.bounced', to: ['a@example.com']});
    expect(recipientsOf({type: 'email.complained', data: {to: 'b@example.com'}})).toEqual({type: 'email.complained', to: ['b@example.com']});
    expect(recipientsOf({type: 'email.delivered', data: {to: ['a@example.com']}})).toBeNull();
    expect(recipientsOf({type: 'email.delivery_delayed', data: {to: ['a@example.com']}})).toBeNull();
    expect(recipientsOf({type: 'email.bounced', data: {to: ['not-an-address', 42]}})).toBeNull();
    expect(recipientsOf(null)).toBeNull();
  });
});
