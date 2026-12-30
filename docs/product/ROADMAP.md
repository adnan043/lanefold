# Lanefold roadmap: closing the gaps with Trello and Jira

Agreed 2026-12-22. Source of the gaps: [`feature-gap-vs-trello-jira.md`](feature-gap-vs-trello-jira.md) (item codes such as `V3` or `I4` refer to its matrix).
This file is the master plan: one row per item, worked through **in order, one at a time**. Update the Status column as each item moves.

## Decisions (settled before any build)

| # | Decision |
|---|---|
| D1 | Table, timeline and swimlanes are back in scope (this reverses the "do not rebuild without the owner" note in `SPEC.md` §15 and `HANDOFF.md` §8). Time tracking, blocking dependencies and the personal Inbox stay removed (`HANDOFF.md` §9, §9b). |
| D2 | Lanefold stays Trello-like. No agile layer: no sprints, epics, story points, burndown, velocity or releases. |
| D3 | Step 0 is a browser check of the main flows. Every feature branch starts from the latest `main`. |
| D4 | Moving invite and notification emails to the platform `sendEmail()` (`src/platform/email.ts`) is its own item, done before the Flows expansion. |
| D5 | No public REST API until the platform offers a token mechanism (AGENTS.md: never write token code). Outgoing webhooks come instead. |
| D6 | Plans: everything is on every plan, Free included, except: outgoing webhooks and flow metrics (Pro and Team), workspace export (Team). New Flow triggers and actions count against the existing Flow-run limits (`plan_limits`). |
| D7 | Out of this plan, to revisit later: native mobile apps, Slack/GitHub/Google Calendar add-ons, offline mode, custom workspace roles. |
| D8 | Deleted table, timeline and swimlane code (removed in commit `1ff35c1`) is a reference only. Each view is rebuilt to the current rules and UI kit. |
| D9 | One feature per PR. The only pair is colour covers + card ageing (item 6). Changed 2026-12-29: from wave 2, each wave ships as ONE PR (`feat/wave-<n>`) that merges the wave's item branches with one merge commit per item. |
| D10 | The unused tables (`time_entries`, `time_timers`, `card_dependencies`, the `cards.blocked_by_count` / `blocking_count` columns) are left alone. Whether item 9 reuses `card_links` is decided in that item's grilling session. |
| D11 | Each feature adds sample rows to `prisma/seed.sql` where it has something to show, and every new write route refuses the read-only demo admin, with a test (`STORE-LISTING.md` §6, `docs/agent/store-apps.md`). |
| D12 | The agent creates `feat/<name>` (or `fix/<name>`) from the latest `main`, commits there and writes the PR title and description. The developer pushes, opens and merges the PR. Changed 2026-12-29: items are built in parallel waves of 2 or 3 (waves: 7+8+15, 14+16+13, 9+17+12, 10+11, 18+19), one agent, worktree, branch and test database per item; each wave starts from the latest `main`, every branch is checked to merge cleanly with the others, and the next wave starts from the new `main`. |

## How every item is built (definition of done)

1. **Grill**: a short grilling session settles the item's open design questions.
2. **Spec**: one page in `docs/product/features/<name>.md`: what, what not, data, routes, UI, plan gating, edge cases.
3. **Branch**: `feat/<name>` from the latest `main`.
4. **Build test-first** for the logic (pure functions, route guards, the "another user gets 404" integration test).
5. **Rules**: read the matching topic docs in `docs/agent/` first (`ui.md` for any screen, `database.md` for a migration, `site-api.md` for a route, `background-jobs.md`, `realtime.md`, `cache.md` as they apply).
6. **Languages**: text in all 20 catalogs, non-English marked `needsReview`.
7. **Store**: sample data in `prisma/seed.sql` where useful; the demo admin is refused on every new write (D11).
8. **Check**: `npm run check` (typecheck, tests, build), integration tests with `TEST_DATABASE_URL`, and the page in the browser.
9. **Review**: the `docs/agent/review.md` security (authorization first) and performance review, with its short report in the PR.
10. **Docs**: update `STATUS.md` and this file's Status column.
11. **PR**: the agent writes the PR text; the developer pushes and merges (D12).

## The plan

Effort is from the gap report §6 and is a rough guess. "Plan" is the plan gating per D6.

| # | Item | Gap code | Effort | Plan | Branch | Status |
|---|---|---|---|---|---|---|
| 0 | Browser check of the main flows (sign in, board, drag a card, card panel, chat, Flows), findings in `QA-2026-12-22.md`; anything broken is fixed on `fix/qa-…` first | – | 0.5 to 1 d | – | `fix/qa-2026-12-22` | Done: bug 2 fixed; bug 1 (realtime token 403) waits for the template (upstream Issue 6) |
| 1 | Move invite and notification emails to the platform `sendEmail()` | – | 2 to 3 d | all | `feat/platform-email` | Done: spec `features/platform-email.md`; invites now open the inviter's own mail app |
| 2 | **Table view** | V3 | 2 to 3 d | all | `feat/table-view` | Done: spec `features/table-view.md`; new read route `GET /boards/:id/field-values` |
| 2b | **Trello-like board UI** (CEO, 2026-12-23): light default, Trello-like blue, opaque lists, text labels, full-width board with a board header, "list" wording, photo backgrounds. Two PRs: look + frame (built 2026-12-23), then polish | – | 1 d + 2 to 4 d | all | `feat/trello-board-ui`, `feat/trello-board-polish` | Spec `features/trello-board-ui.md`; comparison `trello-ui-comparison.md` |
| 2c | UI work between items (owner, 2026-12-23 to 28): fixed sidebar, board views redesign, boards page + sidebar board menu, settings redesign, new logo | – | – | all | `feat/fixed-sidebar`, `feat/board-views-redesign`, `feat/boards-page`, `feat/settings-redesign`, `feat/brand` | Done: specs in `features/` (`fixed-sidebar`, `board-views-redesign`, `boards-page`, `settings-redesign`, `brand`) |
| 3 | Board activity feed | K8 | 1 to 2 d | all | `feat/board-activity` | Done: spec `features/board-activity.md`; new read route `GET /boards/:id/activity` |
| 4 | **Swimlanes** | B7 | 1 w | all | `feat/swimlanes` | Done: spec `features/swimlanes.md`; Group by (assignee, label, priority) on the Board view, a drop across rows changes the card; no new route |
| 5 | **Timeline view** | V4 | 1 to 2 w | all | `feat/timeline-view` | Done: spec `features/timeline-view.md`; bars from start to due under each list, unscheduled tray, drag to move / resize / schedule with Undo; no new route |
| 6 | Colour covers + card ageing (one PR) | C9, C18 | 1.5 d | all | `feat/card-covers-ageing` | Done: spec `features/card-covers-aging.md`; ten colours as a strip or full cover (one cover at a time, Undo), Card aging switch in Board settings (7/14/28 days, badge); no new route |
| 7 | **Advanced search**: operators, comments and checklists | S1, S4 | 1 to 2 w | all | `feat/advanced-search` | Done: spec `features/advanced-search.md`; operators, comments / checklists / attachment names, search screen at `/app/search`; no new route |
| 8 | Card-level keyboard shortcuts | X1 | 1 to 2 d | all | `feat/card-shortcuts` | Done: spec `features/card-shortcuts.md`; Enter, E, L, M, D, Space, 1-4, [ ], Shift+arrows on the board and in the card panel; no new route |
| 9 | **Card links and mirror cards** (non-blocking only) | C11, C16 | 1 w | all | `feat/card-links` (in `feat/wave-3`) | Done: spec `features/card-links.md`; Linked cards (relates / duplicates) and mirrors on other boards in the card panel; routes `/cards/:id/links`, `/cards/:id/mirrors`, `/mirrors/:id` |
| 10 | Sub-cards (parent / child) | C12 | 1 to 2 w | all | `feat/sub-cards` (in `feat/wave-4`) | Done: spec `features/sub-cards.md` |
| 11 | **Flows expansion**: card and board buttons, more triggers, conditions and actions, email action, run log | A1 to A7 | 2 to 3 w | all (run limits apply) | `feat/flows-expansion` (in `feat/wave-4`; review fixes in `feat/wave-5`) | Done: spec `features/flows-expansion.md`; card and board buttons, schedules, new triggers, conditions and actions, email action, run log; routes `/flows/:id/run`, `/flows/:id/runs`, `/boards/:id/buttons` |
| 12 | **Outgoing webhooks** | I4 | 1 to 2 w | Pro, Team | `feat/webhooks` (in `feat/wave-3`) | Done: spec `features/webhooks.md`; Settings › Webhooks (up to 5 per workspace), signed deliveries from an outbox job with retries and auto-disable |
| 13 | **iCal feed** | I8 | 2 d | all | `feat/ical-feed` (in `feat/wave-2`) | Done: spec `features/ical-feed.md`; personal private calendar link in Settings › Notifications; routes `/calendar-feed` and the public `/calendar/<token>.ics` |
| 14 | More custom field types: multi-select, URL, person | C10 | 1 to 2 d | all | `feat/custom-field-types` (in `feat/wave-2`) | Done: spec `features/custom-field-types.md`; no new route |
| 15 | Board watch | K4 | 1 d | all | `feat/board-watch` | Done: spec `features/board-watch.md`; eye toggle in the board header, watchers hear about every card on the board; new route `PUT /boards/:id/watch` (demo admin refused) |
| 16 | Voting | C19 | 1 d | all | `feat/card-voting` (in `feat/wave-2`) | Done: spec `features/card-voting.md`; Voting board setting; route `PUT /cards/:id/vote` |
| 17 | **Flow metrics**: cumulative flow, cycle and lead time | R2, R3 | 1 to 2 w | Pro, Team | `feat/flow-metrics` (in `feat/wave-3`) | Done: spec `features/flow-metrics.md`; Flow section in the board Dashboard view; route `GET /boards/:id/metrics` |
| 18 | **CSV and Jira import, workspace export** | I1, I2 | 1 to 2 w | import: all; workspace export: Team | `feat/import-export` (in `feat/wave-5`) | Done: spec `features/import-export.md`; Settings › Import and export; routes `/workspaces/:id/import/cards/*`, `/boards/:id/import/cards`, `/workspaces/:id/export` |
| 19 | Board templates with content | T1, T3 | 1 w | all | `feat/board-templates` (in `feat/wave-5`) | Done: spec `features/board-templates.md`; Save as template, New board dialog, public gallery `/templates/`; routes `/board-templates/:id`, `/boards/:id/save-template`, `/workspaces/:id/boards/from-template` |
| 20 | **Images in import and export** (owner, 2026-12-30): workspace export gets a "Download files" button (the browser fetches each attachment through short private links and saves one ZIP); import takes the attachment files picked next to a Trello, Jira or Lanefold export, matched by file name and uploaded through the normal attachment upload | I1, I2 | 3 to 5 d | import: all; workspace export: Team | `feat/import-export-files` | Done (PR #72): spec `features/import-export-files.md`; "Download with files", ZIP import (Lanefold board, Trello/Jira attachments) |
| 21 | **MCP server** (owner, 2026-12-30): AI tools (Claude Desktop, Claude Code, Cursor, VS Code) read and change cards as the signed-in person, as a Trello API key and MCP server did | I5 | 1 w | all | `feat/mcp-server` | Done: spec `features/mcp-server.md`; token clients' API `/site-api/mobile/v1/` (workspaces, boards, lists, search, cards, comments, checklists, attachments, sub-cards, links; names resolved on the server; 120 reads and 60 writes a minute; demo admin refused), contract `docs/api-contract-mobile-v1.md`; package `mcp/` (`lanefold-mcp`, 16 tools, emailed-code sign-in, `mcp/README.md`) |
| 22 | **Trello Premium import: match files by id, folder and size; split big lists; big JSON** (owner, 2026-12-30): a Premium export ZIP (board JSON + every attachment) imports alone; files matched by attachment id, card folder, name + size, then unique name, never guessed; lists over 500 cards continue in "(2)", "(3)"…; Trello JSON up to 200 MB | I1, I2 | 1 d | import: all | `feat/trello-premium-import` | Done: spec `features/import-export-files.md` (b), (c), big boards; `src/lib/import-files.ts` `matchFiles`, `src/lib/trello-import.ts`; tests `tests/trello-premium-import.test.ts` |

## Open questions left to each item's grilling session

- Item 4: settled 2026-12-28: yes, a drop across rows changes the grouped field, with one Undo (`features/swimlanes.md`).
- Item 5: settled 2026-12-28: one date = a one-day marker (no made-up start); no dates = the Unscheduled tray (`features/timeline-view.md`).
- Item 7: settled 2026-12-29: Trello-style `key:value` operators with phrases and `-`, no OR; the current workspace only (`features/advanced-search.md`).
- Item 9: settled 2026-12-29: `card_links` reused (relates / duplicates only, D1); a linked or mirrored card on a board the viewer can't open shows as "A card you can't open" with no title, number or board (`features/card-links.md`).
- Item 11: which triggers and actions ship first; whether HTTP actions are allowed (outbound calls from a job only); run-log retention.
- Item 12: settled 2026-12-29: workspace-level endpoints (all boards or one board), 6 tries over about a day, auto-disable after 20 failed deliveries, the signing secret derived from the site secret and a stored salt (never stored), reviewed as outgoing request signing, not auth code (`features/webhooks.md`).
- Item 13: settled 2026-12-29: a read-only capability link that reuses the board share link's helpers (no new token code), reviewed; it ends with every security event (`features/ical-feed.md`).
- Item 17: settled 2026-12-29: single, Flow and cross-board moves already wrote `card.moved`; bulk move / archive / restore and the list's Move all / Archive all did not and now write one row per card (`features/flow-metrics.md`).
- Item 18: which Jira export format (CSV only, or the XML/JSON backup).

## Constraints that apply to every item

From `AGENTS.md` and the gap report §6.1: one Worker (128 MB, short CPU, about 5 database round trips per request, keyset paging, no `count()` per request); live updates only through the platform realtime (reuse the board's existing event, no new socket); later and scheduled work only through platform background jobs, batched with a cursor; email only through the platform `sendEmail()`; files only through platform storage; outbound calls only from a job, with a timeout, keys from `config.ownerSecret`; no inbound email, no SSO.
