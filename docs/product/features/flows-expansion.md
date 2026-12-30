# Flows expansion (roadmap item 11, gaps A1 to A7)

Branch `feat/flows-expansion`. Lanefold's Flows (board automations, Phase 7) get the rest of what Trello's Butler does
for a calm Trello-like board: card and board buttons, more triggers, conditions and actions, an email action, weekly and
monthly schedules, and a run log per flow. Flows stay on every plan (D6): every new trigger and action spends the same
monthly Flow runs (`plan_limits.flow_runs_per_month`), one run per flow per card it acts on.

## Decisions (settled 2026-12-30)

| # | Question | Answer |
| --- | --- | --- |
| 1 | New triggers | Card completed; label added (any, or one label); member assigned (anyone, or one person); comment posted; due date set; checklist completed; card archived. They run like the existing event flows: after the change commits, in the same chain rules (`MAX_DEPTH` 3, a flow once per card per chain, the shared action budget). |
| 2 | Conditions | Up to 3, all must match: has / doesn't have label X; assigned / not assigned to person X, or to anyone / no one; priority is / isn't P; due date none / overdue / within N days (0 to 30); done / not done. The old `{labelId}` is read as "has label X" (no data migration). |
| 3 | New actions | Max actions per flow 3 → **5**. Remove label; unassign (a person, or everyone); set due date (in N days, 0 to 365, at an optional hour, UTC) or clear it; set priority (or clear it: `none`); mark done / not done; archive; add a checklist (title and up to 10 items); set a custom field (text, number, checkbox, dropdown; or clear any field); move to a list on **another board of the same workspace**. |
| 4 | Email action | To the card's assignees, its watchers, or one chosen board member; never a typed address. Only people who can still read the board, whose account is active and verified, and who turned email notifications on (Settings › Notifications, `user_profiles.email_notify_mode` not `off`, the same consent as notification emails). Sent from the `flow-events` job with the platform's `sendEmail()`, never in a request. Subject (100) and body (1,000) are plain text with `{card}`, `{list}`, `{board}` placeholders, then the card link. Caps below. |
| 5 | HTTP / web request action (A7) | **Not in this wave** (What not). |
| 6 | Card buttons | Trigger `card_button`: name + conditions + actions. Shown in the card panel ("Buttons") to people who can write on the board. Pressing one runs its actions on that card now (one run) and answers the result for a toast. |
| 7 | Board buttons | Trigger `board_button` (a list, or the whole board): runs on every open card of that scope that matches the conditions, at most 200, from the `flow-events` job in pages of 50 with a cursor. Shown in the board header ("Buttons") to writers. The request answers at once ("Running on N cards…"); the board updates live. |
| 8 | Scheduled flows (A4) | Trigger `schedule`: every week on a day at an hour, or every month on day 1 to 28 at an hour, in **UTC** (the zone the daily due-date flows use). Runs over a list's or the board's matching cards like a board button, sent by the hourly `flows-daily` job; once per period (`flows.last_run_on` holds the period's day, claimed in one conditional update). |
| 9 | Limits | 30 flows per board, buttons included; at most 10 card buttons and 10 board buttons per board. |
| 10 | Run log | `flow_runs`: ids and codes only. The last 50 per flow (trimmed when a batch is written) and 30 days (`old-data-cleanup`, bounded batches). A "Run log" drawer per flow. |
| 11 | Side effects | Flow actions write activity rows (actor null, `meta.flowId`), one row per card for moves and archives (flow metrics); queue the matching webhook events; never notify or email the person whose own action (or button press) started the flow. |
| 12 | Editor | The existing Drawer editor, extended with the same UI kit (Field, Select, RadioCards, errors under fields, pending buttons). |
| 13 | Migrations | `20261230130…` only (item 10 uses `20261230120…`). New tables only: no index on a big table. |
| 14 | Strings | All 20 catalogs (English, the rest machine drafts). Card panel and board header get one line each; the Buttons UI lives in new files. |

### Further decisions made while building

- **Card archived** flows may only `notify` or `email` (an archived card takes no other change); validated on save.
- **Event flows chain on every action that is itself a trigger** (assign → member assigned, add label → label added,
  mark done → card completed, comment, set due, archive, move): before, only `move` chained. The same depth, memory and
  budget stop loops.
- **Due hours and schedules are UTC** (the zone of the daily due-date flows). The editor says "(UTC)" and shows the
  viewer's own equivalent next to each hour ("Your time: Tuesday 07:00"), read on the slot's coming date (summer time).
- **"In N days" counts from the presser's day for buttons.** A card or board button's `set_due` counts from the day in
  the presser's profile time zone (`user_profiles.timezone`), so "due in 0 days" pressed at 07:00 in Sydney is that
  Sydney day, not yesterday's UTC day. Event flows and schedules count from the UTC day; conditions always use the UTC day.
- **Whose authority a flow acts with.** `flows.created_by` is the person who last saved the flow's settings (create, or a
  PATCH that changes its trigger, conditions or actions). Saving checks the move-to-board target against that person,
  and at run time a `move_board` re-checks that they can still write on BOTH boards (this one and the target); a seat
  lost, or made a viewer, and the move skips (the run is `ok` with fewer actions done). Another admin re-saving the flow
  makes it act for them.
- **Budgets.** One card's whole run (its flow's own actions and every chained flow) spends at most 20 actions; a job or
  sweep keeps one such budget per card for the whole run, never a new one per chained event.
- **Sweep pages have a time budget** (20 s): a page that runs out sets the cursor back to the last card it finished and
  sends the next page, so a cut never loses cards or leaves the button "running". A page always reads 50 cards and stops
  acting once the sweep's cards left are used. A flow switched off (or changed to another kind) drops its running sweep.
- **Schedules are read by their next slot** (`flows.next_run_at`): the hourly job reads only due schedules, page by page
  with an id cursor, in its own time slice before the due-date flows, so any number of schedules run. An editor save that
  keeps the same trigger keeps the schedule's period; a changed trigger, or switching on, starts at the next slot.
- **The run log keeps real runs.** A card that fails the conditions is logged only for a card button (the presser asked
  about that card); event flows and sweeps skip such cards silently.
- **Flow emails come right away** whichever of "Daily digest" or "As they happen" the person picked (both are consent);
  Settings › Notifications says so. "Off" stops them.
- **No existence oracle on save.** A move target that is gone, one the saver cannot see or edit, and a list that is not on
  it all answer the same field, code and words; a flow's problems say `board_gone` for a target the viewer cannot open.
- **A schedule never runs a missed period late**: a slot is run only within 24 hours after its time; a flow saved or
  switched on after this period's slot first runs at the next one.
- **One sweep at a time per flow** (a board button or schedule run): `flows.resume_after` is the sweep's cursor and
  `flows.sweep_at` its heartbeat. A second press while one runs answers `409 flow_running`; a sweep with no heartbeat
  for 10 minutes is treated as dead and may be started again. Each page is claimed (compare and set on the cursor)
  before it runs, so a retried job never runs a page twice.
- **Email caps.** One email per person per flow per card per hour (`flow_email_sends` primary key, claimed before the
  send; the send's idempotency key is the same ids). **200 flow emails per workspace per UTC day**
  (`flow_email_days`): enough for a busy team's alerts, low enough that one bad flow cannot use up the site's platform
  email allowance, which also carries sign-in and invite emails for every workspace.
- **The "card moved" trigger does not fire on a cross-board move** (as today for the move-to-board route); the
  card leaves the source board's flows' scope. The target board's flows do not run either (no cross-board chains).
- **Demo admin**: refused on every flow write, the run route included (D11).

## What

### Triggers (`trigger.kind`)

| Kind | Fields | Fires when |
| --- | --- | --- |
| `card_created` | `laneId?` | unchanged |
| `card_moved` | `laneId` | unchanged |
| `daily_due` | `dueInDays`, `laneId?` | unchanged |
| `card_completed` | – | a card is marked done (card panel, keyboard, bulk) |
| `label_added` | `labelId?` (null = any) | a label is put on a card (panel, bulk) and was not there |
| `member_added` | `userId?` (null = anyone) | a person is assigned (panel, bulk) and was not |
| `comment_posted` | – | a comment is posted on a card (not by a flow: flow comments chain only through the chain rules) |
| `due_set` | – | a card's due date is set or changed to a day (not cleared) |
| `checklist_done` | – | a checklist item is ticked and it was the last open item of its checklist |
| `card_archived` | – | a card is archived (single, bulk, "Archive all cards" of a list) |
| `card_button` | – | someone presses the button on a card |
| `board_button` | `laneId?` | someone presses the button in the board header |
| `schedule` | `every: 'week' \| 'month'`, `day` (week: 1 Monday … 7 Sunday; month: 1 to 28), `hour` 0 to 23, `laneId?` | the hourly job, once per period |

### Conditions (`conditions`: 0 to 3, all must match)

`{type: 'label', labelId, has}`, `{type: 'member', userId | null, has}` (null + has = assigned to anyone; null + !has =
no one), `{type: 'priority', priority, is}`, `{type: 'due', when: 'none' | 'overdue' | 'within', days?}`,
`{type: 'done', done}`. "Overdue" = due day before today (UTC) and not done; "within N days" = due today to today + N.
Evaluated for a whole batch of cards in ONE read (`passing` in the engine; pure `matches` in `flows/conditions.ts`).

### Actions (1 to 5, in order)

| Type | Fields | Notes |
| --- | --- | --- |
| `assign`, `add_label`, `move`, `comment`, `notify` | unchanged | |
| `remove_label` | `labelId` | no-op when not there |
| `unassign` | `userId` or null (everyone) | no-op when nobody to remove |
| `set_due` | `days` (0 to 365) or null (clear), `hour` (0 to 23, UTC) or null | sets `due_date` (and `due_at` with an hour) |
| `set_priority` | `priority` (`none` clears) | |
| `complete` | `done` | sets or clears `completed_at`; webhooks `card.completed` / `card.reopened` |
| `archive` | – | later actions on that card skip |
| `add_checklist` | `title` (1 to 100), `items` (0 to 10, each 1 to 300) | |
| `set_field` | `fieldId`, `value` (text ≤200, number, boolean, option id; null clears) | the field's type decides the value, checked on save and at run time |
| `move_board` | `boardId`, `laneId` | another board of the workspace that the saver can write on (checked on save), still writable by the flow's creator at run time; the shared core of the move-to-board route (`moveCardToBoard`), so labels, people, fields and the repeat rule follow its rules |
| `email` | `to: 'assignees' \| 'watchers' \| 'user'`, `userId?`, `subject`, `body` | queued to `flow-events`; see caps |

## What not

- **HTTP / web request action (A7)**: later work. Outgoing webhooks (Pro and Team, item 12) already send every card
  event, signed. An HTTP action on every plan would get around D6 and widen the site's outbound-request surface (SSRF
  rules, timeouts, secrets per flow). Revisit with the add-ons work (D7).
- No "copy card" action, no "when a field changes" trigger, no "if a field has value" condition, no "not" groups or
  OR between conditions.
- No per-viewer time zone for schedules or due hours (UTC, with the viewer's equivalent shown in the editor).
- No email to a typed address, no attachments, no HTML written by the flow's author.
- No run log for the actions themselves (which action did what): the card's activity already shows that.

## Data (migrations `20261230130000_flows_expansion`, `20261230140000_flows_next_run`, `20261230140100_flows_next_run_idx`)

- `flows.next_run_at timestamptz NULL`: a schedule's next slot (UTC); index `(trigger_kind, next_run_at, id)`, made
  CONCURRENTLY in its own migration.

- `flows.sweep_at timestamptz NULL`: heartbeat of the running sweep (board button, schedule). `resume_after` is reused
  as the sweep cursor (it already is the daily job's position; one flow has one trigger kind).
- `flow_runs (id bigserial, workspace_id, board_id, flow_id → flows ON DELETE CASCADE, card_id int NULL (no FK: a
  deleted card shows as one you can't open), status varchar(8) CHECK ok|skipped|failed|limit, reason varchar(16) NULL,
  actions_done smallint, created_at)`. Indexes `(workspace_id, flow_id, id)` (the drawer, the trim) and `(created_at)`
  (the 30-day purge).
- `flow_email_sends (flow_id, card_id, user_id, hour int, workspace_id, created_at)`, primary key
  `(flow_id, card_id, user_id, hour)`: the hourly cap's claim. Purged after 2 days by `old-data-cleanup`.
- `flow_email_days (workspace_id, day date, sent int)`, primary key `(workspace_id, day)`: the daily cap, reserved in
  one conditional statement like `flow_run_counts`. Purged after 7 days.

Reason codes in `flow_runs.reason`: `conditions` (skipped; card buttons only), `runs_spent` (limit), `budget` (the
chain's action budget), `error` (an action threw), `cap` (a board button or schedule reached 200 cards with more in
scope), `scan_cap` (it looked at 1000 cards). A card archived, moved or deleted before its turn is simply not run.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /boards/:id/flows` | board admin + `board:flows` | new trigger, condition and action shapes; the answer also carries `labels` and settable `fields` (the editor's pick lists, same round trip) |
| `POST /boards/:id/flows`, `PATCH /flows/:id` | same, demo admin refused | validates every new reference: labels, people and lanes of the board, fields of the board (and the option of a dropdown), the target board and lane of `move_board` (write access for the saver, same workspace, not this board, not an Inbox) |
| `DELETE /flows/:id` | same | unchanged |
| `GET /boards/:id/buttons` | write access on the board | `{card: [{id, name}], board: [{id, name, laneId}]}`, enabled buttons only |
| `POST /flows/:id/run` | write access on the board, demo admin refused, 30 a minute per person | card button: `{cardId}`, runs now, answers `{status, reason, actionsDone}`; board button: `{}`, answers `202 {queued: N}` and sends the sweep |
| `GET /flows/:id/runs` | board admin + `board:flows` | the last 50 runs: `{id, status, reason, actionsDone, createdAt, card: {id, title, number, boardId} \| null}`; a card the viewer can't open (another board they have no seat on, deleted) is `null` and shows "A card you can't open" |

All: `withViewer → requireAuth → withDb → noStore`; the flow is found with the viewer's workspace membership IN the
query (another workspace: 404), the board check after (private board without a seat: 404; viewer: 403). The card of a
card button must be an open card on the flow's board (else 404).

## Jobs

No new job list. `flow-events` now carries three kinds of data: card events (as before), a **sweep** page
(`{sweep: {flowId, workspaceId, after, left, scanned, page, by, token}}`, keyed by token and page) and an **email** (`{email: {flowId, cardId, index, hour,
by}}`). `flows-daily` (hourly) first claims due schedules (`next_run_at <= now`, in its own 10 s slice) and sends their first
sweep page, then runs the due-date flows. `old-data-cleanup` purges the
run log and the email caps.

## UI

- **Board settings › Automations**: the editor offers the new triggers (grouped: events, buttons, schedule),
  conditions (an "Add condition" list, up to 3) and actions (up to 5). The move-to-board action picks a board, then one
  of its lists. Each flow row's menu gains **Run log** (a Drawer: status badge, card, time, actions done).
- **Card panel › Buttons** (`src/app/flows/card-buttons.tsx`): one button per card button; pending while it runs; a toast
  with the result ("Done: 3 actions", "Nothing to do: the card doesn't match", "This month's runs are used up").
- **Board header › Buttons** (`src/app/flows/board-buttons.tsx`): a menu of board buttons; choosing one asks nothing,
  answers "Running on N cards…" in a toast.

## Limits and edge cases

- Runs: each card a flow acts on reserves one run (`reserveFlowRuns`); a card that fails the conditions spends none.
  When the month's runs run out, the sweep stops and the run log has a `limit` row.
- A button whose flow was turned off or deleted meanwhile: 404 on press (the list refreshes).
- A card button pressed on a card that does not match the conditions: `skipped` / `conditions`, no run spent.
- `move_board` target board archived or deleted, or the person the flow acts for lost write access to the target OR to
  this board: that action skips (the run is `ok` with fewer actions done).
- A board button on a list with 500 cards: the first 200 matching cards (oldest first), log row `cap`; the answer's
  `queued` is one count of the matching cards (at most 200), taken after the sweep slot is won.
- Email: nobody eligible (no consent, no access) sends nothing; the run still counts (the card was acted on).
- A flow's emails above the workspace's daily cap are dropped and logged (ids only).
