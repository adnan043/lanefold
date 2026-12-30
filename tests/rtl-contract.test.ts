import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('RTL contract', () => {
  it('Icon mirrors the directional set automatically', () => {
    const src = read('src/portal/ui/icon.tsx');
    for (const n of ['arrow-left', 'arrow-right', 'chevron-left', 'chevron-right']) expect(src).toContain(`'${n}'`);
    expect(src).toContain("'icon-flip'");
  });
  it('Menu resolves start/end against computed direction', () => {
    expect(read('src/portal/ui/overlay.tsx')).toMatch(/direction === 'rtl'/);
  });
  it('i18n.css resets tracking for cursive scripts and raises Urdu line-height', () => {
    const css = read('src/styles/i18n.css');
    expect(css).toMatch(/letter-spacing: 0 !important/);
    expect(css).toMatch(/:lang\(ur\)/);
    expect(css).toMatch(/line-height: 1\.9/);
  });
});

describe('app CSS style guard', () => {
  const files = [
    'src/app/app.css', 'src/app/design.css', 'src/app/responsive.css', 'src/app/phase3.css', 'src/app/tables.css',
    'src/app/boards/mirrors.css', 'src/app/cards/card-links.css',
    'src/app/cards/sub-cards.css',
    'src/app/boards/a11y.css', 'src/app/boards/lane-menu.css', 'src/app/boards/polish.css', 'src/app/boards/settings.css',
    'src/app/cards/cards.css', 'src/app/cards/a11y.css', 'src/app/cards/votes.css', 'src/app/notifications/bell.css',
    'src/app/settings/settings.css', 'src/app/members/members.css', 'src/app/sidebar.css',
    'src/app/boards/views/views.css', 'src/app/boards/views/dashboard.css', 'src/app/boards/views/flow.css', 'src/app/boards/views/workload.css', 'src/app/boards/board-list.css', 'src/app/boards/swimlanes.css', 'src/app/boards/views/timeline.css', 'src/app/boards/covers.css', 'src/app/search/search.css',
  ];
  it('uses logical properties only (no physical left/right)', () => {
    const bad = /(margin|padding)-(left|right)|border-(left|right)\b|text-align:\s*(left|right)|float:\s*(left|right)|(^|[\s;{])(left|right):\s*[-\d.]/m;
    for (const f of files) expect(read(f), f).not.toMatch(bad);
  });
  it('keeps a coarse-pointer 44px target block and a reduced-motion rule', () => {
    expect(read('src/app/responsive.css')).toMatch(/pointer: coarse[\s\S]*min-block-size: 44px/);
    expect(read('src/styles/a11y.css')).toMatch(/prefers-reduced-motion: reduce/);
  });
  // FE-7 / FE-11: the board's small controls and the website header / auth tabs get 44px under a coarse pointer.
  it('covers the board toolbar, card tick and pencil, website header and auth tabs with 44px touch targets', () => {
    const coarse = (file: string) => {
      const css = read(file);
      const i = css.indexOf('@media (pointer: coarse)');
      expect(i, file).toBeGreaterThanOrEqual(0);
      return css.slice(i);
    };
    const app = coarse('src/app/responsive.css');
    for (const sel of ['.lf-bh :is(.button, .button-sm, .btn, .icon-btn, .lf-view-btn, .menu-trigger)', '.lf-card :is(.lf-done-toggle, .lf-card-tools .menu-trigger)::after']) {
      const at = app.indexOf(sel);
      expect(at, sel).toBeGreaterThanOrEqual(0);
      expect(app.slice(at, app.indexOf('}', at)), sel).toMatch(/min-block-size: 44px/);
    }
    const site = coarse('src/styles/a11y.css');
    for (const sel of [':root .site-nav a', '.site-header :is(.button, .small-button)', ':root .auth-tab']) expect(site, sel).toContain(sel);
    expect(site.slice(site.indexOf(':root .site-nav a'))).toMatch(/^[^}]*min-block-size: 44px/);
  });
  // FE-11: the pencil covered the end (LTR) or the start (RTL) of the card title.
  it('a card with the pencil keeps a logical inline-end strip free on its title row, larger on touch', () => {
    const css = read('src/app/boards/trello.css');
    const sel = '.app-shell .lf-card:has(.lf-card-tools) .lf-card-top {';
    const desk = css.indexOf(sel);
    expect(desk).toBeGreaterThanOrEqual(0);
    const px = (from: number) => Number(/padding-inline-end: (\d+)px/.exec(css.slice(from, css.indexOf('}', from)))![1]);
    // The Trello-like board (2026-12-23): ONE 28px pencil for mouse and touch, so one strip covers both:
    // pencil size + its 8px inset - the card's 12px padding, at least.
    expect(css.indexOf(sel, desk + 1)).toBe(-1);
    expect(css).toMatch(/\.lf-card-tools \.menu-trigger \{[^}]*inline-size: 28px/);
    expect(px(desk)).toBeGreaterThanOrEqual(28 + 8 - 12);
  });
  it('the phone nav drawer moves focus in and Esc returns it to the menu button', () => {
    const src = read('src/app/shell.tsx');
    expect(src).toMatch(/\.app-sidebar \.app-nav-link'\)\?\.focus/);
    expect(src).toMatch(/\.app-menu-button'\)\?\.focus/);
  });
});
