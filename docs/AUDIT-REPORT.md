# Lanefold audit report

Audit run 2026-11-30 at commit `ba62768` (branch `audit-project`). Fixes applied 2026-11-30 and 2026-12-01 in the working tree. **They are not committed yet.**
Two new migrations add to the schema and remove nothing: `20261130100000_account_deletion_solo_workspaces` and `20261201100000_server_wave2`. Both are applied to the local dev database only.
Machine-readable findings: `docs/audit/findings.json` has one object per original finding id. Area reports: `docs/audit/areas/*.md`. Fix notes: `docs/audit/fix-status/*.md`. Proof scripts: `docs/audit/evidence/`.

---

## 1. Verdict

**Now, after the fixes: ship with fixes. It is ready to publish once the owner actions below are done and the integration run is green.**

In plain words:

1. **Nobody can see someone else's work.** We attacked access control with 1,079 requests across 169 endpoints, playing 10 kinds of wrong user. Not one request got into another person's workspace, board, card, file or chat.
2. **The serious defects found in the audit are fixed and covered by tests.** Seven of the eight High findings are fixed in code. People can now delete their account. Due dates show the right day in the Americas. Busy moments no longer use up the email and reminder queue. Recurring cards survive their creator leaving. The release check now includes the type check.
3. **Before launch, the owner still has work to do that code cannot do.** Have the new draft Privacy Policy and Terms reviewed and add a contact address. Create the two plan prices (otherwise nobody can pay). Set up email authentication (SPF, DKIM, DMARC) for the sending domain.
4. **Done since this was first written (2026-12-01):** the fixes are committed on `audit-project` (`1ff35c1`, `d9502b7`), template 0.10.28 is merged (`f1ec444`), and a new critical `npm audit` advisory in `cross-spawn` is fixed (`5ca5e28`). The full integration suite passes, and `node store-check.mjs` passes every check. Nothing is pushed or published.
5. **A few things can only be checked in a real browser or on the live site:** keyboard drag and drop, right-to-left layout, dark mode, layout shift, real payments and real email delivery.

**At `ba62768`, before the fixes, the verdict was: do not ship.** There were 8 High findings and 0 Critical:
- no privacy policy or terms;
- solo users could never delete their account;
- the release gate was red;
- due dates showed a day early for every user in the Americas;
- ordinary use could use up the site-wide job quota and drop invite emails;
- recurring cards stopped forever after their creator left;
- removed buyers kept paying with no way to cancel.

## 2. Top risks

**Still open, and the owner must act.**

- **No way to pay yet.** Pro and Team cannot be bought until the owner creates the sandbox prices `pro-monthly` and `team-monthly` (REQ-8).
  - The code now hides upgrade buttons, and it no longer starts the read-only countdown when there is nothing to buy, so no team gets locked out.
  - Until the prices exist, nobody can upgrade.
  - One gap remains: a price key that is set up but missing from the payment catalogue still starts the grace clock.
- **Legal and email reputation.** Draft `/privacy/` and `/terms/` pages now exist and are linked from the footer, sign-up, pricing and every email (PRIV-1). They have not been through legal review, and they lack the owner's identity and a contact address.
  - Email authentication (SPF, DKIM, DMARC) for the sending domain is not set up in the repo and was never tested.
  - Spam complaints and bounces cannot block an address automatically until the owner adds a Resend webhook signing secret (PRIV-3).
  - Retention (owner's decision, 2026-12-01): card activity is kept for the life of its board, like Trello; the audit log 365 days; board-move markers 30 days (an internal sync marker nobody sees). `/privacy/` states this (PRIV-8).
- **Committed, not published.** Everything is committed on the `audit-project` branch, with template 0.10.28 merged and store-check passing. It reaches visitors only when the owner merges the branch and publishes. The two new migrations are additive.
  - Publish stays one-way. The only undo is the database snapshot, and rolling back across the first publish has never been rehearsed (OPS-9).
- **Upstream (managed core) and things not yet proved live.**
  - Report these upstream:
    - each poll costs 3 billed queries because of the session check (PERF-3, the biggest cost driver at 100 users);
    - payment events are recorded after they run, so two isolates could both run one (MAP-18, Suspected);
    - `PATCH /auth/me` accepts NUL characters (API-2);
    - the managed `/admin/users` screen shows the email domain to non-owner admins (CODE-6).
  - Still to check by hand in a browser: keyboard drag and drop (FE-3), RTL, dark mode after the CSS loading change, and layout shift on `/app/b/:id`.

**The biggest risks that were fixed.**

- Account deletion works for solo users (REQ-1/REQ-2), and every row tied to a person is cleared (PRIV-5).
- Reminders run on a 5-minute schedule instead of one job per card (OPS-2/OPS-3), so they no longer starve invite emails of the job quota.
- Every rate limit that a burst could get past is now counted in the database (API-3).
- Write bursts on one board answer 503 "busy" instead of 500, and a card add holds the board lock for fewer statements (API-4).
- Opt-in emails have one-click unsubscribe (PRIV-2), and invite emails can no longer be used to spam (PRIV-3).
- Removed buyers can cancel what they pay for (MAP-1), and archiving a paying workspace is refused (MAP-5).
- Dates show correctly in every time zone (FE-1/FE-2).
- `schema.prisma` now matches the real database, so the next migration will not silently drop 43 foreign keys (DATA-5).

## 3. Baseline results

### Before: commit `ba62768`, 2026-11-30 (`docs/audit/evidence/baseline/`)

| Check | Result |
|---|---|
| `npm ci` | Pass, with a warning: `workerd@1.20261101.1` postinstall not covered by `allowScripts` (OPS-10) |
| Typecheck `tsc --noEmit` | **Fail: 1 error.** `tests/demo-login.test.ts:6` TS2578, an unused `@ts-expect-error` (OPS-1/CODE-1) |
| Unit tests | 142 files, 1,600 passed, 1 skipped |
| Integration tests | Run separately by the lead (DB `audit_itest`); the result is not stored in `evidence/baseline/` |
| `npm run build` | Pass, about 10 s |
| `npm audit` | 0 vulnerabilities (431 prod, 615 total dependencies) |
| `npm outdated` | 19 behind. All are minor or patch updates except `prisma` 8 (rc only) and `vitest` 5. `@astrojs/cloudflare` 14.3.4 → 14.4.9, `hono` 4.13.19 → 4.13.23 |
| CI | None, and none is possible: the platform's Prepare step refuses `.github/workflows` |
| Secret scan (tree and full history) | Only obvious fake test fixtures |
| `npm run platform -- check` | Template files untouched (115 files, 0.10.26); 0.10.28 available (since merged) |
| `npm run platform -- jobs` | 9 "no handler" problems, exit 1 (OPS-7) |
| `node store-check.mjs` | **3 FAIL:** hidden files (`.claude/`), shell scripts (`tests/load/*.sh`), template 0.10.26 vs 0.10.28 |

### After fixes: working tree, 2026-12-01

| Check | Result |
|---|---|
| Typecheck `npx tsc --noEmit` | 0 errors |
| Unit tests | 163 files, 1,727 passed, 1 skipped |
| Integration suite (post-fix), real Postgres, fresh DB | 81 files, 1,023 tests, all passing. The first full run (37.6 min) had 8 failures in 4 files. All 8 were tests still asserting the old behaviour: 4 new routes missing from the authz matrix; a member lowering their OWN role (REQ-7); a guest now shown in the picker for their own board (MAP-2); 3 new cleanup counters; `member_limit` no longer written (MAP-14), which cascaded into 3 later journey steps. Those tests were updated, keeping every security assertion, and the 4 files were re-run: 296/296 pass. |
| `npm run build` | Pass. `/pricing/`, `/privacy/` and `/terms/` are prerendered |
| `npm run platform -- jobs` | ok (15 lists, 10 schedules) |
| `node store-check.mjs` | Every check passes, after the 0.10.28 merge (`f1ec444`) and `npm audit fix` for cross-spawn GHSA-ghv9-86vm-4v8m (`5ca5e28`) |
| `npm audit` / clean `npm ci` | 0 vulnerabilities; no install-script warning (OPS-10) |
| `npm run check` | Now runs typecheck, tests and build (`tests/release-gate.test.ts` guards this) |
| Migrations | 2 new, additive (`20261130100000_account_deletion_solo_workspaces`, `20261201100000_server_wave2`); applied to the local dev DB; `prisma migrate diff` empty |
| `npm audit` | Not re-run; no dependency was added |

## 4. Findings (merged: one row per root issue)

There are **108 original findings: 0 Critical, 8 High, 38 Medium, 62 Low.**
They come from the system map (19), REQ (12), API (9), SEC (3), DATA (9), OPS (14), PERF (5), FE (12), CODE (14), PRIV (10) and the lead (1).
After merging duplicates there are **91 root issues: 7 High, 32 Medium, 52 Low.**
- Evidence labels: **C** = Confirmed (reproduced), **L** = Likely (code trace), **S** = Suspected.
- Effort: S under 2 h, M under a day, L over a day.

### High

| id(s) | sev | area | title | location | evidence | failure scenario | impact | fix applied / recommended | regression test | effort | status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| PRIV-1 = MAP-8 | High | Privacy/legal | No privacy policy, terms or legal page | `src/pages/`, footer, register | C: grep, live 404 | People sign up, pay and chat with no notice of data use or rights | GDPR Art. 13/14; gateways and Resend require it | Draft `/privacy/` and `/terms/` built and linked everywhere; **owner adds contact and gets counsel review** | `marketing.test.ts` PRIV-1 | M | owner action |
| REQ-1 | High | Account | Solo user with any past content can never delete their account | trigger `lanefold_before_user_delete`, `account-preflight.ts` | C: `req/delete-account.mjs` | Archive everything → preflight "empty it first" → no delete routes → 500 | Right to erasure broken for solo users | Solo workspaces are purged with the account (files queued); preflight lists them; UI shows them | `account-deletion-solo.test.ts` | M | fixed |
| DATA-1 = MAP-4 | High | Jobs/data | Recurring card stops forever once its creator deletes their account | `jobs/recurring-cards.ts:150` | C: `data/recurrence-fk.sql` | Every run hits an FK error and rolls back | Team silently loses recurring work | Actor only if the user exists; FK `ON DELETE SET NULL` | `account-deletion-solo.test.ts` DATA-1 | S | fixed |
| OPS-2 = MAP-7 | High | Jobs | One job per reminder uses up the site-wide 10/min job quota | `card-detail.ts:756-1043`, `due-reminders.ts` | C local (20 sends per request); L live | 20 timed checklist items → an invite in another workspace is refused | Invite and approval emails and reminders lost | `due-reminders` on a `*/5` schedule; per-card sends removed | `board-writes-fixes` OPS-2/OPS-3 | M | fixed |
| OPS-1 = CODE-1 | High | Release | Release gate red and unenforced (typecheck failing, not in `check`, no CI) | `package.json` check; `tests/demo-login.test.ts:6` | C: typecheck log | Type error ships through Publish | Rubric: release gate red | `check` = typecheck + test + build; directive removed (no CI possible) | `release-gate.test.ts` | S | fixed |
| FE-1 | High | Frontend | Every due date shows a day early west of UTC | `src/i18n/format.ts:18` | C: `fe/tz-card.mjs`, screenshot | Due 30 Nov shows "Nov 29" in all of the Americas | People plan to the wrong deadline | Caller's zone wins; `formatDay` for date-only values | `date-only-format.test.ts` | S | fixed |
| MAP-1 | High | Billing | Removed or demoted buyer keeps paying and cannot see or cancel | `checkout.ts:306-372` | L: code trace (no Site Key) | Renewals charge someone with no access | Chargebacks | Buyer always sees and cancels their own subscription | `billing-fixes` MAP-1 ×2 | M | fixed |

### Medium

| id(s) | sev | area | title | location | evidence | failure scenario | impact | fix applied / recommended | regression test | effort | status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| REQ-8 | Med | Billing | Pro and Team cannot be bought until the sandbox prices exist | `plan_limits.price_key_monthly`, `billing.ts` | L | Limit hit → checkout 404 → grace → read-only, no way to pay | Paid flow down at launch | No grace or prompts when nothing is purchasable; **owner creates `pro-monthly`, `team-monthly`** | `billing-fixes` REQ-8 | S | owner action |
| DATA-4 = PRIV-8 | Med | Data/privacy | `activity`, `audit_events`, `card_board_exits` grow forever | `jobs/sweeps.ts` | L | Hundreds of thousands of rows a year per busy workspace | Storage cost; data kept forever | Cleanup: audit log 365 days, board-move markers 30 days; card activity kept for the life of the board (owner's choice, like Trello); **owner still decides archived-workspace purge and chat retention** | `billing-fixes` DATA-4 | M | fixed / owner action |
| API-3 = DATA-3 = MAP-11 = MAP-12 | Med | Limits | Rate limits read then write; parallel bursts pass (chat, invites, search, token misses) | `chat.ts:1117-1150`, `members.ts:239-260`, `soft-limit.ts` | C: 40 parallel sends → 40 stored | A script floods a DM; 45 join links an hour | Spam and cost guards stop only polite clients | Advisory lock and counting inside the write (`dbLimited`); read marker kept soft on purpose | `api-edge` 40 parallel sends; `billing-fixes` API-3, MAP-12 | M | fixed |
| API-4 = DATA-2 | Med | Concurrency | Write burst on one board answers 500 (P2028) | `card-detail.ts:209`, `boards.ts:1139` | C local: 37 of 40 → 500 | A team pastes cards during an import | Lost writes | Explicit transaction timeouts; shorter board lock; P2028/P2034 → 503 `busy` | `board-writes-fixes` API-4, DATA-2 | M | fixed |
| PRIV-2 = MAP-3 | Med | Email | No one-click unsubscribe; opting out needs sign-in | `mail/send.ts`, notification and digest mail | C: `render-emails.out` | Signed-out user can't unsubscribe and marks the mail as spam | Sending-domain reputation; bulk-sender rules | HMAC-token unsubscribe without sign-in + RFC 8058 headers | `mail-unsubscribe`, `mail-privacy` | M | fixed |
| PRIV-3 = SEC-2 | Med | Email abuse | Invite emails carry chosen text to any address, with no per-recipient cap | `members.ts:855-958`, `templates.ts` | C (render) / L (volume) | "PayPal Security" invites the same victim every hour | Phishing from the owner's domain | Fixed subjects, defanged names, ≤3 per address per 7 days, daily inviter cap, suppression link; **bounce webhooks need the owner's secret** | `mail-hardening`, `invite-caps`, `email-suppression`, wave2 PRIV-3 | M | fixed |
| PRIV-4 | Med | Privacy | No self-service data export | — | C: endpoint inventory | Access request means hand-run SQL | GDPR Art. 15/20 | `GET /account/export` (own rows, 1/hour) + button | `mail-privacy` export | M | fixed |
| PRIV-6 | Med | Privacy | Home page loads images from a third-party CDN | `HeroVisual.astro:19` | C: headless capture | Every visitor's IP is sent to the CDN | GDPR risk; breaks a project rule | Images moved to `src/assets` | `marketing.test.ts` | S | fixed |
| DATA-5 = MAP-19 | Med | Schema | `schema.prisma` lacks 43 user FKs and 4 trigram indexes | `prisma/schema.prisma` | C: `migrate diff` | The next migration drops them unnoticed | Deletion stops cascading; search slows | Modelled in the schema; diff empty (no CI to enforce) | evidence `schema-drift-after*.sql` | M | fixed |
| DATA-6 | Med | Performance | A 10k-card export takes 2–5 s and 1–2.5 MB per request | `import-export.ts` | S (dev server) | Worker CPU limit hit | Failed exports | Unpaged export capped at 2,000; 1,000-card cursor pages; UI pages through | `board-writes-fixes` DATA-6; `board-export-client` | M | fixed |
| LEAD-1 | Med | Frontend | No screen linked to board export (`export-menu.tsx` never wired in) | `src/app/import-export/export-menu.tsx` | C: import search | A board admin finds no Export button though marketing promises one | Advertised feature unreachable | Export section in board settings (JSON/CSV, paged) | `board-export-client.test.ts` | S | fixed |
| REQ-2 | Med | Account | Solo paid workspace blocks deletion until the period ends | trigger `paid_workspace` | L | Deletion refused for up to a month | Delay; confusing copy | Deletes once cancelled; new `POST …/billing/end-now`; "End plan now" in UI | `account-deletion-solo`, `billing-fixes` REQ-2 | M | fixed |
| MAP-2 | Med | Collaboration | Board guests can't be assigned, mentioned or notified | `card-detail.ts:512-528`, `notifications.ts` | L | Assigning a guest → 404; replies never reach them | Guests miss work | A seat on THIS board counts; guests see their notifications | `board-writes-fixes`, `server-wave2` MAP-2 | M | fixed |
| MAP-5 | Med | Billing | Archiving a workspace leaves its subscription billing | `workspace-settings.ts:138` | L | Archived Team workspace still renews | Paying for nothing | 409 `plan_active` until cancelled; dialog links to Billing | `billing-fixes` MAP-5 | S | fixed |
| MAP-6 | Med | Members | Workspace invite delete/resend reach board invites | `members.ts:960-1004` | L | A board invite is hard-deleted through the workspace route | Permissions bleed between the two kinds of invite | `boardId: null` in the `where`s | `billing-fixes` MAP-6 | S | fixed |
| API-1 | Med | API | Malformed or empty JSON answers 500 on 101 routes | `app.ts:153` | C: fuzz | Body `{"a":` → 500 | 5xx noise; clients retry | 4xx `HTTPException` → 400 `invalid_input` | `api-edge` integration | S | fixed |
| API-2 | Med | API | NUL or lone surrogate in text answers 500 | `validation.ts:43` | C: fuzz | `{name:"a\u0000b"}` → 500 | 5xx; pasted text fails | `textField` refuses (422). **Open:** `/memberships/%00/cancel`; `PATCH /auth/me` upstream | `api-edge` unit + integration | S | partial |
| OPS-3 | Med | Jobs | Hourly safety net misses short reminders; duplicated boards never schedule | `due-reminders.ts:31-70` | L | A 15-min reminder whose job was refused is dropped | Silent missed reminders | 5-min schedule covers every case | `board-writes-fixes` OPS-2/OPS-3 | S | fixed |
| OPS-4 | Med | Ops | Health says OK with the DB down; outages answer 500 | `app.ts:87-155` | C: `ops/db-down.out.txt` | DB down: `/health` 200, everything else 500 | Late detection | `/health` runs `SELECT 1` → 503; unreachable DB → 503; **owner adds an uptime monitor** | `api-edge` /health | S | fixed |
| OPS-5 | Med | Cost | Polling costs about 154k–218k requests an hour per 100-member workspace | `use-board-sync.ts`, chat poll, bell | L (model + local) | 100 active members, about 60 queries a second, mostly "nothing changed" | The owner's bill grows linearly with seats | Recommended: one combined `/sync` poll and a slower pulse. Only PERF-4 is done | — | M-L | open |
| OPS-6 | Med | Email | Digest emails dropped under the provider rate limit | `morning-digest.ts:281-295` | L | 429 → no digest that day | Missed opted-in email | Sequential sends with retry; `digests.emailed_at` claim and re-send | `mail-unsubscribe` OPS-6; wave2 OPS-6 | S-M | fixed |
| OPS-7 | Med | Jobs | Jobs check shows 9 lists with "no handler" | `background.ts:25-75` | C local / S publish | Publish may refuse the manifest | Publish blocked; real misses hidden | Literal handler keys | `background-handlers.test.ts` | S | fixed |
| OPS-8 | Med | Reliability | `waitUntil` work is fire-and-forget | `after-response.ts` | L | DB blip halfway through 300 Flow actions | Lost notifications and automations | `flow-events` job; `notify-retry` job (watcher fan-out not retried) | `after-response`, `notify-retry` | M | fixed |
| OPS-9 | Med | Docs | Publish guide and runbook give wrong steps | `OWNER-PUBLISH-GUIDE.md`, `RUNBOOK.md` | C | Owner waits for a code nothing sends | Confused first publish | Rewritten; first publish stated as one-way; **rollback rehearsal pending** | — | S | fixed |
| PERF-1 | Med | Performance | `/app` board over the 250 KB gz budget; CSS of every lazy screen blocks first paint | `app/[...path].astro` | C: bundle + Lighthouse (mobile 46, LCP 9.3 s, CLS 0.105) | Slow board on phones | Slow core screen | Host CSS 44.5 → 26.7 KB gz; skeleton added. JS shell unchanged, total still about 270 KB gz; **not re-measured** | — | M | partial |
| PERF-3 | Med | Cost | Every poll costs 3 billed queries (session check) | `src/platform/auth/session.ts` (managed) | C: statement log | About 580k queries an hour at 100 viewers | Main DB cost | Cache the family check or trust the JWT on GET polls (upstream) | — | M | upstream |
| FE-2 | Med | Frontend | Due-time cards marked Overdue hours early ahead of UTC | `card.tsx:55`, `card-bar.tsx:608` | C: screenshot | UTC+14 user sees Overdue 12 h early | Wrong urgency | `isOverdue` uses `dueAt`; server sends `dueAt`; My Day groups by it | `date-only-format`, `due-at-client`, wave2 FE-2 | S | fixed |
| FE-3 | Med | A11y | Keyboard drag and drop does not cross lanes | `boards/canvas.tsx` | C: `fe/kbd-dnd.mjs` | Space → Right → Space reorders in place | Keyboard users can't move cards | Own coordinate getter and slot logic; **manual browser check pending** | `keyboard-dnd.test.ts` | M | fixed |
| FE-4 | Med | A11y | Collapsed sidebar links have no accessible name | `design.css:484` | C: axe | Screen reader says "link, link…" | Navigation unusable by name | Text clipped visually; tooltips | a11y guards | S | fixed |
| FE-5 | Med | A11y | Label chip text under AA | `contrast.ts:44` | C: axe | White on `#d64545`: 4.37:1 | Labels unreadable for low-vision users | Higher-contrast ink, ≥4.5 | `contrast.test.ts` | S | fixed |
| FE-6 | Med | A11y | Dark-mode card meta text under AA | `trello.css:6` | C: axe | 4.21:1 on every card | Hard to read | `--tl-muted` raised to 74% | `contrast.test.ts` | S | fixed |
| CODE-2 | Med | Payments | `/thanks/` turns 429/503 into 404 "start again" | `thanks/index.astro` | L; 404 path reproduced | Platform 5xx → buyer told to start again | Double purchase | 404 only for 404; else 503 "payment is safe" with auto-retry | `billing-fixes` CODE-2 | S | fixed |

### Low

| id(s) | sev | area | title | location | evidence | failure scenario | impact | fix applied / recommended | regression test | effort | status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SEC-1 = MAP-9 | Low | Authz | Any account can file access requests on any board id, notifying another tenant's admins | `board-access-requests.ts:64-119` | C: `sec/authz/access-requests.mjs` | Phishing name delivered into other tenants' bells | Nuisance and phishing; a careless approve | Stored only with a real path in (member, former member, seat or token); same 202 for all. **Behaviour change:** the invite link is needed | `api-edge` integration ×2; `board-token` | S | fixed |
| PRIV-5 = DATA-7 = MAP-16 | Low | Privacy | Personal rows left after deletion (no FK) | `lane_prefs`, `*.created_by`, `archived_by`, `invite_link_by`, `digests` | C: real erasure scan | Lane prefs and template ids survive | Erasure incomplete | 7 FKs (CASCADE / SET NULL) after orphan clean-up | `account-deletion-solo` PRIV-5 | S | fixed |
| REQ-3 = MAP-15 | Low | Account | Blocked deletion answers 500 | managed `security-routes.ts:476` | C | Owner of a shared workspace → 500 | No reason given | Our `onError` maps P0001 to 409 + reason; managed route upstream | `api-edge` 409 | S | fixed |
| REQ-5 = MAP-17 | Low | Workspaces | Cap counts created, not owned, workspaces | `boards.ts:667` | C | Transfer and leave → still capped | Users locked out | Counts owned live workspaces (create, restore, transfer) | `billing-fixes` REQ-5; wave2 MAP-17 | S | fixed |
| REQ-4 | Low | Workspaces | Restore bypasses the 10-workspace cap | `workspace-settings.ts:156` | C | 11+ live workspaces | Abuse cap bypassed | Locked cap check on restore | `billing-fixes` REQ-4 | S | fixed |
| REQ-6 | Low | Billing | Rename works in a read-only workspace | `workspace-settings.ts:98` | C | `PATCH` name → 200 | Inconsistent rule | 409 `workspace_read_only` | `billing-fixes` REQ-6 | S | fixed |
| REQ-7 | Low | Members | Self-demotion refused (SPEC says allowed) | `members.ts:545` | C | Admin can't step down | Spec deviation | Lowering allowed; last owner 409; UI picker | `billing-fixes` REQ-7; `members-own-role` | S | fixed |
| REQ-9 | Low | Content | "Unlimited" claims vs real caps | `src/content/site.ts` | C | 500-member cap hit | Advertising claim | "Up to 500 / 1,000" + fair-use note | `marketing` REQ-9 | S | fixed |
| REQ-10 | Low | Content | "Export any time" but admin-only | `site.ts`; `import-export.ts:45` | C | Member gets 403 | Over-promise | Copy says board admins | `marketing` REQ-10 | S | fixed |
| REQ-11 | Low | Docs | SPEC says `/pricing/` 404s in FREE_FOR_ALL | `pricing.astro` | C | — | Spec drift | SPEC updated to the shipped behaviour | — | S | fixed |
| REQ-12 | Low | Docs | Product docs disagree with the code | `HANDOFF.md`, `CHANGELOG.md` | C | An agent rebuilds the removed Inbox | Wasted work | Docs updated | — | S | fixed |
| API-5 | Low | API | Double-click star → 500 | `boards.ts:923` | C | One click errors | Noise | `skipDuplicates` | `board-writes-fixes` API-5 | S | fixed |
| API-6 | Low | API | Non-object body repaired into defaults | `board-members.ts:95`, `boards.ts:337` | C: side-effect fingerprint | `[]` rotates the invite link | Surprising destructive default | 422 on the two confirmed routes. 11 files still use `objectOf(value) ?? {}` (not shown harmful) | `api-edge`, `board-writes-fixes` API-6 | S | partial |
| API-7 | Low | API | Comments duplicated on retry | `card-detail.ts:441` | C | Lost response + resend → two comments | Duplicates and double notifications | `comments.client_id` unique; client sends it | wave2 API-7; `comment-client-id` | M | fixed |
| API-8 | Low | API | Invite cap allows 31, not 30 | `members.ts:260` | C | 31 × 201 | Off by one | `>=` | `billing-fixes` API-8 | S | fixed |
| API-9 | Low | API | Astro cross-site 403 is plain text | Astro `checkOrigin` | C | Non-JSON 403 | Cosmetic | Accepted (secure) | — | S | open |
| SEC-3 | Low | Files | Stored file size and type never checked at completion | `card-detail.ts`, `chat-files.ts`, `board-background.ts` | S | Understated size bypasses quota | Plan limits bypassed | Compare `completeUpload()` result; 409 `file_mismatch`. Platform storage behaviour still unproved | `api-edge`, `board-writes-fixes` SEC-3 | S | fixed |
| DATA-8 | Low | Migrations | 7 released migrations without BEGIN/COMMIT | `prisma/migrations/…` | C | A failed index build leaves no uniqueness | Low today | Documented (released files never edited); new ones wrapped; no CI lint possible | — | S | partial |
| DATA-9 | Low | Schema | `digests.card_ids` is `Int[]` (forbidden) | `schema.prisma` Digest | L | Prisma read fails only when live | Latent break | Converted to `jsonb` | wave2 | S | fixed |
| MAP-10 | Low | Cards | Same-board copy keeps assignees who lost access | `card-fields.ts:301` | S | Ghost assignee | Minor | Filter through `eligible()` | `board-writes-fixes` MAP-10 | S | fixed |
| MAP-13 | Low | Billing | Grace-days change ignores running clocks | `billing.ts:274` | L | Old clocks keep 14 days | Setting half applies | Running clocks moved; index; copy | `billing-fixes` MAP-13 | S | fixed |
| MAP-14 | Low | Billing | `member_limit` written, never read | `payments-hooks.ts:162` | C | Stale value | Future misuse | No longer written; **dropping the column needs owner approval** | `billing-fixes` MAP-14 | S | fixed |
| MAP-18 | Low | Payments | Payment event de-dup checks first and records later (managed core) | `src/platform/payments.ts:588` | S | A retry on a second isolate runs the hook twice | Double plan change if a hook is not idempotent | Claim the event id first (upstream) | — | S | upstream |
| OPS-10 | Low | Build | `allowScripts` pins an old `workerd` | `package.json` | C | Strict build skips the postinstall | Possible build failure | Pin updated | `release-gate` | S | fixed |
| OPS-11 | Low | Jobs | file-cleanup has no time budget | `jobs/files.ts` | L | 800 s run against a 60 s limit | Jobs may pause | 35 s budget; skip without `SITE_URL` | `file-cleanup-budget` | S | fixed |
| OPS-12 | Low | Email | Digest misses users past the first 5,000 | `morning-digest.ts:41` | L | High ids never get one | Feature loss at scale | Scan only people due now | `morning-digest` OPS-12 | S | fixed |
| OPS-13 | Low | Logs | No request id; share tokens in the error log | `app.ts:154` | L | Token written to the logs | Minor secret exposure | Redacted path + cf-ray | `api-edge` redactPath | S | fixed |
| OPS-14 | Low | Store | store-check fails 3 checks | `.claude/`, `tests/load/*.sh`, template | C | Listing refused | Delay | Hidden files and scripts fixed; 0.10.28 merged; store-check passes; `demo-login.sql` still the template example | — | S | fixed |
| PERF-2 | Low | Performance | Board chunk over 50 KB gz | `board-screen.tsx` | C | 52 KB gz on first open | Budget broken | 49.8 KB gz (bulk bar and recurrence lazy) | — | M | partial |
| PERF-4 | Low | Cost | Board poll ignores input idleness | `use-board-sync.ts` | C | Wall screen polls all day | Wasted queries | 30 s / 60 s back-off after 5 / 15 min idle | `board-sync-idle` | S | fixed |
| PERF-5 | Low | Performance | `/pricing/` rendered on every visit | `pricing.astro` | C | Worker hit per view | Slower marketing page | Prerendered; plans filled from JSON | `marketing` | S | fixed |
| FE-7 | Low | A11y | Board touch targets 16–24 px | `polish.css` | C | Mis-taps on phones | WCAG 2.5.8 | 44 px under coarse pointer | `rtl-contract` | S | fixed |
| FE-8 | Low | UI | Card panel breaks the uniform control height | `trello-card.css` | C | 28 px and 36 px controls | Owner-flagged rule | `var(--control-h)` | `card-panel-control-height` | S | fixed |
| FE-9 | Low | i18n | English strings in the Arabic UI | locale catalogues | L: screenshot | "Add", "Filter" in English | Mixed UI | 36 values per locale (machine drafts, need review) | `ui-literals` | S | fixed |
| FE-10 | Low | Rules | Inline `style={}` | `card.tsx`, `lane.tsx` | C | — | Rule breach | `useDragStyle` | `no-inline-style` | S | fixed |
| FE-11 | Low | A11y | Public header and auth tabs under 44 px | `Base.astro` | C | "Sign in" 55×24 | Harder tapping | Coarse-pointer rules | `rtl-contract` | S | fixed |
| FE-12 | Low | A11y | Focus lost after the palette closes | `palette.tsx` | C | Esc → focus on body | Keyboard users lose their place | Restore the opener | `palette-focus` | S | fixed |
| CODE-3 | Low | Sync | Reactions, sharing and stale-days skip the rev bump | `card-detail.ts:1190`, `board-members.ts:402`, `board-stale.ts` | C | Collaborator never sees the change | Stale UI | Rev bumped in a transaction | `board-writes-fixes`, `api-edge` | S | fixed |
| CODE-4 | Low | Code | `bumpRev` copied 7× with different errors | several routes | C | 404 vs 500 for the same race | Inconsistency | One `board-rev.ts` | `board-rev.test.ts` | M | fixed |
| CODE-5 | Low | Code | Board-visibility SQL repeated about 20 times; one copy drifted | `workspaces.ts` and about 20 fragments | C | The next access change misses a copy | Privacy risk on change | Recommended: one `Prisma.sql` builder. **Deferred on purpose** | — | M | open |
| CODE-6 | Low | Privacy | Two `maskEmail` rules | `user-search.ts`, managed `admin.ts` | C | Domain shown in one screen | Inconsistent | Strict mask in user-search; managed upstream | `user-search-mask` | S | fixed |
| CODE-7 | Low | Code | Dead code documented as shipped | swimlanes, table/timeline views, export-menu… | C | Docs promise views that aren't reachable | Confusion | Deleted; page progress installed; unused tables noted | `page-progress` | S | fixed |
| CODE-8 | Low | Types | Casts cut the validator contract | `card-fields.ts`, `chat.ts`, router | C | A write without a validator compiles | Lost type safety | Typed bodies; `validateSearch` | `chat-search` | S | fixed |
| CODE-9 | Low | Flows | Flow-run release failure swallowed | `flows/engine.ts:325` | L | Quota silently held | Lost quota | Log + retry once | `board-writes-fixes` CODE-9 | S | fixed |
| CODE-10 | Low | Data | Lane copy bypasses the key-length guard | `lane-actions.ts:135` | C (computed) | Copy #373 → 500 | Rare | `keyOrNull` fallback | `board-writes-fixes` CODE-10 | S | fixed |
| CODE-11 | Low | Tests | Permission codenames not pinned | `tests/permissions.test.ts` | C | Rename passes the tests | Rule unenforced | Codenames pinned | `permissions.test.ts` | S | fixed |
| CODE-12 | Low | Code | 1,400–1,600-line route files | `chat.ts`, `card-detail.ts`, `members.ts`, `boards.ts` | C | One change hits 5 routes | Review risk | Recommended: split and move helpers. **Deferred on purpose** | — | M | open |
| CODE-13 | Low | Docs | Comments contradict the code | `public-board.ts`, `[token].astro`, docs | C | Wrong follow-up work | Misleading | Corrected | — | S | fixed |
| CODE-14 | Low | Tests | Wall-clock assertions | `markdown.test.ts`, `cache.test.ts` | L | False red on a loaded machine | Weakened gate | Work counter and fake timers | the tests | S | fixed |
| PRIV-7 | Low | Email | Digest English-only, no opt-out link | `morning-digest.ts:255` | C | German user gets English | Harder opt-out | 20 locales + links | `mail-unsubscribe` | S | fixed |
| PRIV-9 | Low | Licences | Weak-copyleft build-time deps; OFL notice missing | `package.json` | C | — | Notice duty | Inter OFL shipped; `prisma` still a prod dependency; no licence check | — | S | partial |
| PRIV-10 | Low | Chat | Deleted DM peer shown with an empty name | `chat.ts:838` | C | Unnamed conversation | Confusion | `peer: null` → "Deleted user" | `api-edge` integration | S | fixed |

## 5. Systemic issues (root causes)

1. **Limits that read and then write.** Chat, invites, join links, search, token misses and invite caps all counted committed rows and then wrote, often in the Site Cache. A parallel burst got past every one of them (API-3, DATA-3, MAP-11, MAP-12, API-8). Now each limit is decided inside the write, under an advisory lock. **Rule for new code:** any limit is decided in the same statement or lock as the write, never from the cache.
2. **Helpers copied instead of shared.** `bumpRev` existed in 7 copies (fixed as CODE-4). The board-visibility rule exists in about 20 copies, one of which has drifted (CODE-5, deferred). There are two email masks (CODE-6). Copies drift, and here drift means privacy bugs.
3. **No enforced release gate.** There is no CI, and the platform does not allow one. `check` skipped the type check, so it went red unnoticed (OPS-1). Nothing compared `schema.prisma` with the real database (DATA-5). The jobs check was red, so it could not catch a real problem (OPS-7). `check` now runs typecheck, tests and build. The schema-diff and migration lints still have nowhere to run except locally.
4. **Live conditions were never tested.** Problems in this group:
   - concurrency (P2028 500s, duplicate stars and comments);
   - platform quotas (job sends, OPS-2);
   - time zones (FE-1, FE-2);
   - a database outage (OPS-4);
   - real browsers (keyboard drag and drop, accessible names, contrast).

   The unit suite was large and green, but every one of these was found only by running the app.
5. **Legal and privacy were never in scope.** There was no privacy policy, terms page, unsubscribe link, data export, retention policy or third-party asset check (PRIV-1 to PRIV-8). This is now addressed in code. The legal text and the retention decisions are the owner's to finish.
6. **Gaps where features meet.** Each feature worked alone; the combinations failed:
   - account deletion with recurring cards (DATA-1), billing (REQ-2, MAP-1) and solo workspaces (REQ-1);
   - archiving a workspace while its subscription renews (MAP-5);
   - board guests with notifications (MAP-2);
   - workspace transfer with the creation cap (REQ-5).
7. **Docs ahead of or behind the code.** The publish guide, runbook, HANDOFF and STATUS described steps and features that did not match the code (OPS-9, REQ-12, CODE-7, CODE-13). These were corrected.

## 6. PRD coverage (from `areas/req.md`, updated after fixes)

| Feature | At audit | After fixes |
|---|---|---|
| Workspaces: create (cap 10), rename, switch, #general | complete; cap bypass (REQ-4, REQ-5) | complete |
| Roles owner > admin > member > viewer | complete (REQ-7 self-demotion) | complete |
| Transfer ownership; last owner protected | complete | complete (transfer also checks the new owner's cap) |
| Archive / restore workspace | complete | complete (409 while a plan renews) |
| Join links (expiry, max uses, revoke, reuse rules) | complete (29/29) | complete; counted under a lock |
| Email-bound invites | complete (mail not sent locally) | complete; per-recipient and daily caps, suppression |
| Member limit on join | complete | complete |
| Boards: create, visibility, archive, duplicate, Free 10 | complete (58/58) | complete |
| Public share links | complete | complete |
| Board guests | complete (could not be assigned or notified, MAP-2) | complete |
| Board access requests | complete (cross-tenant nuisance, SEC-1) | complete; requires a path into the board |
| Lanes, WIP meter | complete | complete |
| Cards: add, move, archive, viewer read-only | complete | complete; bursts answer 503, not 500 |
| Move / copy across boards | complete | complete |
| Card templates | complete | complete |
| Recurring cards | route only; job not run | job fixed for deleted creators (integration-tested) |
| Flows | complete | complete; large batches go through a job |
| Chat (channels, DMs, board chat, moderation, pins, idempotent send) | complete (26/26) | complete; atomic send limit |
| Billing: grace, read-only, heal | complete (REQ-6) | complete; no grace when nothing is purchasable |
| Read-only blocks content writes | complete except rename | complete |
| Billing mode switch keeps data | code trace only | code trace only |
| Plan-limit edits start grace | code trace only | code trace only |
| Checkout, payment hooks, plan sweep, refund | code trace + unit tests | code trace + unit tests; **prices not created** (REQ-8) |
| Account deletion with preflight | broken for solo users | complete (REQ-1, REQ-2) |
| Inbox (MVP 9) | removed by the owner 2026-11-22 | removed (docs now say so) |
| Time tracking, dependencies | removed | removed |
| Search, saved filters, My Day, notifications, Cmd+K, views, i18n, PWA, import/export | in code; not exercised by REQ | export reachable (LEAD-1); My Day overdue fixed (FE-2); rest not exercised |

## 7. Coverage of the system map

| Measure | Covered | Total | Source |
|---|---|---|---|
| HTTP endpoints, fuzzed | 251 routes (203 Lanefold + 43 managed + `/health`, `/me` + 3 removed Inbox routes); **8,761 requests**; 257 5xx, all explained | 252 endpoints (207 site + 45 managed) | `areas/api.md` |
| Authorization matrix | **169 object-scoped endpoints × 10 actor scenarios = 1,079 requests**; no breach | — | `areas/sec.md` §5 |
| Guard-order scan | 202 route chains (7 deliberate exceptions) | 203 site routes | `areas/code.md` |
| Business flows | Workspace, membership/invite/join, board/lane/card, chat and account-deletion transitions scripted live (REQ: workspaces, joins, boards, cards, chat, readonly, delete-account) | 6 state machines (map §4) | `areas/req.md` |
| Plan / subscription state machine | Code trace + unit tests only | 1 of 6 machines | map §4.5, §6 |
| Pages | Every public page, auth page, `/app` screen, `/dashboard` screen and `/b/<token>/` page reached by FE/PERF; `/checkout/` and `/thanks/` not rendered live | 25 page files | `areas/fe.md`, `areas/perf.md` |
| Background jobs | Handlers traced; morning digest, recurring cards and sweeps run in integration tests; none run against the platform runner | 13 lists, 10 schedules at audit (15 lists now) | `areas/ops.md` |
| Tables | All 72 tables in the FK and erasure scans; key queries EXPLAINed on a 10k-card dataset | 72 | `areas/data.md`, `areas/priv.md` |

**Skipped:**
- the live money flow: checkout, webhooks, refunds (no Site Key locally);
- jobs against the platform quota and runner;
- the site owner's "View as admin" paths;
- real email delivery;
- CSP enforcement on the built Worker;
- production latency and CPU;
- a load test with many browsers.

## 8. What was not checked, and what it would take

| Not checked | Why | What it would take |
|---|---|---|
| Real checkout, payment hooks, refunds, cancel, checkout idempotency, concurrent event replay (MAP-18) | No Site Key locally (`SiteKeyMissing` → 500) | Editor Preview with sandbox prices; replay one event twice at once |
| Billing-mode switch and plan-limit edits, live | Needs the site owner's permission ("View as admin" only); shared tables | Owner session in the Preview |
| Background jobs on the platform (10/min limit, auto-pause, schedule timing, what Publish validates) | Needs a Site Key and a deployed site | Deployed preview; watch the Jobs tab |
| Email delivery: SPF/DKIM/DMARC, header handling, bounces, Resend's real rate limit, invite spam volume | No `RESEND_API_KEY` by design | Owner sets up the domain in Resend; a test inbox |
| Managed account emails (sign-up, reset, email change) and their logs | Relayed by the platform with the Site Key | Run with a Site Key, or the managed core's own tests |
| Platform storage enforcing granted size and type, headers; storage counter under concurrent completes; files in erasure | Needs platform storage | Hosted preview, or a stubbed `completeUpload` load test |
| CSP blocking injected script; production cookie flags and HSTS; trailing-slash redirects | Dev server sends no CSP and runs over http | Built Worker in `wrangler dev` or the live site over HTTPS |
| Production performance: CPU per request, slow-instance round trips, billed queries per poll on the live transport, Lighthouse with compression | Local Postgres over TCP; no CPU clock in workerd | Live site with CPU reporting; `pg_stat_statements` on a quiet DB |
| Concurrent load (100 browsers on one board), INP during drag and drop | Shared machine, about 2 GB free | k6 (`tests/load/app-user.js`) on a quiet machine; scripted interaction trace |
| Real-browser checks after the fixes: keyboard drag and drop (FE-3), RTL, dark mode after the CSS loading change, CLS on `/app/b/:id` | No Playwright in the fix runner | About 1 h of manual or Playwright checks in the Preview |
| FE screens cut by a session restart: lane menu and filter semantics, add card/lane forms, card panel field forms, invites UI, settings validation, high contrast, font scale, reduced motion, shortcuts sheet, loading skeletons, 500 page, `/checkout/`, `/thanks/`, blog, touch drag and drop, iOS safe areas, real screen-reader output, DST edges | Time box | About 1–2 h of Playwright plus a real screen reader; `page.clock` for DST |
| Search, saved filters, My Day, notifications, Trello import chunks, CSV export content (REQ) | Time box | Scripted flows like the existing REQ scripts |
| Data: Trello chunk replay, Flows firing twice, billing hook replay, duplicate sign-up, EXPLAIN of the other job queries, archive cascades | Session cut | About 1 h of scripts against the attack DB |
| Backups, restore and erasure (a restored snapshot brings back deleted accounts) | Platform-managed | The platform's statement on backup retention and erasure |
| Whether the platform Build enforces `allowScripts` | No access to the Build environment | Watch the first Publish log |
| `knip`/`ts-prune` dead-code scan; drift of the hand-copied types in `src/app/api.ts` | Memory limit; time | Run on a quiet machine; generate client types from routes |
| Public share page email scan | Script used the wrong body shape | Re-run `priv/` with the correct `POST /boards/:id/share` body |
| Integration suite after the fixes | Running when this was written | See the placeholder in §3 |

## 9. What is good

- **Access control is solid.** 1,079 wrong-actor requests across 169 endpoints were all refused: tenants, private boards, guests, DMs, removed members.
- **Email privacy is careful.** In 36 read paths, nobody except a checked admin sees another person's address, and admins see it masked. Invite addresses are stored only as hashes and sealed inside job data. User text is escaped in every template.
- **Inputs are well defended.** There is no unsafe SQL, no mass assignment and no secret in any response. Every body over 64 KB is refused. CSRF, origin checks and cookie flags are correct.
- **The data model protects itself.** Unique keys, CHECK constraints and counters are kept in the same statement as the write, and race tests showed no counter drift. Migrations only move forward and every one applies cleanly to an empty database.
- **The pieces that were built carefully held up.** Chat sends are idempotent, the Trello import is replay-safe and the digest claim is idempotent.
- **Public pages are fast:** Lighthouse 95 or more on mobile, CLS 0, about 13 KB of JS.
- **There are no dependency problems.** `npm audit` found 0 vulnerabilities, there is no GPL or AGPL code, and the secret scan of the tree and history is clean.
- **The test suite is real.** Every test asserts something and nothing is skipped by `.only` or `.skip`. Integration suites exist for every critical path.

## 10. Fix plan and fix status

### How the fixes were done

The original plan was to send a fresh, independent verifier to re-check each Critical and High finding. **That did not happen. No independent verifier ran.**
Instead:
- the reviewer who found each High reproduced it (see the labels in the area files);
- the fix for each one added a regression test that fails on the old behaviour.

Fixes ran in two waves, each agent owning a set of files:
- **Wave 1 (7 agents):** data, api-edge, board-writes, billing, mail-privacy, frontend, ops-hygiene.
- **Wave 2:** server-2, frontend-2 and lead items. Wave 2:
  - finished the cross-file work left by wave 1 (the guest notification scope, the comment `clientId`, the export UI, the deletion UI, invite caps and suppression);
  - added migration `20261201100000_server_wave2`;
  - fixed LEAD-1 (export never linked) and the test updates the fixes made necessary.

Each agent ran `docs/agent/review.md` (authorization first, then performance) on what it touched. The status files list the tests they ran.

### Fix status (every original finding)

Counts:
- **By original id:** fixed 91, partial 7, owner action 4, upstream 2, open 4.
- **By merged root issue:** fixed 75, partial 7, owner action 3, upstream 2, open 4.

| id | status | note |
|---|---|---|
| MAP-1 | fixed | Buyer can always see and cancel their own plan |
| MAP-2 | fixed | Guest seat counts on its board; guests see their notifications |
| MAP-3 | fixed | = PRIV-2 |
| MAP-4 | fixed | = DATA-1 |
| MAP-5 | fixed | 409 `plan_active`; UI links to Billing |
| MAP-6 | fixed | `boardId: null` in the `where`s |
| MAP-7 | fixed | = OPS-2 |
| MAP-8 | owner action | = PRIV-1 |
| MAP-9 | fixed | = SEC-1 |
| MAP-10 | fixed | Assignees filtered on copy |
| MAP-11 | fixed | `dbLimited`; read marker kept soft on purpose |
| MAP-12 | fixed | Token misses and creations counted under locks |
| MAP-13 | fixed | Running clocks moved; partial index |
| MAP-14 | fixed | Column no longer written; drop needs owner approval |
| MAP-15 | fixed | 409 in our `onError`; managed route upstream |
| MAP-16 | fixed | = PRIV-5 |
| MAP-17 | fixed | = REQ-5 |
| MAP-18 | upstream | Managed core; hook replay not re-proved |
| MAP-19 | fixed | = DATA-5 |
| REQ-1 | fixed | Solo workspaces purged with the account |
| REQ-2 | fixed | Deletes once cancelled; "End plan now" |
| REQ-3 | fixed | = MAP-15 |
| REQ-4 | fixed | Cap on restore |
| REQ-5 | fixed | Owned-workspace cap on create, restore, transfer |
| REQ-6 | fixed | Rename blocked when read-only |
| REQ-7 | fixed | Self-lowering allowed; UI |
| REQ-8 | owner action | Create `pro-monthly`, `team-monthly`; catalogue-gap remains |
| REQ-9 | fixed | Fair-use caps stated |
| REQ-10 | fixed | Copy says board admins |
| REQ-11 | fixed | SPEC updated |
| REQ-12 | fixed | HANDOFF and CHANGELOG updated |
| API-1 | fixed | 400 `invalid_input` |
| API-2 | partial | `/memberships/%00/cancel` open; `PATCH /auth/me` upstream |
| API-3 | fixed | Chat, invites, join links, search atomic |
| API-4 | fixed | Timeouts, shorter lock, 503 `busy` |
| API-5 | fixed | `skipDuplicates` |
| API-6 | partial | Confirmed routes fixed; 11 files still use the repair pattern |
| API-7 | fixed | Comment `clientId` (server and client) |
| API-8 | fixed | `>=` |
| API-9 | open | Accepted (secure behaviour) |
| SEC-1 | fixed | Path required; same 202 for everyone; behaviour change |
| SEC-2 | fixed | = PRIV-3 (fixed subjects, defanged names) |
| SEC-3 | fixed | All three upload paths verify the stored file |
| DATA-1 | fixed | Actor check + FK SET NULL |
| DATA-2 | fixed | 4-statement lock for card add |
| DATA-3 | fixed | = API-3 |
| DATA-4 | fixed | 400 / 365 / 30-day cleanup; activity lifetime decision open (owner) |
| DATA-5 | fixed | Schema matches the DB; no CI to enforce |
| DATA-6 | fixed | Paged export + UI; not measured on a Worker |
| DATA-7 | fixed | = PRIV-5 |
| DATA-8 | partial | Documented; released migrations unchanged; no CI lint |
| DATA-9 | fixed | `jsonb` |
| OPS-1 | fixed | = CODE-1 |
| OPS-2 | fixed | 5-minute schedule |
| OPS-3 | fixed | Covered by the schedule |
| OPS-4 | fixed | DB-aware `/health`, 503s; owner adds an uptime monitor |
| OPS-5 | open | Only the idle back-off (PERF-4) done |
| OPS-6 | fixed | Sequential sends with retry + `emailed_at` |
| OPS-7 | fixed | Literal keys; jobs check ok |
| OPS-8 | fixed | `flow-events` + `notify-retry` jobs; watcher fan-out not retried |
| OPS-9 | fixed | Docs rewritten; rollback rehearsal pending (owner) |
| OPS-10 | fixed | `workerd` pin |
| OPS-11 | fixed | 35 s budget |
| OPS-12 | fixed | Due-only scan |
| OPS-13 | fixed | Redacted path + cf-ray |
| OPS-14 | fixed | 0.10.28 merged, store-check passes; regenerate `demo-login.sql` before a store submission |
| PERF-1 | partial | CSS cut 40%; JS budget still over; not re-measured |
| PERF-2 | partial | 49.8 KB gz, just under budget |
| PERF-3 | upstream | Managed session check |
| PERF-4 | fixed | Input-idle back-off |
| PERF-5 | fixed | `/pricing/` prerendered |
| FE-1 | fixed | `formatDay`; caller's zone wins |
| FE-2 | fixed | `dueAt` end to end |
| FE-3 | fixed | Unit-tested; manual browser check pending |
| FE-4 | fixed | Names clipped visually, not hidden |
| FE-5 | fixed | Ink ≥4.5:1 |
| FE-6 | fixed | `--tl-muted` 74% |
| FE-7 | fixed | 44 px coarse-pointer targets |
| FE-8 | fixed | `var(--control-h)` |
| FE-9 | fixed | Catalogues translated (machine drafts to review) |
| FE-10 | fixed | `useDragStyle` |
| FE-11 | fixed | Coarse-pointer rules |
| FE-12 | fixed | Focus restored |
| CODE-1 | fixed | `check` includes typecheck; tsc 0 errors |
| CODE-2 | fixed | 503 "payment is safe" |
| CODE-3 | fixed | Rev bumped |
| CODE-4 | fixed | One `board-rev.ts` |
| CODE-5 | open | Deferred refactor (about 20 copies) |
| CODE-6 | fixed | Strict mask; managed part upstream |
| CODE-7 | fixed | Dead code removed |
| CODE-8 | fixed | Typed bodies and search |
| CODE-9 | fixed | Log + retry |
| CODE-10 | fixed | Key fallback |
| CODE-11 | fixed | Codenames pinned |
| CODE-12 | open | Deferred refactor (split files) |
| CODE-13 | fixed | Comments and docs corrected |
| CODE-14 | fixed | Fake timers and work counters |
| PRIV-1 | owner action | Draft pages live; counsel review + contact |
| PRIV-2 | fixed | One-click unsubscribe |
| PRIV-3 | fixed | Caps, suppression, fixed subjects; bounce webhook needs the owner's secret |
| PRIV-4 | fixed | `/account/export` |
| PRIV-5 | fixed | 7 FKs |
| PRIV-6 | fixed | Local images |
| PRIV-7 | fixed | Localised digest with links |
| PRIV-8 | owner action | Retention decisions; state them in `/privacy/` |
| PRIV-9 | partial | OFL shipped; `prisma` dependency and licence check not done |
| PRIV-10 | fixed | `peer: null` |
| LEAD-1 | fixed | Export in board settings |

### Remaining work, in priority order

1. ~~Commit the working tree~~ done (`1ff35c1`, `d9502b7`). The evidence `.sh` files were renamed `.sh.txt`, so store-check passes with them tracked.
2. ~~Merge template 0.10.28~~ done (`f1ec444`, plus `5ca5e28` for cross-spawn). Remaining: generate `prisma/demo-login.sql` (`npm run platform -- demo-login`) before a store submission, then review and merge `audit-project` into `main` and publish.
3. **Owner actions before launch:**
   - Create sandbox prices `pro-monthly` and `team-monthly` (REQ-8).
   - Have counsel review `/privacy/` and `/terms/`; add your identity and a contact address (PRIV-1).
   - Decide retention: whether card activity lives as long as the board, purge of archived workspaces, chat retention. Then state it in `/privacy/` (PRIV-8 / DATA-4).
   - Set up SPF, DKIM and DMARC for the `MAIL_FROM` domain in Resend.
   - Add a Resend webhook signing secret, so bounces and complaints suppress addresses (PRIV-3).
   - Point an uptime monitor at `/site-api/health` (OPS-4).
   - Approve dropping `workspaces.member_limit` (MAP-14).
   - Rehearse a rollback in the Preview before the first Publish (OPS-9).
4. **Manual browser checks in the Preview:**
   - keyboard drag and drop between lanes, including RTL (FE-3, steps in `fix-status/frontend.md`);
   - board in light and dark mode after the CSS loading change;
   - Lighthouse CLS and size on `/app/b/:id` (PERF-1);
   - `/` makes no third-party requests (PRIV-6);
   - `/thanks/` 503 page (CODE-2);
   - the export button on a large board (LEAD-1).
5. **Report upstream (managed core):**
   - PERF-3, session check on every poll;
   - MAP-18, payment event claim-first;
   - API-2, `PATCH /auth/me` NUL check;
   - MAP-15 / REQ-3, delete-account P0001 → 409;
   - CODE-6, `/admin/users` mask keeps the domain;
   - DATA-4, `audit_events` retention if the platform owns it.
6. **Small open partials:**
   - API-2: guard the `/memberships/:id/cancel` string id against NUL.
   - API-6: refuse non-object bodies in the remaining `objectOf(value) ?? {}` validators.
   - REQ-8: start grace only when the price is in the catalogue.
   - OPS-8: retry for `notifyWatchers` and `notifyEveryone`.
   - PRIV-9: move `prisma` to devDependencies if the platform Build allows it; add a licence allow-list script.
   - FE-9: native review of the machine-drafted strings.
   - PERF-1: make the `en` catalogue lazy, then re-measure.
   - PERF-2: split the card panel further.
7. **Cost:** OPS-5, one combined `/sync` poll and a slower chat pulse. This matters most once a workspace has about 100 active members.
8. **Deferred refactors, on purpose:**
   - **CODE-5:** one board-visibility SQL builder to replace about 20 copies.
   - **CODE-12:** split the 1,400–1,600-line route files and move shared helpers into a board-core module.

   These are pure refactors with no live defect behind them, except the Inbox role label in CODE-5. Doing them in a hurry risks a privacy regression, so they were left for a separate, well-tested change with a truth-table test against `resolveBoardRole`.
9. **Local gates the platform can't run in CI:** add a `migrate diff` empty check (DATA-5) and a migration BEGIN/COMMIT lint (DATA-8) to `npm run check`, or a pre-push hook.
