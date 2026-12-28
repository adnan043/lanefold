import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {previewBars} from '../src/app/boards/board-list-parts';
import {TEMPLATES} from '../src/app/templates';

const read = (path: string) => readFileSync(path, 'utf8');

/**
 * The boards list (docs/product/features/boards-page.md): the filter box in the header, bigger tiles, "Start a new
 * board" under the boards, and archived boards as one slim row that opens on click.
 */
describe('boards page', () => {
  const list = read('src/app/boards/board-list.tsx');
  const parts = read('src/app/boards/board-list-parts.tsx');
  const css = read('src/app/boards/board-list.css');

  it('puts the filter box in the header beside New board, only once there are boards', () => {
    expect(list).toContain('actions={headerActions}');
    expect(list).toMatch(/hasBoards && \(\s*<div className="lf-bl-search">\s*<SearchInput/);
    expect(list).not.toContain('lf-list-tools');
  });

  it('shows the templates under the boards and in the empty state, for members and up', () => {
    expect(list.match(/\{canCreate && workspaceId > 0 && <TemplatesStrip workspaceId=\{workspaceId\} \/>\}/g)).toHaveLength(2);
    expect(parts).toContain("t('bx.list.newHeading')");
    // Every template but Blank draws one column per list; Blank shows a "+".
    for (const tpl of TEMPLATES) expect(tpl.lanes.every((_, i) => previewBars(i) >= 1 && previewBars(i) <= 3)).toBe(true);
    expect([0, 1, 2, 3].map(previewBars)).toEqual([3, 2, 1, 3]);
  });

  it('folds archived boards into a row with a count, reading the same cache the list opens', () => {
    expect(parts).toContain('aria-expanded={open}');
    expect(parts).toContain('const query = useArchivedBoards(workspaceId, true);');
    expect(parts).toContain('<ArchivedBoards workspaceId={workspaceId} open={open} />');
    expect(read('src/app/boards/archive-panel.tsx')).toContain('const query = useArchivedBoards(workspaceId, open);');
  });

  it('keeps its styles scoped to the page and its own lf-* classes', () => {
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
    for (const s of selectors.map(x => x.trim()).filter(x => !x.startsWith('@'))) expect(s, s).toMatch(/\.screen-boards|\.lf-(tpl|bl)-/);
  });
});
