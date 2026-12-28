# Swimlanes (roadmap item 4, gap B7)

The Board view split into horizontal rows, one per person, label or priority, with the board's lists as columns.
Dragging a card into another row changes that card. Decision D1 brought swimlanes back; the earlier prototype (deleted
in commit `1ff35c1`) is a reference only (D8): it was view-only and is rebuilt here to the current rules.

## Decisions (owner, 2026-12-28)

| Question | Answer |
| --- | --- |
| Drag across rows | **Changes the card.** The row's value is swapped: Ana's row → Raj's row unassigns Ana and assigns Raj; High → Low sets priority Low; label Bug → Design removes Bug and adds Design. One Undo takes the whole drop back. Dragging between lists inside a row works as on the board. |
| Group by | Assignee, label, priority. Dropdown custom fields can follow later. |
| Where | A "Group by" control in the board header (None / Assignee / Label / Priority). It turns the Board view into rows. Each person's choice is kept per board on their device (localStorage), like the chosen view. |
| Rows | Rows with cards, plus empty rows as drop targets: every board member who can work on cards (admins and members), every label of the board, every priority. One switch hides the empty rows. |

## What a row is

- **Assignee**: one row per person. A card with two people shows in both rows. A card with nobody is in "No one".
- **Label**: one row per label. A card with two labels shows in both. A card with no label is in "No label".
- **Priority**: Urgent, High, Medium, Low, None, in that order.
- People and labels are sorted by name, the "No one" / "No label" row last.
- The board filter applies: a hidden card is in no row. Rows show only loaded cards. Lists the board left unloaded (the
  card cap) load their first page when rows open, and "Load more" brings the rest (the Table view's helper).

## Dropping a card

Inside its row, a drop is the board's exact move (`moveCardAfter`), placed right after the card shown above it in that
cell. Into another row, the card also changes, through the existing bulk route `POST /boards/:id/cards/bulk` for that
one card (it already checks the person may write, keeps one activity row per change, and answers the exact inverse):

| Group | From → to | Requests |
| --- | --- | --- |
| Priority | any → P | `set_priority P` |
| Assignee | A → B | `assign B` (unless B is already on it), `unassign A` |
| Assignee | No one → B | `assign B` |
| Assignee | A → No one | `unassign` each person on the card |
| Label | X → Y | `label_add Y` (unless already on it), `label_remove X` |
| Label | No label → Y | `label_add Y` |
| Label | X → No label | `label_remove` each label on the card |

The card shows in its new row at once (the cached board is patched), and the board's own sync then confirms it. A
failed request reloads the board and says why. Undo replays the server's inverse steps (newest first), then the move.

Not while grouped: ticking cards for bulk actions (the Select button hides), and dragging lists to reorder them.

## Files

- `src/app/boards/swimlane-logic.ts`: pure rules (rows, drop requests, drop place, drag ids, the stored choice).
- `src/app/boards/swimlane-menu.tsx`: the Group by control and the stored choice (loads with the board screen).
- `src/app/boards/swimlanes.tsx`: the rows canvas, loaded only once a board is grouped (its own drag context: card ids
  carry the row, so a card in two rows is two drag items), the optimistic patch and the undo.
- `src/app/boards/swimlanes.css`: logical properties only (in `tests/rtl-contract.test.ts`).
- `src/app/boards/card.tsx`: `SortableCard` takes an optional drag id (the board keeps `card-<id>`).
- `src/portal/ui/icon.tsx`: a `rows` icon for the control.
- Strings: `sw.*` in all 20 catalogs. `tests/i18n.test.ts` and `tests/marketing.test.ts` no longer list swimlanes as a
  removed feature.
- `src/app/boards/board-screen.tsx`: the control in the header; rows instead of the board when grouped.

No new route, no migration. The board labels come from `GET /boards/:id/labels` (the bulk bar's cache) and the people
from `GET /boards/:id/people` (the board members dialog's cache).

## Tests

`tests/swimlanes.test.ts`: rows for each grouping (with and without empty rows, the filter, order, a card in two rows),
the requests for every drop in the table above, the drop place, drag id parsing, the stored choice.
