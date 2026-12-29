# More custom field types: multi-select, URL, person (roadmap item 14, gap C10)

Branch `feat/custom-field-types`. A board's custom fields had five types: dropdown, text, number, date and checkbox.
This adds three more, like Trello's and Jira's: **multi-select**, **URL** and **person**.

## What

- **Multi-select** (`multi`): options managed exactly like a dropdown's (name and colour, up to 30 per field, added
  when the field is made or later under Edit). A card can hold **up to 10** of them. On the card they show as coloured
  chips; the field opens a popover with a checkbox per option, and each tick saves the whole set. Deleting an option
  takes it off every card.
- **URL** (`url`): one link per card. Only `http://` and `https://`, at most 2048 characters, checked on the server and
  the same way in the panel (`src/lib/field-values.ts`). The server stores it normalised (`URL.href`) and **never
  fetches it**: no preview, no outbound call. It shows as the host and path, shortened (`example.com/docs/guide`), and
  opens in a new tab with `rel="noopener noreferrer"`. A pencil button edits it; clearing the box clears the value.
- **Person** (`person`): one person per card. The picker is the card's people list (`GET /cards/:id/people`): people who
  can see the board (everyone in the workspace on a workspace board, the board's members and the workspace's
  owners/admins on a private one, guests seated on the board). Shown by **name and avatar, never an email**. Picking the
  same person again, or the clear button, clears it. If that person **loses access** later, the value stays stored but
  reads **"Former member"** (no name) for everyone, and the picker no longer offers them. A deleted account takes its
  values with it.
- **Where they show**: the field editor (Edit in Custom Fields), the card panel, and the **Table view** column.
  Sorting in the Table: URL by how it reads (host and path), person by name (a former member sorts with the empty
  ones, last), multi-select by its first option in the field's option order.
- **Copies**: copying a card (same board) carries all three. A person comes along only while they are in the board's
  audience (`boardPeople`, the rule every read uses, so a copy never gets a value that reads "Former member"). Picks
  are written with one `INSERT … SELECT` from the field's options, so an option deleted meanwhile is skipped. A recurring card's copies do the same. Copy or move to another
  board carries no field values, as before (fields belong to a board); a move also clears the card's multi-select rows.
- Every set, change or clear writes the same `card.field_set` activity row as the other types. All plans, the same
  limits as today (20 fields per board, 30 options per field).

## What not

- No card-face display: Lanefold has no "show on the card front" setting for any custom field yet, so none of the
  types shows on the card face.
- No board filter by custom field: the board filter and saved filters don't filter custom fields for any type.
- Duplicating a board, copying a list, card templates, the Trello import, the board export, the account export and the public share page
  don't carry custom fields or their values today, so they don't carry these either.
- A field's type can't be changed after it's made (as before).
- No link preview, title fetch or favicon for URL fields.

## Data

Migration `20261229140000_custom_field_types` (expand only, safe for the previous code):

- `custom_fields_type_check` now allows `multi`, `url` and `person` too (`type` stays `VARCHAR(10)`). It is re-added
  `NOT VALID`, as is the new `person_id` foreign key, so nothing is scanned while the migration holds its locks; new rows
  are checked at once. Migration `20261229140200_custom_field_types_validate` validates both afterwards (a SHARE UPDATE
  EXCLUSIVE lock: reads and writes go on).
- `card_field_values` gains two typed columns (still no Json, no array column):

| Column | Type | |
| --- | --- | --- |
| `url_value` | varchar(2048) | a URL field's link |
| `person_id` | int | a person field's user, FK `users`, `ON DELETE CASCADE` |

- New join table `card_field_options`, one row per chosen option of a multi-select:

| Column | Type | |
| --- | --- | --- |
| `card_id` | int | FK `cards`, `ON DELETE CASCADE` |
| `field_id` | int | FK `custom_fields`, `ON DELETE CASCADE` |
| `option_id` | int | FK `custom_field_options`, `ON DELETE CASCADE` |
| `workspace_id` | int | the card's workspace, written by the route |

  Primary key `(card_id, field_id, option_id)` (a card's read; one row per option). Index `(field_id, card_id)` serves
  the Table view's board-wide read; index `(option_id)` the option cascade.

Migration `20261229140100_card_field_values_person_idx` builds `card_field_values(person_id)` (the users cascade)
`CONCURRENTLY`, alone, because `card_field_values` is a live table (migration lint).

## Routes

No new route. The existing ones take the new types:

- `POST /boards/:id/fields` takes `type` `multi`, `url` or `person`; `options` only for `dropdown` and `multi`.
  `POST /fields/:id/options`, `PATCH|DELETE /field-options/:id` work for multi-select options too.
- `PUT /cards/:id/fields/:fieldId` `{value}`:
  - `multi`: an array of the field's option ids, unique, at most 10; `[]` or `null` clears. The whole set is replaced
    in one transaction; the insert takes only options still on that field.
  - `url`: a string, `http:`/`https:` only, no user name or password, at most 2048 characters; `''` or `null` clears.
  - `person`: a user id the caller could assign on this card (`eligible`); `null` clears. Anyone else: 422.
  - Anything else: 422 with the message under `value`.
- `GET /cards/:id/detail` `fieldValues` and `GET /boards/:id/field-values` `values` carry `multi` as option ids (option
  order), `url` as the link and `person` as `{id, name, former}` (`name` empty when `former`). Never an email.
- Guards unchanged: `validator → withViewer → requireAuth → withDb`, then `cardCtx(..., 'write')` (board access in the
  first query, 403 for a viewer, 404 for another workspace or a private board without a seat, 401 signed out). The
  demo-admin refusal (D11) applies to new write routes only; this item adds none.

## Performance

- Card detail: one more read in its existing parallel batch (the card's multi-select rows, bounded), and the names /
  access of person values in the existing second batch (`boardPeople`, one query, only when a person value exists).
- Table view: the multi-select picks are read beside the values in the same round trip, as one row per card and field
  with the options in an array (`array_agg`), bounded at 1000 cards × the board's multi fields; the person names in one more query only when a person field has values. When a bound is
  hit, the first card that may be cut and every card after it are left out (`partial: true`), as before.
- Writes: one validation read (options, or the person's access), then one transaction that bumps `boards.rev`.

## Decisions

1. Multi-select options are managed exactly like a dropdown's; a card holds at most 10; stored in the join table
   `card_field_options` (no Json, no `String[]`), cascading when the option, field or card is deleted.
2. URL: one link per card, `http:`/`https:` only, at most 2048 characters, validated on the server and mirrored in the
   panel; shown shortened, opened in a new tab with `rel="noopener noreferrer"`; never fetched by the server. Links
   with a user name or password are refused too.
3. Person: one per card, from people who can see the board, by name/avatar, never email; the server checks the person
   can be named on the card. A person who loses access stays stored and shows "Former member" without a name; the
   picker no longer offers them. "Former" is judged against the board's audience, the same for every reader.
4. They show wherever the existing types show (field editor, card panel, Table view); there is no card-face display
   or custom-field filter for any type yet, so none was added. Copy carries all three (a person only while they can
   see the board); copy/move to another board carries no field values, as before.
5. All plans, the same field limits as today; each change writes the existing `card.field_set` activity row.
6. No new write route, so no new demo-admin check (D11 applies to new routes).
7. A deleted account removes its person values (`ON DELETE CASCADE`), as a deleted account leaves no assignee either.
8. "Option belongs to its field" is enforced by the routes (`INSERT … SELECT … WHERE field_id = …`), not by a composite
   foreign key: that would need a unique `(id, field_id)` index built CONCURRENTLY in its own migration before the
   table's key, for no gain over the routes' check.

## Tests

- Unit `tests/custom-field-types.test.ts`: URL parsing and shortening, multi-select id lists, the value map and the
  Table sort for the new types.
- Integration `tests/integration/custom-field-types.test.ts` (real Postgres): each type set, change and clear;
  validation (`javascript:` and other schemes, too long, too many options, another field's option, a person without
  access); deleting an option or field; a person losing and regaining access; activity rows; the Table read; card copy,
  recurring copy, copy and move to another board; authorization (member writes, viewer 403, other workspace 404,
  signed out 401, ids from another workspace); no email in any answer.
