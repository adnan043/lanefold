# CSV and Jira import, workspace export (roadmap item 18, gaps I1, I2)

Branch `feat/import-export` (wave 5). Two imports join the Trello import in **Settings › Import and export**, and a
workspace owner or admin can download the whole workspace as one JSON file. Imports are on every plan; the workspace
export is a Team feature (ROADMAP D6).

## What

### CSV import (all plans)

- Any spreadsheet saved as CSV (comma, semicolon or tab; UTF-8, with or without a BOM; quoted fields with line breaks).
- **Map the columns** in the browser. The first row is the header; each Lanefold field is guessed from it
  (`Title`/`Name`/`Summary`, `Description`/`Notes`, `List`/`Status`/`Column`, `Labels`/`Tags`, `Due`/`Due date`,
  `Priority`, `Done`/`Completed`, `Assignee`/`Assignees`/`Owner`/`People`) and can be changed or set to "Not used".
  Only **Title** is required.

| Field | Rule |
| --- | --- |
| Title | required; an empty title skips the row (counted). Cut to 200 characters. |
| Description | plain text / Markdown, cut to 10,000 characters. |
| List | names make lists in the order they first appear; an empty cell goes to the first list (`To do` when the file names none). At most 50 lists. |
| Labels | split on `,` or `;`, trimmed; matched by name (case-insensitive) on an existing board, otherwise created (grey). At most 50. |
| Due date | ISO (`2026-03-04`, `2026-03-04T10:00`), `2026/03/04`, `04 Mar 2026`, `Mar 4, 2026`, Jira's `04/Mar/26 10:00 AM`, and numeric `4/3/2026` (day-first when any value in the column has a first part over 12, else month-first). A date that cannot be read is skipped and counted. |
| Priority | `urgent`, `high`, `medium`, `low` (any case) or empty; anything else is left empty and counted. |
| Done | `yes`, `true`, `1`, `done`, `x` → completed. |
| People | display **names** only, split on `,` or `;`. Matched case-insensitively to a person who can be on the board. A name two people share, a name nobody has, or anything that looks like an email address is left out and counted. |

- Into a **new board** (private, the importer is its admin, like the Trello import) or an **existing board** the person
  can write (lists and labels are matched by name first, then created at the end).
- Up to **2,000 cards** per file, **10 MB**, 2,000 columns, 10 people per card and 500 different names. What is over a limit
  is left out and counted (every row past the card limit too, however long the file).
- Also read: `Task`, `Subject`, `Item`, `Stage`, `State`, `Bucket`, `Category`, `Deadline`, `Importance` and similar header
  names; `y`, `complete` and `completed` as done.

### Jira import (all plans)

- Jira's CSV export only: **Filters › Export › Export CSV (all fields)**. Not the XML or JSON backup (a site backup
  holds everyone's emails; the CSV does not need to).
- Recognised by its header (`Summary` and `Issue key`).

| Jira column | Lanefold |
| --- | --- |
| Summary | title |
| Description | description; Jira wiki markup becomes Markdown where simple (headings `h1.`–`h6.`, `*bold*`, `_italic_`, `{{mono}}`, `{code}`/`{noformat}` blocks, `*`/`#` lists, `[text\|url]` links, `bq.` quotes; `{color}` marks are dropped); text after a block on its line stays text; everything else stays as text |
| Status | list, in first-seen order |
| Labels (repeated columns) | labels |
| Priority | Highest/Blocker → urgent, High/Critical/Major → high, Medium/Normal → medium, Low/Lowest/Trivial/Minor → low |
| Due date / Due Date | due date |
| Issue key | the card's external id; shown at the end of the description: `Imported from Jira: PROJ-12` |
| Resolution (not empty, not `Unresolved`), Status Category `Done`, or Status Done/Closed/Resolved | completed |
| Parent id / Parent (the parent's Issue id or key) | **sub-card** of that card (same board, one level; item 10). A grandchild becomes a plain card and is counted. A parent outside the file: plain card, counted. |
| Comment (repeated columns, `date;author;text`) | comments written as the importing user: `Originally by <name> on <date>:` then the text (the Trello rule: nobody is impersonated). An author that is a Jira account id or an email is written as `a Jira user`. At most 20 per card, 2,000 characters each; a card is at most 40 KB, so its last comments may be left out. Every comment left out and every card with shortened text is counted. |
| Assignee | people, by display name, as in the CSV import |
| Reporter | written in the description footer (`Reporter: <name>`), never matched to a person; dropped when it looks like an email |

- Same caps (2,000 cards), chunks and idempotency as the CSV import.

### Workspace export (Team plan)

- **Who**: workspace **owners and admins** (the same seat as Settings › Webhooks and the audit log; both already see
  every shared board).
- **Plan**: `features.workspaceExport`, from the plan rule (`TEAM_TIER_SQL`: a plan ranked at least as high as Team).
  `FREE_FOR_ALL` gives it to everyone, like the other features. Below Team: `403 plan_feature` and a locked state with
  an upgrade link.
- **Start** in Settings › Import and export › Export the workspace. The whole workspace leaves in one file, so the person
  needs a confirmed email address and types the workspace's name (security.md A07). It runs as a background job (`workspace-export`
  list), never in the request.
- **One at a time per workspace** (a partial unique index: one row `queued`/`running` per workspace), and at most
  **3 a day** per workspace (rolling 24 hours). Allowed while the workspace is read-only (getting your data out is never
  blocked, REQ-8).
- **What is in it**: every shared board of the workspace (not personal Inbox boards), archived boards included. For
  each board: lists, labels, custom fields with their options, flows (name, trigger, on/off, config), and cards with
  their list, number, title, description, priority, dates, completed and archived flags, labels (names), assignees
  (names), parent card (an id within the export), card links within the export (kind + card id), mirrors (board and list
  ids within the export), custom field values (a person field shows the name), checklists (items, done, assignee name,
  due day), comments (author name, date, text; 200 per card), attachments as **metadata only** (name, size, type; a link
  attachment keeps its address; never file contents) and votes as a count.
- **Never in it**: anyone's email address, password data, tokens, webhook endpoints or secrets, share or invite links,
  session data. A name that looks like an email is written as `Member`. Activity is **not** included (too heavy for one
  run; the board activity feed stays in the app).
- **The file**: one JSON file, `lanefold.workspace.v1`, uploaded to platform storage as a **private** file. No ZIP of
  per-board CSVs (the platform has no server-side zip helper; each board's CSV is still on its Export menu).
- **Bounded**: the job pages boards and cards with a keyset cursor (250 cards per round trip, children side by side; fewer when they hold much comment or checklist text, at most 4 million
  characters at once), encodes
  as it goes, and stops at **30 MB**, **50,000 cards** or **22 seconds** of work (the upload may take 31 s more, inside the
  platform's 60 s), whichever first: the file then ends cleanly with
  `"truncated": true` and the counts, and Settings says so.
- **The link**: a second job of the same list emails the requester (`deliver()`; busy: tried again with the same key; transactional, to **their own** sign-in address,
  key `workspace-export-<id>`) that points to Settings › Import and export; the **Download** button there redirects to a
  5-minute signed link. The download is for the requester only, for **7 days**. Then the hourly `old-data-cleanup` job
  deletes the row and a database trigger queues the file for the `file-cleanup` job. An owner signed in through "View as
  admin" has no address: no email, the Settings button is enough.
- **Not available**: no Site Key, or storage not added or off for this app → `503 export_unavailable` ("Exports need
  file storage. The site owner adds it on the dashboard's Storage page."). Email not set up is not an error: the link
  is in Settings, and the row keeps `email_problem`.

## What not

- No XML/JSON Jira backup, no Asana or Planka import, no attachment files (Trello links stay links; Jira attachments
  are skipped), no custom-field import, no checklist import from CSV.
- No matching people by email, ever; no email address is sent to or echoed by the server in the import.
- No scheduled backups, no export of a single person's boards beyond the existing account export, no activity in the export.
- No new realtime event: an import changes `boards.rev` and the open board catches up, like the Trello import.

## Data

- **Imports**: no new table. As the Trello import: the start record is an `audit_events` row (`board.import_started`,
  `target = import:<importId>`, `meta` = workspace, board, total cards, list and label maps, and `source`), and
  `cards (board_id, import_id, external_id)` is unique, so a retried chunk skips cards it already made.
- **Export**: `workspace_exports` (migration `20261230150000_workspace_exports`): `id`, `workspace_id` (cascade),
  `requested_by` (users, set null), `status` (`queued`, `running`, `ready`, `failed`), `file_id`, `size_bytes`, `boards`,
  `cards`, `truncated`, `error`, `email_problem` (`pending` until the email job ran), `created_at`, `updated_at`
  (migration `20261230150100_workspace_exports_updated_at`), `started_at`, `finished_at`, `expires_at`. Indexes:
  `(workspace_id, created_at)`, `(requested_by)`, `(expires_at)`, and the partial unique `(workspace_id) WHERE status IN
  ('queued','running')`. A trigger `AFTER DELETE` queues `file_id` in `file_deletions` (the existing outbox).

## Routes

| Route | Who | What |
| --- | --- | --- |
| `POST /workspaces/:id/import/cards/dry-run` | member+ (existing board: write on it) | `{source, boardId?, counts, laneCards, labelNames?, people: names[]}` → problems, people matched / not matched (counts only). Writes nothing. |
| `POST /workspaces/:id/import/cards/start` | member+, demo admin refused | `{importId, source, boardId? \| name, lanes, labels, people, totalCards}` → board id, list and label maps. Idempotent per `importId`. New board: limit 20 boards an hour; existing board: 20 starts an hour; its rev goes up, with one activity row per list and label made, only when something is made. |
| `POST /boards/:id/import/cards` | board write, demo admin refused | one chunk: 1–40 cards, ≤ 48 KB, every card re-validated (`checkGenCard`); people resolved on the server by name among the board's people; sub-cards linked to a parent of the same import. Idempotent. |
| `GET /workspaces/:id/export` | admin+ | `{available, max, today, running, latest}` (latest = the viewer's own newest export, without the file id) |
| `POST /workspaces/:id/export` | admin+ with a confirmed email, demo admin refused, Team | `{confirmName}` (422 when it is not the workspace's name) queues the job. 202 `{export}`; 409 `export_running`; 429 `export_daily_limit`; 503 `export_unavailable`; 403 `plan_feature` |
| `GET /workspaces/:id/export/:exportId/download` | the requester, admin+ | 302 to a 5-minute signed link; 404 when not theirs, gone or expired |

Order in every route: validator → `withViewer` → `requireAuth` → `withDb` → membership / board access (not a member:
404; a viewer: 403) → demo admin (writes) → plan → read-only (imports) → rate limit. The workspace id is in every
`where`.

## UI

- `src/app/settings/import-cards.tsx`: "Import from a CSV or Jira file": drop or pick a `.csv` → source detected →
  column mapping (CSV only, a select per field with the guess preselected) → target (new board name, or an existing
  board) → "What will be imported" table (cards, lists, labels, sub-cards, comments, people matched / not matched),
  warnings, problems → Import with progress and Retry (same chunk logic as Trello).
- `src/app/settings/workspace-export.tsx`: "Export the workspace" section (owners and admins): locked state below Team,
  Start button (pending state), status line (queued / running / ready with size and Download / failed with reason),
  "3 a day" hint.
- `import-export.tsx` only mounts the two sections.

## Decisions

1. CSV and Jira share one chunk route with a `source` field (`/import/cards`), and the start route keeps the Trello
   shape plus `source`, `boardId?` and `people`.
2. People: the browser sends names; the server matches them (lower-cased, trimmed, exact) among the people the card
   may name (`nameable`: active workspace members who can see the board, and guests seated on it). A NEW board is private,
   so at start the matched workspace members are seated on it (`member`, or `viewer` for a workspace viewer); an
   existing board seats nobody new. Names two people share are never guessed: a new board's cards are matched against the
   whole workspace again, so a name stays ambiguous even when only one of its two people can see the private board.
3. Reporter goes to the description footer, not to the card's people (a card has assignees only).
4. Jira comment authors are account ids in Jira Cloud exports; they are not resolved (no Jira API call): written as
   `a Jira user` unless the field is a readable name.
5. The export is for owners and admins; the download for the requester only.
6. Export file: JSON only, no ZIP; activity left out; a link attachment keeps its URL (as the board export does).
7. The export's 7-day file life and the 3-a-day limit are counted from `workspace_exports` rows (no cache).

## Edge cases

- A retried start answers the same board (`resumed`); a retried chunk answers `skipped` for cards already made.
- A chunk whose card names a parent that is not made yet (a later chunk, or not in the file) imports the card without a
  parent; the browser sends parents first, so this only happens for parents missing from the file.
- A parent with 50 sub-cards (the item 10 cap): more children become plain cards (counted in the answer).
- An existing board's list that is archived is not matched (a new list is made).
- The export job may run twice: a row already `ready` is left alone; a `running` row is taken over by the retry.
- A workspace deleted while its export waits: the row is gone with it, the job does nothing, the file (if any) is queued for deletion.
