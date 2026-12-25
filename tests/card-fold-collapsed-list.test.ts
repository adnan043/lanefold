import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

// docs/product/features/trello-board-ui.md, PR 1 (card fold, collapsed lists): the card's folded corner and the upright collapsed list.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/app/boards/trello.css');
const lane = read('src/app/boards/lane.tsx');
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

describe('card fold', () => {
  it('sits on the inline-end corner, painted with the list surface, under the card tools', () => {
    const fold = rule('.app-shell .lf-card::before');
    expect(fold).toMatch(/inset-inline-end:/);
    expect(fold).not.toMatch(/(^|\s)(left|right):/m);
    expect(fold).toMatch(/var\(--lane-surface\)/);
    expect(fold).toMatch(/var\(--fold-ink\)/);
    expect(fold).toMatch(/pointer-events: none/);
    expect(fold).toMatch(/z-index: 5/);
  });
  it('takes the list colour on a coloured list and a neutral grey in both themes otherwise', () => {
    expect(rule('.app-shell .lf-lane[data-colored] .lf-card')).toMatch(/--fold-ink: var\(--lane\)/);
    expect(css.match(/--fold-neutral: #[0-9a-f]{6};/g)?.length).toBe(3); // light, dark, dark by device
  });
  it('every list (plain and coloured) defines the surface the fold paints with', () => {
    expect(rule('.app-shell .lf-lane')).toMatch(/--lane-surface: var\(--list-bg\)/);
    expect(css).toMatch(/--lane-surface: color-mix\(in oklab, var\(--lane\) 24%, var\(--list-bg\)\)/);
  });
  it('mirrors in right-to-left from the card’s own direction and is gone on a held card', () => {
    expect(rule('.app-shell .lf-card:dir(rtl)::before')).toMatch(/to bottom right/);
    expect(rule('.app-shell :is(.lf-card[data-dragging], .lf-card-overlay)::before')).toMatch(/content: none/);
  });
});

describe('collapsed list', () => {
  it('is a narrow upright strip with its name running top to bottom', () => {
    expect(rule(':root .app-shell .lf-lane[data-collapsed]')).toMatch(/inline-size: 2\.5rem/);
    expect(rule('.app-shell .lf-lane[data-collapsed] .lf-lane-head')).toMatch(/flex-direction: column/);
    const name = rule('.app-shell .lf-lane[data-collapsed] .lf-lane-name');
    expect(name).toMatch(/writing-mode: vertical-rl/);
    expect(name).toMatch(/text-overflow: ellipsis/);
    expect(rule('.app-shell .lf-lane[data-collapsed] .lf-lane-collapse')).toMatch(/order: -1/);
  });
  it('opens on a click, and offers no rename or menu while collapsed', () => {
    expect(lane).toMatch(/onClick=\{collapsed \? event =>/);
    expect(lane).toMatch(/editable=\{canWrite && !pending && !collapsed\}/);
    expect(lane).toMatch(/canWrite && !pending && !collapsed && \(\s*<LaneMenu/);
  });
});
