# Flows API contract (Phase 7, server side)

Board automations. Routes live in `src/server/routes/flows.ts`, mounted at `/` (so `/site-api/boards/:id/flows`). Engine: `src/server/flows/`. Daily job: `src/server/jobs/flows.ts`.

## Access
- Permission `board:flows` (ability `manageFlows`, roles member + admin) AND board admin. Reads are board-admin only too.
- Not your board / no such flow: **404**. Board member below admin: **403**. Archived board, Inbox board or read-only workspace on writes: **409** (`board_archived`, `inbox_board`, `workspace_read_only`).
- Plan: `features.flows` must be on (`403 plan_feature`, text says to upgrade) and the workspace holds up to `limits.maxFlows` flows (`409 limit_reached`). A board holds up to **30** flows. Creating, editing or turning a flow ON needs the plan feature; deleting and turning OFF always work.
- All writes are audited (`flow.create|update|delete`). Responses are `Cache-Control: private, no-store`.

## Shape
Item 11 (`docs/product/features/flows-expansion.md`) widened every part; the original three triggers and five actions keep
their shapes.
```ts
type FlowConfig = {
  trigger:
    | {kind: 'card_created'; laneId?: number | null}          // laneId = only cards created in that lane
    | {kind: 'card_moved';   laneId: number}                  // laneId REQUIRED: the lane the card moved INTO (a move inside the same lane does not fire)
    | {kind: 'daily_due';    dueInDays: number; laneId?: number | null} // dueInDays 0..30: once a day (~05:00 UTC) for open cards due today + N
    | {kind: 'card_completed' | 'comment_posted' | 'due_set' | 'checklist_done' | 'card_archived'}
    | {kind: 'label_added';  labelId: number | null}          // null = any label
    | {kind: 'member_added'; userId: number | null}           // null = anyone
    | {kind: 'card_button'}                                   // pressed on one card (POST /flows/:id/run)
    | {kind: 'board_button'; laneId: number | null}           // pressed on the board: open cards (of that lane), at most 200
    | {kind: 'schedule'; every: 'week' | 'month'; day: number; hour: number; laneId: number | null};
      // UTC; day 1..7 (ISO, 1 = Monday) or 1..28; once per period over open cards (at most 200); a missed period is skipped
  conditions: Condition[];                                    // 0..3, ALL must match (checked when it runs). The old {labelId} still reads, as "has label"
  actions: FlowAction[];                                      // 1..5, run in order
};
type Condition =
  | {type: 'label'; labelId: number; has: boolean}
  | {type: 'member'; userId: number | null; has: boolean}     // null: assigned to anyone (has) / to no one (!has)
  | {type: 'priority'; priority: 'none' | 'low' | 'medium' | 'high' | 'urgent'; is: boolean}
  | {type: 'due'; when: 'none' | 'overdue' | 'within'; days: number | null} // days 0..30 for 'within' (UTC days)
  | {type: 'done'; done: boolean};
type FlowAction =
  | {type: 'assign';    userId: number}                       // active workspace member who can see the board
  | {type: 'unassign';  userId: number | null}                // null = everyone assigned
  | {type: 'add_label' | 'remove_label'; labelId: number}     // a label of THIS board
  | {type: 'move';      laneId: number}                       // to the END of an open lane of this board
  | {type: 'move_board'; boardId: number; laneId: number}     // another open board of the workspace the saver can write on (the card-move-board rules)
  | {type: 'comment';   body: string}                         // 1..500 chars, plain text; author is the system ("Flow")
  | {type: 'notify';    target: 'assignees' | 'user'; userId: number | null} // userId required when target = 'user'
  | {type: 'email'; to: 'assignees' | 'watchers' | 'user'; userId: number | null; subject: string; body: string}
      // subject 1..100 (one line), body 1..1000; {card} {list} {board} placeholders; sent later by the flow-events job
  | {type: 'set_due';   days: number | null; hour: number | null} // days 0..365 from today (UTC), hour 0..23 UTC; days null clears
  | {type: 'set_priority'; priority: 'none' | 'low' | 'medium' | 'high' | 'urgent'}
  | {type: 'complete';  done: boolean}
  | {type: 'archive'}
  | {type: 'add_checklist'; title: string; items: string[]}   // title 1..100, up to 10 items of 1..300
  | {type: 'set_field'; fieldId: number; value: string | number | boolean | null}; // a text / number / checkbox / dropdown (option id) field of this board; null clears
// A 'card_archived' flow may only notify or email.

type Flow = {
  id: number; boardId: number; name: string;                  // name 1..80 (a button's label)
  enabled: boolean;
  trigger: FlowConfig['trigger']; conditions: Condition[]; actions: FlowAction[];
  createdAt: string; updatedAt: string;
  lastRunOn: string | null;                                   // daily_due: the last daily run; schedule: the period's slot day
  problems: string[];                                         // 'lane_gone' | 'label_gone' | 'user_gone' | 'field_gone' | 'board_gone' | 'invalid_config'
};
type RunRow = {id: string; status: 'ok' | 'skipped' | 'failed' | 'limit'; reason: string | null; actionsDone: number; createdAt: string;
  hasCard: boolean; card: {id: number; title: string; number: number | null; boardId: number} | null}; // card null + hasCard: a card the viewer can't open
```

## Routes
| Route | Who | Body | Answer |
|---|---|---|---|
| `GET /boards/:id/flows` | flows admin | | `{items: Flow[], limit: {runsPerMonth, runsUsed, boardMax: 30, buttonsMax: 10}, enabled, labels: [{id, name}], fields: [{id, name, type, options}]}` (`enabled` = plan has Flows; labels and settable fields are the editor's pick lists) |
| `POST /boards/:id/flows` | flows admin | `{name, enabled?: true, trigger, conditions?: [], actions}` | `201 {flow}`; `409 button_limit` past 10 card or 10 board buttons. A `move_board` target that is gone, not visible or not writable, or a list not on it, all answer `actions.N.boardId` / `not_found` with the same words |
| `PATCH /flows/:id` | flows admin | any of `name`, `enabled`, `trigger`, `conditions`, `actions` (a given part is replaced whole) | `{flow}`; changing trigger, conditions or actions makes the saver the person it acts for; a schedule's period is kept unless the trigger really changed or it is switched on |
| `DELETE /flows/:id` | flows admin | | `{ok: true}` |
| `GET /flows/:id/runs` | flows admin | | `{items: RunRow[]}`: the last 50 (kept 30 days) |
| `GET /boards/:id/buttons` | write access | | `{card: [{id, name}], board: [{id, name, laneId}]}` (enabled buttons) |
| `POST /flows/:id/run` | write access | `{cardId}` for a card button, `{}` for a board button | card: `{status, reason, actionsDone}`; board: `202 {queued}` (cards it will look at), `409 flow_running`, `503 busy`; `429 rate_limited` (30 presses a minute per person); `404` when the flow is not an enabled button |

The demo admin is refused (`403`) on every write here, presses included.

Errors: `422 invalid_input` with `fields` / `fieldCodes`. Field names: `name`, `trigger`, `trigger.laneId`, `trigger.labelId`, `trigger.userId`, `trigger.dueInDays`, `trigger.every`, `trigger.day`, `trigger.hour`, `conditions` (count), `conditions.0.labelId`, `conditions.1.days`, `actions` (count), `actions.0.userId`, `actions.1.laneId`, `actions.2.body`, `actions.3.value` ... (index = position in the array). Codes: `required`, `too_long`, `invalid`, `out_of_range`, `not_found` (reference not on this board, or a board the saver can't write on).
Validation also rejects a flow that could loop on itself: a `card_moved` flow into lane X with a `move` action back to lane X.

## Behaviour (for UI copy)
- Event triggers run right after the card write commits; a failing flow never fails the user's action. Every flow action can start event flows (a chain), and an event started by a person never notifies or emails that person.
- Board buttons and schedules run from the `flow-events` job a page (50 cards) at a time, at most 200 cards and one run of a flow at once. Emails go out from the same job, once per person per flow per card per hour and at most 200 a workspace a day, only to people who can read the board and have email notifications on.
- Every run writes a row to the run log (`flow_runs`): `ok`, `skipped` (`conditions`: card buttons only; `budget`; `cap`, `scan_cap`: a sweep stopped at 200 cards acted on / 1000 looked at), `failed` (`error`), `limit` (`runs_spent`).
- A flow acts with the authority of the person who last saved its settings (`created_by`); a `move_board` re-checks at run time that they can still write on this board and the target. A button's `set_due` counts days from the presser's own day (profile time zone).
- Actions are done by the **system**: activity rows have no actor (`actorId` null, UI shows "Flow") and `meta: {flowId, flowName}`. Activity rows reuse the normal kinds (`card.member_added`, `card.label_added`, `card.moved`, `comment.created`) with `meta.flowId` and `meta.flowName` added, so the card's activity list already renders them; show "Flow" (or the flow name) when `actorName` is null and `meta.flowId` is set. `notify` writes no activity. Comments created by a flow have `authorId: null` (shown as a deleted/system author).
- Loop safety: chain depth max 3 (a move action can fire another flow), the same flow never runs twice on the same card in a chain, at most 20 actions per user action (a card button gets its own 20); a full lane (500) or archived card/lane makes that step skip.
- Idempotent: assign / label are no-ops when already there; `daily_due` claims each flow once per UTC day (`lastRunOn`), so a retried job never repeats it; at most 200 cards per flow per day.
- Notifications reuse existing kinds: `assigned` for assign, `due_soon` for daily_due, `comment` otherwise.
