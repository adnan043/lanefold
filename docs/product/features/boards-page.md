# Boards page: a fuller list (2026-12-28)

Why: the owner found `/app/boards` empty and blank. It had one small tile in a corner, the filter box on its own row,
and a large empty dashed box for archived boards. They asked for a fuller page without adding unnecessary things, and
chose option B of the prototype (https://claude.ai/artifact/SEQgvur6Pd4F99h3TVdj1G).

No new data and no new route: the page shows the board's name, background, Private label and star, as before.

## What changed

- **Header**: the filter box sits beside New board (one row less). It appears once the workspace has boards.
- **Board tiles**: bigger, with a 7rem cover, in a grid that fills the width (about 4 to 6 across on a laptop).
  "Starred" and "All boards" show their count. "All boards" shows `30+` while more pages wait.
- **Start a new board**: the 4 templates the app already had (Blank, Sprint, Content calendar, Personal). Before this
  change they only appeared when a workspace had no boards. Each card draws the template's lists as small columns,
  and one click makes the board and opens it. The section shows for workspace members and up (not viewers), under the
  boards and in the empty state.
- **Archived boards**: one slim row with the count ("None", or the number loaded). It opens the list with Restore and
  is closed by default. The count comes from the list's own first page (`useArchivedBoards`, the same cache), so
  opening it costs no second read. Before this change, the page read that page on every visit anyway.

## Files

- `src/app/boards/board-list.tsx`: the header actions, the counts, the templates under the boards.
- `src/app/boards/board-list-parts.tsx`: `TemplatesStrip` (with the preview, `previewBars`) and `ArchivedBoardsSection`
  (the slim row).
- `src/app/boards/archive-panel.tsx`: `useArchivedBoards`, shared by the row and the list.
- `src/app/boards/board-list.css`: every style, scoped to `.screen-boards` and `lf-tpl-*` / `lf-bl-*` classes, with
  logical properties only (in the guard in `tests/rtl-contract.test.ts`). The unused `.lf-list-tools` rule is gone
  from `settings.css`.
- Tests: `tests/boards-page.test.ts`.
- Strings: `bx.list.newHeading`, `bx.list.newHint` and `bx.list.archivedNone` in all 20 languages. `tpl.strip` is
  removed, because nothing reads it any more.

## Board menu in the sidebar (⋯)

Each board in the sidebar's Starred and Boards lists has a vertical ⋮ menu (the kit's `Menu` with `icon="more-vertical"`). It shows when you hover over the row, when the row
has keyboard focus, or while the menu is open, and always on touch screens. It offers:

- **Star board / Remove star**: for anyone who can see the board. It uses the same write chain as the boards page
  (`useStarBoard`).
- **Copy link**: `/app/b/<id>`, with the board's id only.
- **Duplicate board**: for board writers who are workspace members or above. It makes "<name> (copy)" and opens it, as
  board settings does.
- **Archive board**: for board admins, after a confirm. Archiving the board that is open goes back to the boards list.

The workspace's board list (`GET /workspaces/:id/boards`) now says per board `canAdmin` and `canCopy`. They are worked
out from my workspace role and my seat on the board, with the same `resolveBoardRole` the board routes use, in the same
single query (one more nested select of my own seat). The routes still check every call. The integration test
`board extras › the board list says what each board's menu may offer` keeps the flags and the routes in step.
Files: `src/app/boards/board-menu.tsx`, `src/app/shell.tsx` (`SidebarBoards`), `src/app/sidebar.css`.
Strings: `boards.menuFor`, `boards.copyLink` and `boards.linkCopyFailed` in all 20 languages.
