# Fixed sidebar (2026-12-28)

Why: the owner asked for a sidebar that stays on screen, with a design like the one in a work-management tool they use
("sidebar are fixed with a beautiful design, so we also want that at our platform"). Lanefold's sidebar was an icon
rail that opened on hover, and on a board it was hidden behind the menu button. It now works and looks like that tool's:
it is fixed, and it comes in two parts. Only the layout and behaviour were followed. No name, logo, icon,
illustration or colour was copied: everything uses Lanefold's own tokens and icons.

## What it looks like

- **Frame**: the rail, the strip above the panel and the top bar share one colour (`--surface`). The workspace panel and
  the page are sheets on it (`--bg` and `--card`, with a 1px `--line` edge). The panel has a 16px rounded top corner
  facing the rail. When the panel is folded away, the page takes that corner.
- **Brand row** (48px, the top of the sidebar): the logo sits over the rail and the site's name over the panel. It
  links to the website.
- **Icon rail** (72px): My Day, Boards and Members, each an icon with its short name under it, then a divider and
  Settings at the foot. The current home is tinted with `--accent-soft`. Boards stays lit while a board is open.
- **Workspace panel** (264px), from top to bottom:
  - a head with "Workspace", a search button (opens the palette) and the « arrow (folds the panel away);
  - the workspace switcher, with a square **+** beside it (New board, for workspace members and up);
  - **All boards** (the boards screen);
  - on a board, a **Board** group: Dashboard, Workload and Archived cards (these were in the old sidebar);
  - **Starred**, then **Boards**: the workspace's boards. Each shows a colour swatch and its name, and the open board
    is tinted. The list scrolls inside the panel;
  - a pinned foot: **Keyboard shortcuts**.

## How it works

- **Fixed**: the sidebar is `position: sticky` and the full height of the window on every `/app` page, board pages
  included (wider than 960px).
- **Fold the panel**: the « arrow hides the panel, leaving only the rail; a » arrow at the top of the rail brings it
  back. The choice is remembered in this browser (`localStorage` `lf-panel`, `0` = folded). Focus moves to the arrow
  that replaced the one pressed, and both arrows carry `aria-controls` and `aria-expanded`.
- **Phones and tablets** (960px and under): the whole sidebar (rail and panel) is the drawer behind the menu button,
  `min(336px, 92vw)` wide. The panel is always open there, and the fold arrows are hidden. Esc or the scrim closes
  it, as before. The bottom dock is unchanged.
- **The boards list** uses the boards screen's own read and cache (`boardsQuery`: keyset, 30 a page). It shows the
  first page, or every page that screen has already loaded, with a 60-second stale time. It adds no route and no
  query. A swatch shows the board's colour or gradient, never its photo, so nobody downloads a full photo for an
  18px square.
- **Right to left**: logical properties only. The panel's corner, the arrows and the drawer mirror by themselves.

## Files

- `src/app/shell.tsx`: the rail, the panel, `SidebarBoards`, and the fold state.
- `src/app/sidebar.css`: every style. It is loaded by `src/pages/app/[...path].astro` after `design.css` and scoped to
  `.lf-shell` and `lf-*` classes, because the site dashboard shares `design.css` and keeps its own sidebar.
- `src/app/design.css`: the old hover rail and the board-page drawer are removed. On a board, the logo appears in the
  top bar only on phones and tablets.
- Tests: `tests/fixed-sidebar.test.ts`, plus `sidebar.css` in the logical-properties guard
  (`tests/rtl-contract.test.ts`).

No new catalog strings: it reuses `nav.*`, `dock.*`, `boards.*`, `shell.search` and `shortcuts.menu`.
