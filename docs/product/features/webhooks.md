# Outgoing webhooks (roadmap item 12, gap I4)

Branch `feat/webhooks`. A workspace on Pro or Team can send its card events to another service (Zapier, Make, n8n,
a team's own server). It works like Trello's and Linear's webhooks: an HTTPS address, a signed JSON `POST` per event,
retries, and a delivery log.

## What

- **Workspace webhooks.** Owners and admins manage them in **Settings › Webhooks**.
  - At most **5 endpoints** per workspace.
  - Each endpoint has: an address (URL), a description (up to 200 characters), its events, all boards or one board,
    and an on/off switch.
- **Pro and Team only** (by the plan's rank: any plan ranked at least as high as Pro has them, `features.webhooks` in
  `src/server/entitlements.ts`). On Free, the screen shows a locked state with an upgrade link.
  - If the plan drops, deliveries stop: queued ones end as `skipped` (`plan`). Nothing is deleted.
  - When the plan comes back, new events are sent again. Endpoints can be deleted on any plan.
- **Private boards are included**: an endpoint for all boards gets events from every board in the workspace, private
  ones too. The screen says so next to the board picker.
- **Send test event**: one `webhook.test` delivery, whatever the endpoint's events and board.
- **Redeliver**: from the delivery log, sends a finished delivery again.
- **Delivery log**: the last 50 deliveries per endpoint, each kept for 14 days. It shows the event, status, HTTP code,
  error, duration, tries and time. Bodies are never stored.

## What not

- No board-level or per-person webhooks. One list per workspace.
- No incoming webhooks: nothing outside can change a card this way.
- No events for lists, boards, checklists, attachments or members joining. Only the card and comment events below.
- No custom headers and no payload templates.
- No body or response in the log: only the facts of each try.
- Silent on purpose: **Copy list**, **import** (Trello and CSV) and **a board made from a template**. They make many cards
  at once that nobody asked to hear about one by one.
- No sample endpoint in `prisma/seed.sql` (D11): it would send real requests from the store's demo.

## Events

| Event | Sent when |
| --- | --- |
| `card.created` | a card is added, copied (also to another board) or made by a recurring card |
| `card.updated` | the title, description, due date or time, priority, labels or members change. `changes` names which |
| `card.moved` | a card goes to another list, on the same board or another one. Bulk moves and the list menu's "Move all cards" send **one event per card** |
| `card.completed` | a card is marked done |
| `card.reopened` | a done card is marked not done |
| `card.archived` | a card is archived, also in bulk and with the list menu's "Archive all cards" (one event per card; cards already archived send nothing) |
| `comment.created` | a comment is added to a card |

- Events are queued **after the write is committed and after the answer is sent** (`afterResponse`). A card write
  never waits on a webhook and never fails because of one.
- Exactly **one event per card per action**. Restoring an archived card sends nothing.
- `card.updated` names only the fields whose value really changed. Saving a card with no change sends nothing; a bulk
  due date or priority sends only for the cards it changed.
- **Flows** send their actions' events too: a move (`card.moved`), an assign or a label (`card.updated`), a comment
  (`comment.created`). So does the recurring-cards job (`card.created`). Their `actor` is `null`.
- **A person's own Inbox is never sent**: it is theirs, not the workspace's. Only the workspace's shared boards (private
  ones included) send events, and only they can be picked as an endpoint's board.
- An endpoint for one board only gets that board's events. A card moved to another board is reported on the board it
  arrived on.
- A retry or a redelivery checks the card's board again: once the card has left the endpoint's board (or gone into a
  person's Inbox), the delivery ends `skipped` (`out_of_scope`) and nothing is sent.

## Payload (version 1)

`Content-Type: application/json`, `User-Agent: Lanefold-Webhooks/1`.

```json
{
  "version": 1,
  "id": "evt_3fJ9kQm2xVb7Lr8sTn4pWc1Z",
  "type": "card.moved",
  "occurredAt": "2026-12-29T10:15:00.000Z",
  "workspace": {"id": 4, "name": "Acme"},
  "board": {"id": 21, "name": "Launch"},
  "card": {
    "id": 812,
    "number": 57,
    "title": "Write the press note",
    "list": {"id": 90, "name": "Doing"},
    "url": "https://<site>/app/b/21/c/812",
    "dueDate": "2027-01-04",
    "dueAt": null,
    "completed": false,
    "archived": false
  },
  "actor": {"id": 9, "name": "Ann"},
  "from": {"listId": 88},
  "to": {"listId": 90}
}
```

- `card.updated` adds `"changes": ["title", "description", "dueDate", "priority", "labels", "members"]` (only the
  ones that changed) and `"descriptionChanged": true|false`.
- `comment.created` adds `"comment": {"id": 123}`.
- `webhook.test` has `"test": true`. Its `board`, `card` and `actor` are `null`.
- **Never in a payload**: an email address, the description's or a comment's text, an attachment, a token or a
  secret.
- The card's fields are read when the delivery is sent, so a retry or a redelivery shows the card as it is then. The
  event's `id`, `type` and `occurredAt` never change. Use `id` to drop duplicates.
- If the card is deleted before sending, the delivery ends as `skipped` (`card_gone`).

## Signing

Every request carries three headers:

| Header | Value |
| --- | --- |
| `Lanefold-Webhook-Id` | the event id (the same as `id` in the body) |
| `Lanefold-Webhook-Timestamp` | Unix seconds when this try was sent |
| `Lanefold-Webhook-Signature` | `v1=` + hex HMAC-SHA256(key = the endpoint's secret, message = timestamp + `.` + raw body) |

- The secret looks like `whsec_…`. It is shown **once**, when the endpoint is created and when it is rotated. After
  that only "Rotate secret" can show a new one, and the old one stops working at once.
- The secret is not stored. It is derived as `"whsec_" + hex(HMAC-SHA256(key = the site's secret, "webhook:v1:" +
  endpointId + ":" + salt))`. Only the random salt is stored (`newShareToken()`); rotating replaces the salt.
- This signs outgoing requests. It is not sign-in and touches no session, cookie or password code.
- **Changing the site's secret (`JWT_SECRET`) changes every endpoint's secret.** Receivers then refuse every request,
  and each endpoint turns itself off after 20 failures in a row. After a change, rotate each webhook's secret and give
  the new one to its receiver. The secret dialog says so too.

Verify it on your server (Node 18+):

```js
import crypto from 'node:crypto';

// `rawBody` is the exact text received, before JSON.parse.
function verify(rawBody, headers, secret) {
  const ts = headers['lanefold-webhook-timestamp'];
  const sig = headers['lanefold-webhook-signature'] || '';
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // older than 5 minutes: refuse
  const want = 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
```

## Delivery and retries

- `POST` with `redirect: 'manual'` and a **10 second** timeout. The response body is never read.
- **2xx** means delivered.
- **Tried again later**: a network error, a timeout, **429** or **5xx**. Six tries in all, 2 min, 10 min, 1 h, 4 h and
  18 h apart (about 23 hours from the first to the last).
- **Failed at once, no retry**: any other 4xx, any 3xx (redirects are never followed), or an address that no longer
  passes the URL rules (`blocked_url`).
- A delivery that ends failed adds 1 to the endpoint's failures in a row. A delivered one resets it to 0. Retries in
  between don't count. Test events never count.
- **After 20 failures in a row** the endpoint is turned off (`disabledReason: failing`). Every owner and admin of the
  workspace gets an in-app notification ("webhook_disabled") that opens Settings › Webhooks. Turning it on again resets
  the count.
- Error codes in the log: `timeout`, `network`, `redirect`, `rejected` (4xx), `rate_limited` (429), `server_error`
  (5xx), `blocked_url`, `abandoned` (see below). Skipped deliveries: `disabled`, `plan`, `gone`, `card_gone`,
  `out_of_scope`, `bad_event`.

### How it runs

- An event writes one `webhook_deliveries` row per matching endpoint (unique per endpoint and event, so a repeated
  write never sends twice). This is an outbox.
- Rows are sent by the background job list `webhook-deliveries`. The queuing code claims a slot in
  `webhook_drain_slots` (one per minute, plus one for the next retry time), so a burst of edits sends **one job**, not
  one per event. The platform adds at most 10 jobs a minute to a list; one job per event would hit that at once.
- The job leases due rows (`FOR UPDATE SKIP LOCKED`, a 2 minute lease), 12 per round, 6 requests at once, up to 10
  rounds or 30 seconds. A full batch sends a follow-up job; otherwise it arms one for the next retry.
- A try is counted **when the row is leased**, so a row whose send kills the run still runs out of tries: leased more
  than 6 times, it ends `failed` (`abandoned`) and is never sent again. The results are written only for rows still
  under this run's lease.
- The hourly `old-data-cleanup` job deletes finished log rows older than 14 days (never one still waiting for a
  retry) and old slots, and wakes the job if rows are more than 5 minutes overdue.

## URL rules

Checked when saving (in the browser and on the server) and again before every try (`src/lib/webhook-url.ts`):

- `https://` only, the default port (443), no user name or password in the address.
- No IP address as the host (IPv4 in any form, IPv6).
- Not `localhost`, not a single-label host (`intranet`), not a name ending in `.localhost`, `.local`, `.internal`,
  `.localdomain`, `.home.arpa`, `.lan`, `.home`, `.corp`, `.test`, `.onion`, `.invalid` or `.example`, and not a host
  whose last label is a number.
- No address spelled inside the name: not four number labels in a row (`10.0.0.1.example.com`), not a dashed address
  in a label (`127-0-0-1.example.com`), and nothing under the wildcard-DNS services `nip.io`, `sslip.io`, `xip.io`,
  `localtest.me` and `lvh.me`.
- Not this site's own address.
- At most 2048 characters.
- Redirects are never followed, so an allowed host can't send the request somewhere else.
- These rules check the name only (a Worker can't resolve DNS). A public name that points at a private address, DNS
  rebinding included, is stopped by the platform's egress block, which every outgoing request goes through.

## Limits

| What | Limit |
| --- | --- |
| Endpoints per workspace | 5 |
| Create, rotate, test, redeliver and a change of address | 30 per hour per workspace (then 429 with `Retry-After`) |
| Timeout per try | 10 s |
| Tries per delivery | 6 |
| Failures in a row before the endpoint is turned off | 20 |
| Log | the last 50 per endpoint, 14 days |

## Data

Migration `20261229190000_webhooks`.

`webhook_endpoints`: `id`, `workspace_id` (FK, cascade), `board_id` (FK, null = all boards, cascade), `url`
varchar(2048), `description` varchar(200), `events` int (a bitmask: card.created 1, card.updated 2, card.moved 4,
card.completed 8, card.reopened 16, card.archived 32, comment.created 64; never renumber), `enabled`, `secret_salt`
varchar(64), `failure_count`, `disabled_reason` varchar(16), `created_by` (FK users, set null), timestamps.

`webhook_deliveries`: `id` bigint, `endpoint_id` (FK, cascade), `workspace_id`, `event_id` varchar(40), `event_type`
varchar(24), `event` json (ids only, never text), `status` (`pending`, `retrying`, `delivered`, `failed`, `skipped`), `attempts`,
`status_code`, `error`, `duration_ms`, `attempted_at`, `next_attempt_at` (null = finished), `created_at`. Unique
(`endpoint_id`, `event_id`).

`webhook_drain_slots`: `slot` varchar(32) primary key, `created_at`.

## Routes

`src/server/routes/webhooks.ts`. All of them: signed in, owner or admin of the workspace (`requireWorkspaceRole
('admin')`: 404 for anyone outside the workspace, 403 for members and viewers). Every query names the workspace in its
`where`.

| Route | Answer |
| --- | --- |
| `GET /site-api/workspaces/:id/webhooks` | `{available, max, eventTypes, endpoints, boards}` |
| `POST /site-api/workspaces/:id/webhooks` | 201 `{endpoint, secret}` (the only time with rotate the secret is sent) |
| `PATCH /site-api/workspaces/:id/webhooks/:hookId` | `{endpoint}` |
| `DELETE /site-api/workspaces/:id/webhooks/:hookId` | `{ok: true}` (any plan) |
| `POST /site-api/workspaces/:id/webhooks/:hookId/rotate` | `{secret}` |
| `POST /site-api/workspaces/:id/webhooks/:hookId/test` | 202 `{queued, eventId}` |
| `GET /site-api/workspaces/:id/webhooks/:hookId/deliveries` | `{items}`: the last 50 log rows (no bodies) |
| `POST /site-api/workspaces/:id/webhooks/:hookId/deliveries/:deliveryId/redeliver` | 202 `{queued}` |

- Every write refuses the store preview's demo admin (403), refuses a Free workspace (403 `plan_feature`) and a
  read-only one (409).
- Errors: 409 `webhook_limit` (already 5), 409 `webhook_disabled` (test or redeliver on an endpoint that is off), 409
  `webhook_queued` (redeliver of a delivery still queued), 422 with field codes `webhook_url_<rule>` and
  `webhook_events`.
- Create, update, delete and rotate are written to the audit log (`webhook.created`, `webhook.updated`,
  `webhook.deleted`, `webhook.secret_rotated`) with the webhook's id only, never its address.

## Decisions

1. Workspace webhooks, owners and admins only, Pro and Team only, at most 5.
2. Events are queued after commit and after the answer; a card write never waits on delivery.
3. Payload has ids and names only; `descriptionChanged` instead of text; a comment is its id; no email anywhere.
4. Retries on network errors, timeouts, 429 and 5xx (6 tries, about a day); other answers fail at once.
5. Turned off after 20 failures in a row, with in-app notifications to owners and admins.
6. HTTPS-only URL rules, checked on save and on every try; redirects are never followed.
7. The secret is derived from the site's secret and a stored salt, shown once.
8. Bitmask for events (no `String[]` columns).
9. **An outbox with shared jobs** instead of one background job per event: the platform's 10-jobs-a-minute limit and
   the rule "never one job per card" would drop events in any bulk action.
10. **One log row per delivery** (with a tries count), not one row per try. The log stays small and bounded.
11. **Failures are counted per finished delivery**, not per try, so one slow day of retries counts once.
12. **Redeliver sends the same event id**, built from the card as it is now. Receivers that drop duplicates by id will
    drop it; that's on purpose: it's the same event.
13. The card also carries `dueDate` (a day without a time) and `archived`, beside the brief's `dueAt` and `completed`.
14. The site's own address is refused as a target, so a webhook can't call this site's API.
15. A person's Inbox is never sent, even to an all-boards endpoint.
16. Test events never count toward the failures and are sent even when the endpoint's events or board would not match.
17. The plan check is by rank (`features.webhooks`), not by plan name, so a new plan above Pro has webhooks too.
18. Flows and the recurring-cards job queue their events directly (they already run in the background), once per
    batch; copy list, import and templates stay silent.
19. No sample endpoint in the seed (D11): the store's demo must never send requests to a real address.
