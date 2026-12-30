# Board templates with content (roadmap item 19, gaps T1, T3)

Branch `feat/board-templates`. Like Trello's board templates and Jira's project templates: save a board as a template
with its lists, labels, fields, cards and flows, start a new board from one, and browse the starters on a public
gallery. On every plan (ROADMAP D6).

## What

- **Save as template** (a board's ⋯ menu in the sidebar), for people who can **admin the board** and are workspace
  members (not guests): a name (1–80), an optional description (up to 300) and an **Include cards** switch (on by
  default). The server reads the board itself and saves a validated, versioned payload (`kind: board`, `version: 2`).
  Flow actions and conditions that cannot travel are dropped, and the answer says how many (`dropped.flows`,
  `dropped.actions`), shown in the success toast.
- A board that is **private**: the template is seen by the whole workspace, so saving needs `sharePrivate: true`
  (409 `template_private_board` without it), the same confirmation as card templates.
- **Create board from template**: the "Start a new board" strip on the Boards screen lists the built-in starters and
  then the workspace's templates. Picking one opens a dialog with the board name, a **preview** (each list with its
  card count, and how many labels, fields and flows come with it) and a **Keep cards** switch (on by default). Create
  makes the whole board and opens it. A workspace template can be deleted from that dialog by its author or a
  workspace admin.
- **Built-in starters**: Blank, Sprint, Content calendar, Personal. Sprint, Content calendar and Personal now carry
  sample content: labels, a few cards (one with a checklist, one with a sub-card), relative due dates and, for Sprint
  and Content calendar, one flow. Defined in repo code (`src/content/templates.ts`), never in the database.
- **Public gallery (T3)**: prerendered `/templates/` and `/templates/<slug>/` for the three starters with content
  (`team-sprint`, `content-calendar`, `personal-tasks`; Blank has nothing to show). Each page has a title, a
  description, a static preview of its lists and cards, and **Use this template** → `/app/boards?template=<slug>`.
  Signed-out visitors meet the app's sign-in gate, whose "Create an account" link carries `next` back to that address.
  The app remembers the slug (session storage) so a brand-new account that goes through onboarding gets that starter
  as its first board; a signed-in member with a workspace gets the dialog for that starter.
- The activity feed of a board made from a template says **"<person> created this board from the template <name>"**
  (kind `board.from_template`).

## What not (never in a template)

People, board members, assignees (card and checklist item), watchers, comments, attachments and files, covers made
from images, activity, votes, mirrors, card links, webhooks, anyone's email, archived cards or lists, person custom
field values, absolute dates, the board background photo, share links and invite links. Workspace templates are never
shown on the public gallery.

## Data

No migration. Workspace templates are rows of the existing `card_templates` table with `kind = 'board'` (its
`(workspace_id, kind, id)` index serves the list). At most **30 board templates** per workspace (`MAX_BOARD_TEMPLATES`,
under the same advisory lock as card templates).

### Payload, version 2

```jsonc
{
  "kind": "board", "version": 2,
  "description": "…",                                     // 0–300
  "lists":  [{"name": "Backlog", "color": "#5B5BD6" | null, "wipLimit": 5 | null}],  // 1–30 (0 allowed: blank)
  "labels": [{"name": "Bug", "color": "#E5484D"}],        // ≤ 50
  "fields": [{"name": "Size", "type": "dropdown", "options": [{"name": "S", "color": "#…"}]}], // ≤ 20, ≤ 30 options
  "cards":  [{
    "list": 0, "title": "…", "description": "…", "priority": "high", "done": false,
    "labels": [0, 2], "cover": "green" | null, "parent": 3 | null,
    "dueInDays": 7 | null, "startInDays": 2 | null,          // −365 … 3650, days after the board is created
    "checklists": [{"title": "…", "items": [{"text": "…", "done": false}]}],
    "fields": [{"field": 0, "value": "text" | 12.5 | true | 1 /*option*/ | [0, 2] /*multi*/ | 30 /*date: days*/}]
  }],                                                        // ≤ 300
  "flows":  [{"name": "…", "enabled": true, "config": {/* a Flow config, references by position */}}] // ≤ 30
}
```

- Every reference is a **position** in the payload's own arrays: cards name lists, labels, fields and options by
  index (0-based); a sub-card names its parent card by index (one level: the parent has no parent; not itself).
  Inside a flow config the ids are **position + 1** (so the config still passes the Flow parser, whose ids are
  positive): `laneId: 1` is the first list, `labelId: 3` the third label, `fieldId` a field, and a dropdown
  `set_field` value an option of that field.
- A date (due, start, a date field's value) is stored as **days after the day the template was saved** and becomes
  "N days after the board is created" on use (UTC days). A due time is not kept.
- **Flows**: a config that names a person (`assign`, `notify` a person, `unassign` a person, `email` a person, a
  `member_added` trigger or a `member` condition for a person), another board (`move_board`), a person field, or a
  list or label not in the template is not allowed in a payload. On save, such an action is dropped (a flow left
  with no action is dropped); a trigger or condition that names one drops the whole flow (dropping a condition would
  make the flow do more). Flows whose stored config no longer parses are dropped. Buttons: at most 10 card buttons
  and 10 board buttons.
- Caps: 300 cards, 30 lists, 50 labels, 20 fields (30 options each), 30 flows, 20 checklists a card, 100 items a
  checklist, 2,000 checklist items in all, 10 multi-select picks a value; text lengths are the board's own (card
  title 200, description 20,000, list 80, label 40, field 40, checklist 100, item 300); the whole payload at most
  **512 KB** (UTF-8 bytes of its JSON).
- **Version 1** (lane names only: `{"lanes": ["To do", "Done"]}`, with or without `kind`/`version: 1`) still reads,
  as a version 2 payload with only those lists.
- The payload is parsed in full on save **and** on every use (`parseBoardPayload`, `src/server/board-template.ts`);
  a stored row that no longer parses cannot be used (404). The list never loads whole payloads, so it checks a row's version,
  keys and array shapes in SQL and leaves out one that fails; damage deeper inside a card shows only when it is opened.
- Saving and deleting a template write an audit event (`board_template.created`, `board_template.deleted`).

## Routes

In `src/server/routes/board-templates.ts`, mounted once in `app.ts`.

| Route | Who | Notes |
| --- | --- | --- |
| `GET /workspaces/:id/board-templates` | any workspace member (viewer up) | newest first, ≤ 30; id, name, description, list and card counts (read with `jsonb` functions, never the whole payload), `mine`, `canManage` |
| `GET /board-templates/:id` | members of its workspace | the preview: lists with card counts, label/field/flow counts |
| `POST /boards/:id/save-template` `{name, description?, cards?, sharePrivate?}` | board admin and workspace member+ | 201 `{item, dropped}`; 409 `template_too_big`, `template_private_board`, `limit_reached`, `workspace_read_only` |
| `DELETE /board-templates/:id` | its author or a workspace admin | allowed in a read-only workspace (frees room) |
| `POST /workspaces/:id/boards/from-template` `{name, key, templateId \| builtin, listNames?, cards?, visibility?}` | workspace member+ | 201 `{board, skipped}`; `key` (16–64 letters, digits, `-`, `_`; one per attempt, the app's `call()` sends no custom headers) makes it idempotent: the same key answers the same board |

- Guards in order: `validator → withViewer → requireAuth → withDb`, then membership with the workspace **in the
  query** (another workspace's ids answer 404, never 403), the role check (403), the read-only demo admin refused
  (403, `src/server/demo-guard.ts`, ROADMAP D11) on every write, then the plan state (409 read-only workspace).
- `builtin` is a starter id (`sprint`, `content`, `personal`, `blank`); the server builds its payload from
  `src/content/templates.ts`. `listNames` (optional) are the list names in the person's language, exactly as many as
  the starter has, each 1–80; anything else is 422. No other client-built payload is accepted.
- Create from template: one transaction through `idempotent()` (`src/platform/idempotency.ts`, scope
  `board-template:<userId>`): the board cap per hour (the existing per-user `boardCapReached`, 20 an hour: 429
  `board_rate_limited`; checked after the key, so a retry of a board already made answers that board), the plan's board limit (409 `board_limit_reached`), then
  the board, its admin seat, lists, labels, fields, options, cards, sub-card links, card labels, field values, picks,
  checklists, items, flows and the activity row: a fixed number of statements, never one per card. Card numbers are
  1…n. Due reminders are not sent: the `due-reminders` sweep finds them, as with duplicate.
- **Flows** are created only when the workspace's plan has Flows and the person holds `board:flows`; otherwise they
  are skipped and the answer says so (`skipped.flows`). Schedule flows start their period like a new flow.
- Save-template is a bounded read: lists, labels, fields and flows with `take` caps, and at most 301 open cards (more
  → 409 `template_too_big`, "save it without cards"), checklists bounded by the 2,000 item cap.

## UI

- `src/app/templates/save-board-template-dialog.tsx`: the Save dialog (name, description, Include cards switch,
  the private-board confirmation). Opened from `BoardRowMenu` (`src/app/boards/board-menu.tsx`) for `canAdmin`.
- `src/app/templates/new-board-dialog.tsx`: the create dialog (name, preview, Keep cards switch, delete for a
  workspace template). `TemplatesStrip` opens it instead of creating at once; it lists workspace templates after the
  starters.
- `src/app/templates/pending-starter.ts`: remembers `?template=<slug>` from the gallery.
- Strings: `btpl.*` in all 20 catalogs (non-English machine translated, `needsReview`). Sample card content is
  English in every language (repo content like the public pages); starter list names keep their translations.

## Public pages

`src/pages/templates/index.astro` and `src/pages/templates/[slug].astro`, `prerender = true`, `<Base isStatic>` with
a unique title and description, canonical with the trailing slash, Open Graph from `<Base>` (the site's default
social image: no per-template image yet). Words in `src/content/templates.ts`. "Templates" is in `NAV` and
`FOOTER_NAV`. `/templates/` is found by the sitemap automatically; the `[slug]` pages are added to
`src/pages/sitemap.xml.ts` from the starter list.

## Edge cases

- A template whose lists were all archived saves with no lists; Keep cards then has nothing to keep.
- A card in a list beyond the template's lists cannot exist (lists are saved first, cards only from saved lists).
- Retry after a lost answer: the same `key` gives the same board, never two; the same key with another request is 409 `idempotency_conflict`.
- A template made on a board whose flows name people: the toast says "N flow actions were left out".
- The board limit is the plan's open-board count, the same as any new board.
