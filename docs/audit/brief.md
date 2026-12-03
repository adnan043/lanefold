# Audit brief, 2026-12-03 (shared by every area reviewer)

Second full audit of Lanefold, at commit `5fde51e` (main, clean tree). The first audit ran 2026-11-30 at `ba62768`;
its fixes were merged in PR #45. Independent review: assume nothing works until you have proved it, **including every
"fixed" claim from the first audit**.

## 1. Product in 15 lines

- **Lanefold** is a kanban app with built-in team chat (a Trello alternative) for teams of up to ~100 members per
  workspace. One Astro + Hono app on ONE Cloudflare Worker, Postgres via Prisma 7, React SPA at `/app/*`, the owner's
  admin at `/dashboard/*`, the backend only at `/site-api/*`. Pre-launch: nothing is published yet.
- **Users:** anonymous visitors (marketing `/`, `/features/`, `/pricing/`, `/blog/`, `/privacy/`, `/terms/`, public
  board links `/b/<token>/`), signed-up users who own or join **workspaces** (roles owner > admin > member > viewer),
  **board guests** (board members who are not workspace members), the **site owner/admins** (`/dashboard`: users,
  roles, billing mode, plan limits, all-workspace oversight).
- **What they do:** workspaces → boards → lanes → cards (labels, members, due dates, checklists, comments with
  @mentions, attachments via the platform file store, recurring cards, templates, Flows automations), My Day,
  notifications (in-app + opt-in email through Resend, owner secret `RESEND_API_KEY`), chat (DM, group, channels,
  per-board chat, threads, reactions, pins, attachments), search, saved filters, Trello import, JSON/CSV export,
  account export, public read-only share links, board access requests, board invites, workspace join links and
  email invites, one-click email unsubscribe, a Resend bounce/complaint webhook feeding an email suppression list.
- **What is sold:** flat per-workspace plans (Free / Pro / Team) through the platform's payments (sandbox until the
  owner connects a gateway). `app_settings.billing_mode` = `PAID` (default) or `FREE_FOR_ALL`. Plan limits: members,
  file size, flows. Over-limit workspaces get grace days then read-only.
- **Data held:** accounts (email, name, scrypt hash, 2FA, sessions: managed core), workspace/board content
  (confidential business data), chat (private DMs), files, audit events, notifications, invite emails (addresses of
  non-users), email suppression list, orders/memberships.
- **Real-time** is HTTP polling (board rev ~5 s, chat pulse ~2-3 s, bell ~30 s). No sockets.
- **Removed since the first audit:** table view, timeline, swimlanes, custom-field columns, the setup checklist, the
  export menu (files deleted). Check whether SPEC/marketing/help still promise them.
- **New since the first audit:** `/privacy/`, `/terms/`, `/account/unsubscribe/`, `GET /account/export`,
  `GET|POST /email/unsubscribe`, `POST /email/resend-webhook`, `POST /workspaces/:id/billing/end-now`, the email
  suppression list, solo-workspace account deletion, board-rev changes, invite caps, workspace cap, soft limits,
  scheduled reminders (5-minute schedule). Diff: `git diff ba62768 5fde51e`.

## 1a. Known context (from the owner, 2026-12-03)

- **Target load: 20,000 people at the same time** ("deep context: 20000 jon eksathe load test"). Read as 20,000
  concurrent signed-in app users (worst case: every one polling board/chat/bell), plus public-page visitors. Every
  area rates capacity risks against this number. A real 20,000-user run cannot happen on this laptop and must never
  hit the live site without the owner's approval: measure locally, then project to 20,000 with every number labelled
  **measured** or **projected**, and name what breaks first.

## 2. Top things that must never go wrong

1. A person sees or changes a workspace, board, card, file or chat they are not a member of (private board, another
   tenant, another user's DM), including through search, notifications, exports (board AND account export), public
   links, card refs `#123`, copy/move across boards, or after being removed.
2. Account takeover or privilege escalation: a member makes themselves admin/owner, a guest gains workspace access, a
   user reaches `/dashboard` powers, an invite/join link is reused beyond its limits or by the wrong email.
3. Billing goes wrong: paid and not upgraded, upgraded without paying, downgraded while paid, double-charged, a
   cancel/end-now not reflected or misused by a non-owner, a mode switch deleting data, read-only lockout of a paying team.
4. Data loss or corruption: cards lost or mis-ordered by concurrent moves, account deletion orphaning or deleting
   shared work, archive/transfer breaking ownership, a destructive migration, chat messages duplicated or lost.
5. Email/privacy harm: other people's emails leaked, mail to people who opted out or are suppressed, unsubscribe links
   forgeable or broken, a forged bounce/complaint webhook suppressing someone, tokens in logs or URLs.

## 3. Threat model

- **Assets:** credentials and sessions; workspace content; email addresses; plan/billing state;
  share/invite/join/unsubscribe tokens; owner secrets (`RESEND_API_KEY`, the Resend webhook signing secret, payment
  keys); the owner's platform quotas and bill (jobs, email sends, billed DB queries, storage).
- **Actors:** anonymous visitor; signed-in stranger; viewer / member / admin / owner of a workspace; board guest;
  removed former member; holder of a leaked share/invite/join/unsubscribe link; site admin; site owner ("View as
  admin" only, cannot be reproduced locally); attacker controlling a Trello export or an uploaded file; a forged
  webhook sender (Resend, payments); a compromised third party.
- **Entry points:** `/site-api/*` (216 literal routes in site + managed code, list in
  `docs/audit/evidence/2026-12-03/system-map/endpoints-now.tsv`), SSR pages (`/app/*`, `/b/<token>/`, `/pricing/`,
  `/checkout/`, `/thanks/`, `/portal/*`, `/dashboard/*`, `/account/unsubscribe/`, `/sitemap.xml`), prerendered
  pages, job handlers (`src/server/background.ts`, `background.json`: 15 lists, 10 schedules), payment hooks
  (`src/server/payments-hooks.ts`), file upload/complete/view, Trello import, outbound mail, inbound Resend webhook.
- **Trust boundaries:** browser ↔ Worker (CSRF, sameOrigin, cookies); Worker ↔ Postgres (every `where` carries
  membership); Worker ↔ platform API (files, jobs, payments, mail relay); Worker ↔ Resend (out and in);
  job runner ↔ handlers (signed); workspace ↔ workspace; board-level overrides (private boards, guests).

## 4. Severity rubric (use exactly)

- **Critical:** exploitable now or certain to happen; data breach, account takeover, money lost or charged wrongly,
  data loss/corruption, or the core flow is down for everyone.
- **High:** likely under normal use or with low attacker effort; a core flow broken for a real group of users, a
  privacy/legal promise broken, silent loss of messages/jobs, or the release gate (build/tests/typecheck) red.
- **Medium:** real defect with a workaround, limited blast radius, or needs unusual conditions.
- **Low:** hardening, polish, maintainability, minor a11y.

Rate on likelihood × impact.

## 5. Evidence rules

- Every finding: **location** (file:line, or METHOD + URL), **how verified** (ran it / reproduced live / test written /
  code trace), a **concrete failure scenario** with inputs and the observed result, and **impact**.
- Label each **Confirmed** (reproduced), **Likely** (code trace, not reproduced: say why) or **Suspected**.
- No generic advice, no "consider adding…" without a concrete defect behind it.
- If a check cannot be run, say exactly what is missing and what it would take. Never guess a result.
- Save proof scripts, request logs and measurements under `docs/audit/evidence/2026-12-03/<area>/` (no secrets, no
  real emails, no absolute scratch paths in committed files: write `<scratch>`), so every Critical/High can be re-run.
- The project's own rules define "correct": `AGENTS.md`, `docs/agent/*.md`, `docs/product/SPEC.md` (`HANDOFF.md` wins
  over SPEC, AGENTS.md wins over both). A breach of these rules is a finding.
- `src/platform/**` is the MANAGED core: report defects there as "managed core: report upstream, do not edit".
- **The first audit:** its area reports, findings (`findings.json`, 108 findings with `status` and `fixNote`) and fix
  notes are copied to `<scratch>/prior/` (`areas/`, `fix-status/`, `findings.json`, `AUDIT-REPORT.md`,
  `system-map.md`). For every prior finding in YOUR area marked fixed: re-prove it (live where possible) and list it
  under "Prior findings re-checked" as `held` / `regressed` (a regression is a new finding with its own id) /
  `not re-checkable` (why). Prior findings still open stay open: cite their old id, do not re-report them as new
  unless the severity or facts changed.

## 6. Ground rules (hard)

- **Read-only on the project.** Never edit, create or delete files in the repository except your area file
  `docs/audit/areas/<area>.md` (overwrite the old one) and files under `docs/audit/evidence/2026-12-03/<area>/`.
  No commits, pushes, deploys. No `npm install` in the project folder.
- Never touch the user's dev server (`localhost:4321`) or the user's dev database (`lanefold` on port 5480). Never
  production. Never the database `audit_itest` (the lead's integration run).
- Use only the audit environment below. Do not start a dev server unless your brief says so. Kill anything you start
  (by PID, never `pkill -f`); delete temp files you make outside `docs/audit/`.
- No emails/SMS/payments to real people. Addresses `@audit.example.com` only. The audit servers have no Site Key and no
  `RESEND_API_KEY`: mail is not relayed. Do not add one.
- Shared machine (12 CPUs, ~13 GB available, other reviewers running): one heavy command at a time, bound every
  command (no `find /`, no grep over `node_modules`).

## 7. Audit environment

Scratch root `S=/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/e0aa8810-12b4-42c8-90fd-f1a3630dffeb/scratchpad`

| What | Where |
| --- | --- |
| Clean copy of the repo at `5fde51e` (npm ci, `prisma generate`, `astro sync` done) | `$S/repo` (read code here or in the project; same content). `@vitest/coverage-v8` added there only |
| **Functional server** (astro dev, workerd) | `http://localhost:4399`, DB `audit_live`, log `$S/audit-server.log` |
| **Attack server** (security, API fuzz, races, rate limits) | `http://localhost:4398`, DB `audit_attack`, log `$S/attack-server.log` (copy at `$S/repo-attack`) |
| Postgres (Docker `lanefold-pg`, port 5480) | `docker exec lanefold-pg psql -U "$(cat $S/pguser)" -d audit_live` (or `audit_attack`). Never `-d lanefold`, never `audit_itest` |
| Create a verified user | `cd $S/tools && AUDIT_DB=audit_live node --import $S/repo/tests/load/lib/ts-hook.mjs mkuser.mjs <area>-<name>@audit.example.com [Name] [admin]` → prints user id; password `Audit-Only-2026!x`; `admin` adds the site `admin` role |
| API client (cookie jar, CSRF, Origin, its own random `cf-connecting-ip`) | `import {Client} from '$S/tools/client.mjs'`; `AUDIT_BASE=http://localhost:4398` selects the attack server (or `new Client({base})`); `await new Client().signIn(email)`; `c.req(method, path, body, {headers, raw})` → `{status,json,text,headers}`; paths without `/site-api` get it prefixed |
| Headless browser | `/usr/bin/google-chrome`; Playwright core at `~/.npm/_npx/6bcb61ec6d5aea22/node_modules/playwright-core` (`executablePath: '/usr/bin/google-chrome'`) |
| Sign-up / email codes (no Site Key) | printed in the server log (`code: NNNNNN`) |
| Baseline results already run by the lead | `docs/audit/evidence/2026-12-03/baseline/` (typecheck, unit tests, build, npm audit, outdated, platform check/jobs, store-check) |

- Sign-up via the API is rate limited (5/IP/hour): create users with `mkuser.mjs`. Prefix users with your area
  (`sec-alice@audit.example.com`) so reviewers do not collide.
- Rate limits key on `cf-connecting-ip`; the client sends a random one per instance. Testing lockouts, use your own IP
  value. In production Cloudflare sets this header, so spoofing it locally is NOT a finding.
- The site owner comes only from the platform's "View as admin": not reproducible locally. Site admin: `mkuser … admin`.
- Do not run the full test suite (the lead runs it). Single test files are fine: `cd $S/repo && npx vitest run <file>`
  (integration files need `TEST_DATABASE_URL`; do not point it at any shared audit DB: create your own
  `audit_<area>_t` database with `docker exec lanefold-pg psql -U "$(cat $S/pguser)" -d postgres -c 'CREATE DATABASE …'`,
  `DATABASE_URL=$(cat $S/pgbase)/<db> npx prisma migrate deploy` from `$S/repo`, and drop it when done).

## 8. Output format (your area file `docs/audit/areas/<area>.md`)

1. Findings table, one row per finding, EVERY column:
   `id` (`<AREA>-<n>`, numbering starts at 1 for this audit; e.g. `SEC-3`) | `severity` | `title` | `location` |
   `evidence + label` (Confirmed/Likely/Suspected, how verified, evidence file path) | `failure scenario` (inputs →
   observed result) | `impact` | `recommended fix` (specific) | `regression test to add` | `effort` (S < 2 h, M < 1 day,
   L > 1 day) | `prior id` (if it continues or regresses a first-audit finding, else `—`)
2. "Prior findings re-checked": id → held / regressed / not re-checkable, one line each.
3. "Checked and OK": what you exercised that held up (one line each), so coverage can be counted.
4. "Not checked": what and why, and what it would take.
5. Your part of the system map: the endpoints / transitions / tables you covered.

Final message back to the lead: the findings table (all columns, compact) plus a one-line count, the prior re-check
summary line, and any lead you could not finish that another area should pick up. Not your working notes.
