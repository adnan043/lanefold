# Card-level keyboard shortcuts (roadmap item 8, gap X1)

The card keys SPEC §5 item 7 promises. One PR, branch `feat/card-shortcuts`. Client only: no route, no migration.

## What

Single keys that act on one card, the way Trello's do:

- **Which card.** On the Board view (swimlanes included): the card that has keyboard focus, otherwise the card under
  the mouse pointer, but only while the focus is nowhere in particular (the page, the board itself; not a list header
  or another button). In the open card panel: that card, from any view. A card moved by a key takes the focus, so the
  next key moves it again (in its own swimlane row).
- Every change goes through the board's and the card panel's existing actions and routes, offers **Undo** (the
  board's Undo bar; in the panel a toast with Undo, the panel's pattern for move and archive), and a move is announced
  for screen readers like a drag move ("Card X is now in Doing, position 2 of 5").
- The cheat sheet (`?`) has a new **On a card** group listing every key.

## Keys

| Key | Does | How |
| --- | --- | --- |
| `Enter` | Open the card | the card's own open (the panel route) |
| `E` | Edit the title | opens the card and puts the caret in the title (in the panel: the title) |
| `L` | Labels | opens the card with the labels picker open, as the quick menu does |
| `M` | Members | opens the card with the members picker open |
| `D` | Due date | opens the card with the dates popover open |
| `Space` | Assign or unassign me (board only; in the panel Space scrolls) | the bulk bar's assign / unassign for one card (`POST /boards/:id/cards/bulk`, the server's Undo) |
| `1` `2` `3` `4` | Priority urgent, high, medium, low | main row or number pad (a number pad key with Num Lock off is an arrow and is left alone); the card's number again clears it to none. Board: `PATCH /cards/:id`; panel: the panel's own priority write |
| `[` / `]` | Move to the previous / next list | the order on screen (pinned lists first on the plain board; folded lists passed by), same position as the quick menu's Move starts with (the card's index, kept in range); `moveCard` with its Undo |
| `Shift+↑` / `Shift+↓` | Move up / down one place in its list | past the next card the person can see (a filter or a swimlane row hides some) |
| `Esc` | Close what is open | unchanged |

`n` (add a card), `x` (select a card), `/`, `?`, `g b`, `g m` and Ctrl/Cmd+K are unchanged. The key after `g`
(within 1.5 s) is never a card key, so `g m` still goes to My Day.

## What not

- No card keys for the hovered or focused card in Table, Calendar, Timeline, Dashboard or Workload (the open panel
  still takes them).
- No `C` (new card) or `N` (new list) as SPEC lists: `n` already adds a card. No new routes, no new setting.
- No key repeat: holding a key does one thing.

## UI

- `src/app/boards/card-keys.ts`: the pure rules (which key means what, when a key is left alone, where `[` `]` and
  Shift+arrows go, the priority cycle, "am I assigned"), tested in `tests/card-keys.test.ts`.
- `src/app/boards/card-keys-host.tsx`: `CardKeys`, ONE document listener on the board screen; reads the page (focus,
  hover, open dialogs), runs the command through `useBoardActions` / `useCardActions`, and holds a polite live region
  for move announcements (in the modal while the panel is open).
- `src/app/boards/quick-action.ts`: a `title` target and `pressQuickTarget`, shared by the quick menu and the keys.
- `src/app/boards/card-keyboard-sensor.ts`: the board's keyboard drag sensor (see Decisions 7).
- `src/app/shortcuts-dialog.tsx`: the **On a card** group; named keys (Enter, Space, Shift, Esc) in the reader's
  language. Text in all 20 catalogs, and the Settings switch's description names the card keys and Shift+Space.

## Edge cases

- **Never fires** while typing in an input, textarea, select or editable text; while a menu, popover or dialog is
  open (in the card panel: when nothing is open over it); during a drag; with Ctrl, Cmd or Alt held.
- `Enter` and `Space` on a focused button or link (a card's title, the tick, a panel button) press that control as
  usual. Letters and digits still work from a card's own buttons.
- **Read-only viewers** (and an archived board): the write keys do nothing but one polite note ("You can view this board
  but not change it." / "This board is archived."), at most every 5 s. Space is not taken (it scrolls, no note), and no
  key's own job is cancelled. `Enter` still opens the card.
- A second priority or Space press on a card whose first one is still being saved waits (is ignored), so it never
  repeats from old state. Space remembers its own last change until the card face catches up.
- `[` at the first list, `]` at the last, `Shift+↑` at the top and `Shift+↓` at the bottom do nothing and say "The
  card cannot move any further that way." to screen readers. Archived lists and lists still being saved are skipped.
- `[` `]` pass by lists the person folded (or that "collapse empty lists" folds under a filter).
- A card still being saved (negative id) takes no keys. A partly loaded list places by the loaded cards, as Move does.
- Space on a card whose face shows only some assignees (more than three) reads the card once to know whether I am on it.
- Archived or done cards behave as the same actions do from the menus: a done card takes every key; an archived card
  open in the panel takes the panel's own priority write and no move (it is in no list).
- A failed write puts the card back and says why (the actions' existing failure handling); priority and assignment offer Undo only once saved.
- Focus stays on a moved card, so the next key moves it again.

## Accessibility

- WCAG 2.1.4 (character key shortcuts): the app already has a per-person switch, **Settings > Appearance > Keyboard
  shortcuts** (`lf:shortcuts`, `storedShortcuts()`). The card keys honour it, read at key time: off means no card keys.
- Moves are announced politely; priority and assignment changes are read from the Undo bar or toast.
- The cheat sheet lists every key.

## Decisions

1. Which card: Board view (swimlanes too): the focused card, else the card under the pointer; in the open panel, that
   card. Table, Calendar and Timeline are out of this PR.
2. Keys without a modifier: `Enter` open; `E` title; `L` labels; `M` members; `D` due (E/L/M/D open the panel and
   press the control, as the quick menu does); `Space` toggles me; `1`-`4` priority highest to lowest with the app's
   own values, the card's number again clears to none; `[` `]` previous / next list at the quick menu Move's default
   position; `Shift+↑/↓` one place; `Esc` unchanged.
3. Never while typing, while a modal, dialog or popover is open (in the panel: when focus is not in a field and nothing
   is open over it), or with Ctrl/Meta/Alt. In the panel Space keeps scrolling (no assign there). Read-only viewers get one polite note (existing string). Archived or done
   cards behave as the menus do.
4. Every change through the existing client actions and routes (no route, no migration), with the existing Undo; moves
   announced like drag moves.
5. Cheat sheet: a new card group in `SHORTCUT_GROUPS` with every key.
6. WCAG 2.1.4: the existing "Keyboard shortcuts" switch in Settings > Appearance (on by default) now also covers the
   card keys. No new setting.
7. Space and Enter on a focused card used to pick it up for a keyboard drag. While single-key shortcuts are on they
   are the card's keys, so a card is picked up with **Shift+Space** (or Shift+Enter); with them off, Space and Enter
   pick it up as before. Lists are unchanged. The screen reader instructions on the board say which.
8. Assign me uses the bulk bar's write for one card (the server builds the exact Undo). Priority on the board uses the
   board's optimistic card write; in the panel, the panel's own.
9. Hover only counts while the focus is nowhere in particular; after a move the moved card takes the focus.
