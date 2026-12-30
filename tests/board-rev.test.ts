import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {describe, expect, it} from 'vitest';

import {BoardGone, bumpRev, bumpRevIfLive} from '../src/server/board-rev';

/** Every .ts file under src/server (bounded: our own code only). */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/**
 * CODE-4: the board's rev is bumped in ONE place (src/server/board-rev.ts). The only other statements allowed to write
 * `rev = rev + 1` are the two single-statement CTEs in boards.ts that bump it together with their own write in one
 * round trip (adding cards with their numbers; moving a card), in services/boards.ts since roadmap item 21.
 */
// live.ts: the boards showing a mirror of a card that changed (card-links.md), bumped after the answer in one statement.
const ALLOWED: Record<string, number> = {'src/server/board-rev.ts': 1, 'src/server/services/boards.ts': 2, 'src/server/live.ts': 1};

describe('CODE-4: one board rev bump', () => {
  it('`rev = rev + 1` on boards appears only in board-rev.ts (and the two fused CTEs of boards.ts)', () => {
    const found: Record<string, number> = {};
    for (const path of files('src/server')) {
      const n = (readFileSync(path, 'utf8').match(/UPDATE boards\b[^`;]*?\brev\s*=\s*(?:\w+\.)?rev\s*\+\s*1/g) ?? []).length;
      if (n > 0) found[relative(process.cwd(), path)] = n;
    }
    expect(found).toEqual(ALLOWED);
  });

  it('no other file defines its own bump', () => {
    for (const path of files('src/server')) {
      if (path.endsWith('board-rev.ts')) continue;
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/function bumpRev\b|UPDATE boards SET rev = rev \+ 1, updated_at = now\(\)\s*WHERE id = \$\{[^}]+\} AND workspace_id = \$\{[^}]+\} RETURNING rev`/);
    }
  });

  it('a gone board throws BoardGone (404 everywhere); the job variant answers null', async () => {
    const none = {$queryRaw: async () => []} as unknown as Parameters<typeof bumpRev>[0];
    await expect(bumpRev(none, 1, 1)).rejects.toBeInstanceOf(BoardGone);
    expect(await bumpRevIfLive(none, 1, 1)).toBeNull();
    const live = {$queryRaw: async () => [{rev: 7n}]} as unknown as Parameters<typeof bumpRev>[0];
    expect(await bumpRev(live, 1, 1)).toBe(7n);
  });
});
