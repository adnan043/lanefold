import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {boardLinkUrl, isOnBoard} from '../src/app/boards/board-menu';

/** The sidebar's board ⋯ menu (docs/product/features/boards-page.md › Board menu). */
describe('board menu', () => {
  it('copies a link with the board id only', () => {
    expect(boardLinkUrl('https://lanefold.test/', 12)).toBe('https://lanefold.test/app/b/12');
  });

  it('knows when the archived board is the open one (its page or a card on it), and only that board', () => {
    expect(isOnBoard('/app/b/12', 12)).toBe(true);
    expect(isOnBoard('/app/b/12/c/40', 12)).toBe(true);
    expect(isOnBoard('/app/b/123', 12)).toBe(false);
    expect(isOnBoard('/app/boards', 12)).toBe(false);
  });

  it('offers duplicate and archive only when the list allows them, archive after a confirm', () => {
    const src = readFileSync('src/app/boards/board-menu.tsx', 'utf8');
    expect(src).toContain('...(board.canCopy ?');
    expect(src).toContain('...(board.canAdmin ?');
    expect(src).toMatch(/const archive = \(\) =>\s*void confirm\(/);
    // A vertical ⋮ on the sidebar rows (the kit's other menus keep the horizontal ⋯).
    expect(src).toContain('icon="more-vertical"');
    const shell = readFileSync('src/app/shell.tsx', 'utf8');
    expect(shell).toContain('<BoardRowMenu board={b} workspaceId={workspaceId} />');
  });
});
