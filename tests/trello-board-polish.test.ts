import {readdirSync, readFileSync} from 'node:fs';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {applyLabelMode, storedLabelMode, toggleLabelMode} from '../src/app/boards/label-mode';

/** PR 2 of docs/product/features/trello-board-ui.md: the polish after the Trello look. */
const read = (p: string) => readFileSync(p, 'utf8');

describe('card labels: names or colour bars', () => {
  const store = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const g = globalThis as Record<string, unknown>;
  beforeEach(() => {
    store.clear();
    for (const k of Object.keys(dataset)) delete dataset[k];
    g.window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
    g.document = {documentElement: {dataset}};
  });
  afterEach(() => {
    delete g.window;
    delete g.document;
  });

  it('starts with names, and remembers bars in this browser', () => {
    expect(storedLabelMode()).toBe('text');
    applyLabelMode('bars');
    expect(dataset.labels).toBe('bars');
    expect(storedLabelMode()).toBe('bars');
    applyLabelMode('text');
    expect(dataset.labels).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it('a click on a label (toggle) switches both ways', () => {
    toggleLabelMode();
    expect(storedLabelMode()).toBe('bars');
    toggleLabelMode();
    expect(storedLabelMode()).toBe('text');
  });

  it('Settings > Appearance offers the same choice without a mouse, and Reset brings names and light back', () => {
    const src = read('src/app/settings/appearance.tsx');
    // A segmented control (a radio group: arrow keys move and pick) in its own row.
    expect(src).toContain("label={t('appearance.labels.title')}");
    expect(src).toMatch(/value: 'text', label: t\('appearance\.labels\.text'\)/);
    expect(src).toMatch(/value: 'bars', label: t\('appearance\.labels\.bars'\)/);
    const reset = src.slice(src.indexOf('const reset = async'), src.indexOf('return (', src.indexOf('const reset = async')));
    expect(reset).toContain("applyLabelMode('text')");
    expect(reset).toContain("applyTheme('light')");
    expect(reset).toContain("themeMode: 'light'");
  });
});

describe('list menu', () => {
  it('"Add card" comes first and opens the list\'s composer', () => {
    const menu = read('src/app/boards/lane-menu.tsx');
    const add = menu.indexOf("t('laneMenu.addCard')");
    expect(add).toBeGreaterThan(-1);
    expect(add).toBeLessThan(menu.indexOf("t('laneMenu.copy"));
    expect(read('src/app/boards/lane.tsx')).toMatch(/onAddCard=\{\(\) => setAddRequest\(n => n \+ 1\)\}/);
  });

  it('"Add a list" stays open after a save, ready for the next name, like Trello', () => {
    const src = read('src/app/boards/composers.tsx');
    const fn = src.slice(src.indexOf('export function LaneComposer'));
    const save = fn.slice(fn.indexOf('await onAdd(value);'), fn.indexOf('} catch', fn.indexOf('await onAdd(value);')));
    expect(save).toContain("setName('')");
    expect(save).not.toContain('close()');
    expect(fn).toContain('if (open && !pending) input.current?.focus();');
  });
});

describe('card panel', () => {
  it('the list pill wears the list colour, with readable text on it', () => {
    const pop = read('src/app/cards/move-popover.tsx');
    expect(pop).toContain("setProperty('--lane', current.colorHex)");
    expect(pop).toMatch(/setProperty\('--lane-ink', readableOn\(current\.colorHex\)\)/);
    expect(pop).toContain("data-colored={current.colorHex ? '' : undefined}");
    const css = read('src/app/cards/trello-card.css');
    const at = css.indexOf('.cd-dialog .cd-lane-chip[data-colored] {');
    expect(at).toBeGreaterThan(-1);
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toContain('background: var(--lane)');
    expect(rule).toContain('color: var(--lane-ink)');
  });

  it('is 1080px wide, set in the rule that wins (design.css :root), not a weaker one that never applies', () => {
    const design = read('src/app/design.css');
    const at = design.indexOf(':root .cd-dialog .cd-panel {');
    expect(design.slice(at, design.indexOf('}', at))).toContain('inline-size: min(67.5rem, calc(100vw - 2rem))');
    expect(read('src/app/cards/trello-card.css')).not.toMatch(/\.cd-dialog \.cd-panel \{\s*inline-size/);
  });
});

describe('right to left', () => {
  it('double chevrons (collapse a list, the sidebar toggle, move all cards) mirror like single ones', () => {
    const src = read('src/portal/ui/icon.tsx');
    const set = src.slice(src.indexOf('const DIRECTIONAL'), src.indexOf(']);', src.indexOf('const DIRECTIONAL')));
    expect(set).toContain("'chevrons-left'");
    expect(set).toContain("'chevrons-right'");
  });
});

describe('old board CSS is gone', () => {
  const files = [
    'src/app/app.css', 'src/app/design.css', 'src/app/responsive.css', 'src/app/boards/polish.css', 'src/app/boards/a11y.css',
    'src/app/boards/trello.css', 'src/app/boards/views/views.css',
  ];
  it('no rules for the floating toolbar, the filter row or the drag grip that the board no longer renders', () => {
    for (const f of files) expect(read(f), f).not.toMatch(/\.lf-board-head|\.lf-board-top|\.lf-grip\b/);
  });
});

describe('"list", not "lane", in what people read', () => {
  it('no English message says lane (the {lane} placeholder is a name, not a word)', () => {
    const en = JSON.parse(read('src/i18n/messages/en.json')) as Record<string, string>;
    const bad = Object.entries(en).filter(([, v]) => /\blanes?\b/i.test(v.replace(/\{lane\}/g, '')));
    expect(bad).toEqual([]);
  });

  it('server error messages say list', () => {
    const dir = 'src/server/routes';
    for (const f of readdirSync(dir).filter(n => n.endsWith('.ts'))) {
      const quoted = read(`${dir}/${f}`).match(/(['`])[A-Z][^'`\n]*\blanes?\b[^'`\n]*\1/g) ?? [];
      expect(quoted.filter(s => /\s/.test(s) && /[.!?]['`]$/.test(s)), f).toEqual([]);
    }
  });
});
