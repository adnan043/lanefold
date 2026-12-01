import {describe, expect, it} from 'vitest';
import {focusBackTo} from '../src/portal/ui/command';

// FE-12: closing the command palette (Esc, a click outside) puts focus back on what had it before Ctrl+K.
describe('focusBackTo (FE-12)', () => {
  const body = {name: 'body'};
  const inside = {name: 'input in dialog'};
  const dialog = {contains: (node: never) => node === (inside as never)};
  const opener = {isConnected: true, focus: () => undefined};

  it('returns to the opener when focus fell to <body> or stayed in the closed dialog', () => {
    expect(focusBackTo(opener, body, dialog, body)).toBe(opener);
    expect(focusBackTo(opener, null, dialog, body)).toBe(opener);
    expect(focusBackTo(opener, inside, dialog, body)).toBe(opener);
  });
  it('leaves focus alone when a command moved it (a new screen focuses its heading)', () => {
    expect(focusBackTo(opener, {name: 'h1'}, dialog, body)).toBeNull();
  });
  it('does nothing when the opener is gone or unknown', () => {
    expect(focusBackTo({...opener, isConnected: false}, body, dialog, body)).toBeNull();
    expect(focusBackTo(null, body, dialog, body)).toBeNull();
  });
});
