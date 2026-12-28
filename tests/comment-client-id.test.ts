import {describe, expect, it} from 'vitest';

import {keyForSend, newClientId} from '../src/app/client-id';

// API-7: a card comment carries a clientId; a retry of the same comment reuses it, so the server never stores two.
describe('comment clientId', () => {
  it('is a fresh key the server rule accepts', () => {
    const a = newClientId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,40}$/);
    expect(newClientId()).not.toBe(a);
  });
  it('reuses the key for the same text and makes a new one for new text', () => {
    const first = keyForSend(null, 'Hello');
    expect(keyForSend(first, 'Hello').id).toBe(first.id);
    expect(keyForSend(first, 'Hello again').id).not.toBe(first.id);
  });
});
