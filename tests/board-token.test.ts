import {afterEach, describe, expect, it, vi} from 'vitest';

import {boardToken, rememberBoardToken} from '../src/app/boards/board-token';

const TOKEN = `bl_${'a'.repeat(43)}`;

function fakeStorage() {
  const map = new Map<string, string>();
  return {getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k)};
}

// SEC-1: the board's "Request access" sends the invite token this tab was opened with, for an hour.
describe('board token for access requests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps a valid token for an hour, then forgets it', () => {
    vi.stubGlobal('sessionStorage', fakeStorage());
    rememberBoardToken(TOKEN, 1_000);
    expect(boardToken(1_000 + 3_599_000)).toBe(TOKEN);
    expect(boardToken(1_000 + 3_601_000)).toBeNull();
    expect(boardToken(1_000)).toBeNull();
  });

  it('never keeps something that is not a token', () => {
    vi.stubGlobal('sessionStorage', fakeStorage());
    rememberBoardToken('not a token');
    expect(boardToken()).toBeNull();
  });

  it('works without storage', () => {
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => rememberBoardToken(TOKEN)).not.toThrow();
    expect(boardToken()).toBeNull();
  });
});
