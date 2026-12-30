import {readFileSync} from 'node:fs';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('../src/server/flows/runs', async orig => ({
  ...(await orig<typeof import('../src/server/flows/runs')>()),
  releaseFlowRuns: vi.fn(),
}));

import {releaseFlowRuns} from '../src/server/flows/runs';
import {releaseUnused} from '../src/server/flows/engine';
import {SWEEP_MINUTES} from '../src/server/jobs/due-reminders';
import {cursorText, parseCursor} from '../src/server/routes/import-export';
import {keyOrNull, MAX_KEY_LENGTH} from '../src/lib/position-key';
import {generateKeyBetween} from 'fractional-indexing';

/** Unit checks for the board-writes fixes (CODE-9, OPS-2/OPS-3 schedule, DATA-6 cursor, CODE-10 key guard). */
describe('board-writes fixes (unit)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('CODE-9: a failed run release is logged and tried once more, never thrown', async () => {
    const release = vi.mocked(releaseFlowRuns);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    release.mockReset().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(undefined);
    expect(await releaseUnused({} as never, 7, 3)).toBe(true);
    expect(release).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    release.mockReset().mockRejectedValue(new Error('db down'));
    expect(await releaseUnused({} as never, 7, 3)).toBe(false);
    expect(release).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(3);
  });

  it('OPS-2/OPS-3: the due-reminders schedule runs every 5 minutes (no per-reminder jobs)', () => {
    const manifest = JSON.parse(readFileSync('background.json', 'utf8')) as {schedules: Record<string, {cron?: string; every?: string}>};
    expect(manifest.schedules['due-reminders']?.cron).toBe(`*/${SWEEP_MINUTES} * * * *`);
    expect(SWEEP_MINUTES).toBeLessThanOrEqual(5);
    for (const path of ['src/server/routes/card-detail.ts', 'src/server/services/card-detail.ts']) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/sendJob|scheduleTimedReminder|scheduleItemReminder/);
    }
  });

  it('DATA-6: export cursors round-trip and anything else is refused', () => {
    expect(parseCursor('start')).toEqual({lane: 0, after: null});
    const cur = {lane: 3, after: {position: 'a0V', id: 42}};
    expect(parseCursor(cursorText(cur))).toEqual(cur);
    expect(parseCursor(cursorText({lane: 2, after: null}))).toEqual({lane: 2, after: null});
    for (const bad of ['', 'x', '1~0~a0', '1~2', '1~2~a b', '9999', "1~2~a0'--"]) expect(parseCursor(bad)).toBeNull();
  });

  it('CODE-10: between two long neighbours the guard gives null (the copy goes to the end)', () => {
    const a = 'a0';
    let b = 'a1';
    while (generateKeyBetween(a, b).length <= MAX_KEY_LENGTH) b = generateKeyBetween(a, b);
    expect(keyOrNull(a, b)).toBeNull();
    expect(b.length).toBeLessThanOrEqual(64);
  });
});
