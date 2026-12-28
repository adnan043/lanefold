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
