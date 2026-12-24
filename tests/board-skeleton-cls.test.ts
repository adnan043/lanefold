import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

// PERF-2: the board skeleton had no filter row, so the lanes moved down by that row's height when the board painted
// (Lighthouse CLS 0.105 on /app/b/:id, mobile). The skeleton now draws the row, and the row has one minimum height.
describe('board skeleton keeps the lanes where the board puts them (PERF-2)', () => {
  const skeleton = readFileSync('src/app/boards/polish.tsx', 'utf8');
  const screen = readFileSync('src/app/boards/board-screen.tsx', 'utf8');
  const design = readFileSync('src/app/design.css', 'utf8');

  // The Trello-like board (2026-12-23): the filter row is now part of ONE board header (`.lf-bh`) above the lists.
  it('the skeleton draws the board header before its lanes, like the board', () => {
    const body = skeleton.slice(skeleton.indexOf('export function BoardSkeleton'), skeleton.indexOf('export function FailureBar'));
    expect(body.indexOf('className="lf-bh"')).toBeGreaterThan(0);
    expect(body.indexOf('className="lf-bh"')).toBeLessThan(body.indexOf('lf-skel-lanes'));
    expect(screen.indexOf('className="lf-bh"')).toBeLessThan(screen.indexOf('<BoardCanvas'));
  });

  it('the board header has a fixed minimum height in the host CSS (loaded before the board chunk)', () => {
    const at = design.indexOf('.app-shell .lf-bh {');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(design.slice(at, design.indexOf('}', at))).toMatch(/min-block-size: 56px/);
  });
});
