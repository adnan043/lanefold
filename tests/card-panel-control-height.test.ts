import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

// FE-8: the card panel's priority select, property pickers and checklist due pickers use the app-wide --control-h.
const css = readFileSync('src/app/cards/trello-card.css', 'utf8');
const rule = (selector: string) => {
  const at = css.indexOf(selector);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

describe('card panel control height (FE-8)', () => {
  it('the property grid controls (priority select, date pickers, inputs) are --control-h', () => {
    const r = rule(':root .cd-dialog .cd-props .select-trigger');
    expect(r).toMatch(/block-size: var\(--control-h\)/);
    expect(r).toMatch(/min-block-size: var\(--control-h\)/);
  });
  it('the checklist row (due picker, assignee, menu) shares --control-h', () => {
    expect(rule('.cd-dialog .cd-checklist .cd-item-due .picker-trigger {')).toMatch(/min-block-size: var\(--control-h\)/);
    expect(rule('.cd-item-assign {')).toMatch(/block-size: var\(--control-h\)/);
    expect(rule('.cd-dialog .cd-checklist .cd-item .menu-trigger {')).toMatch(/min-block-size: var\(--control-h\)/);
  });
  it('no picker or select in the panel hard-codes 28 or 36px', () => {
    for (const m of css.matchAll(/([^{}]*(?:picker-trigger|select-trigger)[^{}]*)\{([^}]*)\}/g)) {
      expect(m[2], m[1]!.trim()).not.toMatch(/block-size:\s*(1\.75rem|2\.25rem|28px|36px)/);
    }
  });
});
