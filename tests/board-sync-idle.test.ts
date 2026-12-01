import {describe, expect, it} from 'vitest';
import {idleBaseMs} from '../src/app/use-board-sync';

describe('board sync idle backoff', () => {
  it('polls every 5 s while active, then slows down on a quiet board', () => {
    expect(idleBaseMs(0)).toBe(5000);
    expect(idleBaseMs(11)).toBe(5000);
    expect(idleBaseMs(12)).toBe(10_000);
    expect(idleBaseMs(40)).toBe(15_000);
  });

  // PERF-4: nobody at the screen slows the poll even while others keep the board busy.
  it('backs off when the person is away, whatever the board does', () => {
    const MIN = 60_000;
    expect(idleBaseMs(0, 0)).toBe(5000);
    expect(idleBaseMs(0, 4 * MIN)).toBe(5000);
    expect(idleBaseMs(0, 5 * MIN)).toBe(30_000);
    expect(idleBaseMs(0, 15 * MIN)).toBe(60_000);
    // The slower of the two rules wins.
    expect(idleBaseMs(40, 0)).toBe(15_000);
    expect(idleBaseMs(40, 5 * MIN)).toBe(30_000);
    expect(idleBaseMs(12, 1 * MIN)).toBe(10_000);
  });
});
