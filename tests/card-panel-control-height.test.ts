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

// FE-10: the sign-in, sign-up and forgot pages used 46 / 48px inputs; every input is --control-h.
describe('auth and search inputs use --control-h (FE-10)', () => {
  const account = readFileSync('src/styles/account.css', 'utf8');
  const app = readFileSync('src/styles/app.css', 'utf8');
  const block = (text: string, selector: string) => {
    const at = text.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return text.slice(at, text.indexOf('}', at));
  };
  it('auth inputs are exactly --control-h', () => {
    for (const selector of [".auth-card input:not([type='checkbox'])", '.auth-split .field input']) {
      const r = block(account, selector);
      expect(r).toMatch(/\bblock-size: var\(--control-h\)/);
      expect(r).toMatch(/min-block-size: var\(--control-h\)/);
    }
  });
  it('no input rule in account.css hard-codes a pixel height', () => {
    for (const m of account.matchAll(/([^{}]*\binput\b[^{}]*)\{([^}]*)\}/g)) {
      expect(m[2], m[1]!.trim()).not.toMatch(/(?:^|[\s;])(?:min-)?(?:block-size|height):\s*\d+px/);
    }
  });
  it('the toolbar search box keeps a tight line height (1.6 made it 41px)', () => {
    expect(block(app, '.search-input input')).toMatch(/line-height: 1\.25/);
  });
});
