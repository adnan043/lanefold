import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

import {COVER_COLORS} from '../src/lib/card-cover';
import {contrastRatio} from '../src/portal/ui/contrast';

/** Colour covers and card aging (docs/product/features/card-covers-aging.md): the shades in covers.css stay readable. */
const css = readFileSync('src/app/boards/covers.css', 'utf8');
const shades = (prefix: string) => {
  const out = new Map<string, {cover: string; ink: string}>();
  const re = new RegExp(`^\\s*${prefix.replace(/[[\]()':.]/g, m => `\\${m}`)}\\[data-cover-color='(\\w+)'\\] \\{ --cover: (#[0-9a-f]{6}); --cover-ink: (#[0-9a-f]{6}); \\}`, 'gm');
  for (const m of css.matchAll(re)) out.set(m[1]!, {cover: m[2]!, ink: m[3]!});
  return out;
};
const themes = {
  light: shades(''),
  dark: shades(":root[data-theme='dark'] "),
  darkAuto: shades(":root:not([data-theme='light']):not([data-theme='contrast']) "),
};

describe('cover colours (src/app/boards/covers.css)', () => {
  for (const [theme, map] of Object.entries(themes)) {
    it(`${theme}: has a shade for each of the ten colours, and nothing else`, () => {
      expect([...map.keys()].sort()).toEqual([...COVER_COLORS].sort());
    });
    it(`${theme}: the text on a full cover is 4.5:1 or more`, () => {
      for (const [name, {cover, ink}] of map) expect(contrastRatio(cover, ink), `${theme} ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('dark mode is the same whether chosen or from the device', () => {
    expect([...themes.darkAuto]).toEqual([...themes.dark]);
  });
  it('is picked by attribute, never an inline style', () => {
    const files = ['src/app/boards/card.tsx', 'src/app/cards/cover-picker.tsx', 'src/app/cards/card-panel.tsx', 'src/app/boards/views/table-view.tsx'];
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\sstyle=\{\{/);
  });
});

describe('card aging keeps the text readable (trello.css tokens)', () => {
  // The palest an aged card gets is the list's own colour (step 3); the text keeps the card's ink.
  const trello = readFileSync('src/app/boards/trello.css', 'utf8');
  const block = (start: string) => trello.slice(trello.indexOf(start), trello.indexOf('}', trello.indexOf(start)));
  const hex = (b: string, name: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`).exec(b)![1]!;
  for (const [theme, b] of [['light', block('.app-shell .lf-board {')], ['dark', block(":root[data-theme='dark'] .app-shell .lf-board {")]] as const) {
    it(`${theme}: title, meta and overdue text are 4.5:1 on the list colour`, () => {
      for (const ink of ['--card-ink', '--card-muted', '--card-danger']) expect(contrastRatio(hex(b, ink), hex(b, '--list-bg')), `${theme} ${ink}`).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('never fades text: no opacity on the card, the title or the meta', () => {
    expect(css).not.toMatch(/\.lf-card\[data-age='\d'\](?::not\([^)]*\))?(?::hover)?\s*\{[^}]*opacity/);
    const faded = [...css.matchAll(/\.lf-card\[data-age='\d'\] ([^{]+)\{[^}]*opacity/g)].map(m => m[1]!.trim());
    for (const sel of faded) expect(sel).toMatch(/^:is\(\.lf-card-cover, \.lf-card-band\)$/);
  });
});
