import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');

/**
 * The /app sidebar is fixed (docs/product/features/fixed-sidebar.md): an icon rail with each home's name under its
 * icon, and a workspace panel beside it that its arrow folds away. It stays on board pages too.
 */
describe('fixed sidebar', () => {
  const shell = read('src/app/shell.tsx');
  const css = read('src/app/sidebar.css');
  const design = read('src/app/design.css');

  it('is loaded by the app page after design.css, and only there (the site dashboard keeps its own sidebar)', () => {
    const page = read('src/pages/app/[...path].astro');
    expect(page.indexOf("import '../../app/sidebar.css';")).toBeGreaterThan(page.indexOf("import '../../app/design.css';"));
    expect(read('src/pages/dashboard/[...path].astro')).not.toContain('sidebar.css');
    // Every selector of the sheet is the app's own: lf-* classes, or scoped under .lf-shell.
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
    for (const s of selectors.map(x => x.trim()).filter(x => !x.startsWith('@'))) expect(s, s).toMatch(/\.lf-/);
  });

  it('has a rail with named homes, Settings at its foot, and a panel with the switcher, new board and the boards', () => {
    expect(shell).toContain('className="app-sidebar lf-sidebar"');
    expect(shell).toMatch(/className="lf-rail-text">\{t\(item\.dock\)\}/);
    expect(shell).toContain("className={onSettings ? 'lf-rail-link lf-rail-end active' : 'lf-rail-link lf-rail-end'}");
    expect(shell).toContain('<WorkspaceSwitcher />');
    expect(shell).toMatch(/icon="plus"[^>]*label=\{t\('boards\.new'\)\}/);
    expect(shell).toContain('<SidebarBoards workspaceId={current.id} />');
    // The boards share the boards screen's read and cache; a swatch never downloads the board's photo.
    expect(shell).toContain('useInfiniteQuery({...boardsQuery(workspaceId)');
    expect(shell).toMatch(/bgKind: b\.bgKind === 'image' \? 'solid' : b\.bgKind, bgImage: null/);
  });

  it('folds the panel with its arrow, remembers it, and gives focus to the arrow that replaced it', () => {
    expect(shell).toContain("window.localStorage.getItem('lf-panel') !== '0'");
    expect(shell).toContain("data-panel={panelOpen ? 'open' : 'closed'}");
    expect(shell).toMatch(/panelOpen \? '\.lf-panel-collapse' : '\.lf-rail-expand'/);
    expect(shell).toMatch(/aria-controls="lf-panel"/);
    expect(css).toMatch(/\[data-panel='closed'\] \.lf-panel \{\s*display: none;/);
  });

  it('stays on a board: no drawer-only sidebar on wide screens, the old hover rail is gone', () => {
    expect(design).not.toMatch(/\[data-on-board\][^{]*\.app-sidebar/);
    expect(design).not.toMatch(/data-rail/);
    expect(shell).not.toMatch(/lf-rail-pinned|data-rail/);
    expect(shell).not.toMatch(/const phone = onBoard/);
  });

  it('is the drawer on phones and tablets, with the panel always open and no fold arrows', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 960px)'));
    expect(phone).toMatch(/\.lf-panel-collapse,\s*\.lf-shell \.lf-rail-expand \{\s*display: none;/);
    expect(css.slice(css.indexOf('@media (min-width: 961px)'), css.indexOf('@media (max-width: 960px)'))).toContain(
      "[data-panel='closed'] .lf-panel"
    );
  });
});
