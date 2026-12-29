import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

import {usageTone} from '../src/app/settings/billing-query';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const en = JSON.parse(read('src/i18n/messages/en.json')) as Record<string, string>;

describe('settings menu (docs/product/features/settings-redesign.md)', () => {
  const nav = read('src/app/settings/nav.tsx');
  const order = [...nav.matchAll(/\{to: '(\/settings\/[a-z-]+)'/g)].map(m => m[1]);

  it('lists the person\'s own sections first, then the workspace\'s, every route once', () => {
    expect(order).toEqual([
      '/settings/account',
      '/settings/appearance',
      '/settings/language',
      '/settings/notifications',
      '/settings/workspace',
      '/settings/billing',
      '/settings/audit',
      '/settings/webhooks',
      '/settings/import-export',
    ]);
    const routes = read('src/app/routes.tsx');
    for (const to of order) expect(routes).toContain(`settingsRoute('${to}'`);
  });

  it('shows the audit log to owners and admins only (the server checks again)', () => {
    expect(nav).toMatch(/to: '\/settings\/audit'[^}]*admin: true/);
    expect(nav).toContain("current?.role === 'owner' || current?.role === 'admin'");
  });

  it('takes the place of the board list in the sidebar on every settings screen', () => {
    const shell = read('src/app/shell.tsx');
    expect(shell).toContain("(m.routeId as string).startsWith('/settings')");
    expect(shell).toContain('<SettingsMenu switcher={<WorkspaceSwitcher stay />} />');
    // Switching workspace from Settings stays on the same settings screen.
    expect(shell).toContain("if (!stay) void navigate({to: '/boards'});");
    // The rail and dock link are lit on every settings screen, not only Appearance.
    expect(shell).toContain("className={onSettings ? 'lf-rail-link lf-rail-end active' : 'lf-rail-link lf-rail-end'}");
  });

  it('keeps the row of links for phones and a folded sidebar', () => {
    const css = read('src/app/settings/settings.css');
    expect(css).toMatch(/\.lf-settings-nav \{\s*display: none;/);
    expect(css).toContain(".lf-shell[data-panel='closed'] .lf-settings-nav");
    expect(css).toMatch(/@media \(max-width: 960px\) \{\s*\.lf-settings-nav \{\s*display: flex;/);
  });

  it('every menu name has English words', () => {
    for (const key of [...nav.matchAll(/label: '([a-zA-Z.]+)'/g)].map(m => m[1]!)) expect(en[key], key).toBeTruthy();
  });
});

describe('one type scale on every settings screen', () => {
  const css = read('src/app/settings/settings.css');
  it('declares the scale once and uses only regular, medium and semibold', () => {
    for (const name of ['--set-title: 1.375rem', '--set-h: 1rem', '--set-row: 0.875rem', '--set-small: 0.8125rem', '--set-eyebrow: 0.6875rem']) expect(css).toContain(name);
    const weights = new Set([...css.matchAll(/font-weight: (\d+)/g)].map(m => m[1]));
    for (const weight of weights) expect(['400', '500', '600']).toContain(weight);
  });

  it('every settings screen is a SettingsPage (no old tab strip on top of a bare page)', () => {
    for (const file of ['account', 'appearance', 'language', 'notifications', 'workspace', 'billing', 'audit', 'webhooks', 'import-export']) {
      const src = read(`src/app/settings/${file}.tsx`);
      expect(src, file).toContain('<SettingsPage');
      expect(src, file).not.toContain('<SettingsNav />');
    }
  });
});

describe('billing usage tiles', () => {
  it('warn from 90% and turn red at the limit', () => {
    expect(usageTone(1, 10)).toBe('ok');
    expect(usageTone(8, 10)).toBe('ok');
    expect(usageTone(9, 10)).toBe('warning');
    expect(usageTone(10, 10)).toBe('danger');
    expect(usageTone(12, 10)).toBe('danger');
    expect(usageTone(500, null)).toBe('ok');
    expect(usageTone(0, 0)).toBe('ok');
    expect(usageTone(1, 0)).toBe('danger');
  });
});

describe('settings wording', () => {
  it('no settings text still speaks of chat (it was removed)', () => {
    for (const key of ['audit.description', 'audit.emptyBody', 'workspaceSettings.archive.dialogBody', 'account.removed.withContent']) {
      expect(en[key]!.toLowerCase(), key).not.toContain('chat');
    }
  });

  it('the audit log offer behind the Team plan shows no invented names: only shapes', () => {
    const src = read('src/app/settings/audit.tsx');
    expect(src).toContain('<ol className="lf-audit-ghost" aria-hidden="true">');
    expect(src).toMatch(/GHOST_ROWS = \[[\d, ]+\] as const/);
  });

  it('the import drop area reads the file the same way as the picker', () => {
    const src = read('src/app/settings/import-export.tsx');
    expect(src).toContain('if (file) void load(file);');
    expect(src).toContain('if (file && !busy) void load(file);');
    // The real input stays mounted (and labelled) for keyboard and screen readers.
    expect(src).toContain("aria-label={t('importExport.file.label')}");
  });
});
