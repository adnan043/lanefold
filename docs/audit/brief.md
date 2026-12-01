# Audit brief (shared by every area reviewer)

Audit of Lanefold at commit `ba62768` (main, clean tree), 2026-11-30. Independent review: assume nothing works until proved.

## 1. Product in 15 lines

- **Lanefold** is a kanban app with built-in team chat (Trello alternative) for teams of up to ~100 members per workspace. One Astro + Hono app on ONE Cloudflare Worker, Postgres via Prisma 7, React SPA at `/app/*`, owner admin at `/dashboard/*`, backend only at `/site-api/*`.
- **Users:** anonymous visitors (marketing `/`, `/features/`, `/pricing/`, `/blog/`, public board links `/b/<token>/`), signed-up users who own or join **workspaces** (roles owner > admin > member > viewer), **board guests** (board-level members who are not workspace members), the **site owner/admins** (`/dashboard`: users, roles, billing mode, plan limits, all-workspace oversight).
- **What they do:** workspaces → boards → lanes → cards (labels, members, due dates, checklists, comments with @mentions, attachments via the platform file store, custom fields, recurring cards, templates, Flows automations), My Day, Inbox, notifications (in-app + opt-in email digest/notification emails through Resend with owner secret `RESEND_API_KEY`), chat (DM, group, channels, per-board chat, threads, reactions, pins, attachments), search, saved filters, Trello import, JSON/CSV export, public read-only share links, board access requests, board invites/invite links, workspace join links and email invites.
- **What is sold:** flat per-workspace plans (Free / Pro / Team) through the platform's payments (sandbox until the owner connects a live gateway; owner's own Stripe/PayPal/Ezypay supported by the managed core). `app_settings.billing_mode` = `PAID` (default) or `FREE_FOR_ALL`. Plan limits: members, file size, storage quota, flows. Over-limit workspaces get grace days then read-only.
- **Data held:** user accounts (email, name, scrypt hash, 2FA, sessions — managed core), workspace/board content (may be confidential business data), chat messages (private DMs), files, audit events, notification rows, invite emails (addresses of non-users), orders/memberships.
- **Real-time** is HTTP polling (board rev ~5 s, chat pulse ~2-3 s, bell ~30 s). No sockets.
- No privacy policy or terms page was found in `src/` (verify).

## 2. Top things that must never go wrong

1. A person sees or changes a workspace, board, card, file or chat they are not a member of (private board, another tenant, another user's Inbox, someone's DM) — including via search, notifications, exports, public links, card refs `#123`, copy/move across boards, or after being removed.
2. Account takeover or privilege escalation: a member makes themselves admin/owner, a guest gains workspace access, a user reaches `/dashboard` powers, an invite/join link is reused beyond its limits or by the wrong email.
3. A workspace's plan/billing goes wrong: paid for and not upgraded, upgraded without paying, downgraded while paid, double-charged, a refund/cancel not reflected, a mode switch deleting data, read-only lockout of a paying team.
4. Data loss or corruption: cards lost or mis-ordered by concurrent moves, account deletion orphaning or deleting shared work, workspace archive/transfer breaking ownership, migrations destructive on live data, chat messages duplicated or lost.
5. Email/privacy harm: emails of other people leaked (lists, search, errors, chat), mail sent to people who did not opt in or cannot unsubscribe, invite emails used to spam, tokens/passwords in logs or URLs.

## 3. Threat model

- **Assets:** account credentials and sessions; workspace content (boards/cards/comments/files/chat); email addresses; plan/billing state; share/invite/join tokens; owner secrets (`RESEND_API_KEY`, payment keys); the owner's platform quotas and bill (jobs, email sends, billed DB queries, storage).
- **Actors:** anonymous visitor; signed-in user with no relation to the target; viewer / member / admin / owner of a workspace; board guest; removed former member; holder of a leaked share/invite/join link; site admin; site owner ("View as admin" only — cannot be reproduced locally); attacker controlling a Trello export file or an uploaded file; compromised third party (Resend, payment webhook sender, platform API).
- **Entry points:** `/site-api/*` (≈200 Lanefold routes + ≈30 managed auth/admin routes), SSR pages (`/app/*` host, `/b/<token>/`, `/pricing/`, `/checkout/`, `/thanks/`, `/portal/*`, `/dashboard/*`, `/sitemap.xml`), prerendered pages, background job handlers (`src/server/background.ts`, `background.json`), payment hooks (`src/server/payments-hooks.ts`), file upload/complete/view, Trello import, outbound mail.
- **Trust boundaries:** browser ↔ Worker (CSRF, sameOrigin, cookies); Worker ↔ Postgres (every `where` must carry membership); Worker ↔ platform API (files, jobs, payments, mail relay); Worker ↔ Resend; job runner ↔ handlers (signed with `x-site-signature`); workspace ↔ workspace (tenancy); board-level overrides inside a workspace (private boards, guests).

## 4. Severity rubric (use exactly)

- **Critical:** exploitable now or certain to happen; data breach, account takeover, money lost or charged wrongly, data loss/corruption, or the core flow is down for everyone.
- **High:** likely under normal use or with low attacker effort; a core flow broken for a real group of users, a privacy/legal promise broken, silent loss of messages/jobs, or the release gate (build/tests/typecheck) red.
- **Medium:** real defect with a workaround, limited blast radius, or needs unusual conditions.
- **Low:** hardening, polish, maintainability, minor a11y.
Rate on likelihood × impact.

## 5. Evidence rules

- Every finding: **location** (file:line, or METHOD + URL), **how verified** (ran it / reproduced live / test written / code trace), a **concrete failure scenario** with inputs and the observed result, and **impact** on users, money, data or the business.
- Label each **Confirmed** (reproduced), **Likely** (code trace, not reproduced — say why) or **Suspected**.
- No generic advice. No "consider adding…" without a concrete defect behind it.
- If a check cannot be run, say exactly what is missing and what it would take. Never guess a result.
- Save proof scripts, request logs and measurements under `docs/audit/evidence/<area>/` (no secrets, no real emails) so every Critical/High can be re-run. Scripts must run against the local audit servers with the helpers below.
- Secrets and personal data: never print a value; report the location only.
- The project's own rules are the definition of "correct": `AGENTS.md`, `docs/agent/*.md`, `docs/product/SPEC.md` (+ `HANDOFF.md` wins over SPEC, AGENTS.md wins over both). A breach of these rules is a finding. Prior internal reviews live in `docs/product/reviews/` and `docs/product/review-*.md`: do not trust their "fixed" claims, re-prove.
- `src/platform/**` is the MANAGED core (vendor code, upgraded by the platform). Report defects there too, but mark them "managed core — report upstream, do not edit".

## 6. Ground rules (hard)

- **Read-only on the project.** Never edit, create or delete files in the repository except under `docs/audit/` (your area file and evidence). No commits, pushes, deploys. No `npm install` in the project folder.
- Never touch the user's dev server (`localhost:4321`) or the user's dev database (`lanefold` on port 5480). Never production.
- **Use only the audit environment below.** Do not start your own dev server unless your brief says so. Kill anything you start; delete temp files you make outside `docs/audit/`.
- No emails/SMS/payments to real people. Use addresses `@audit.example.com` only. The audit servers run with no Site Key and no `RESEND_API_KEY`, so mail is not relayed — do not add one.
- Machine is shared (12 CPUs, ~14 GB free). One heavy command at a time per agent. Bound every command (no `find /`, no grep over `node_modules`).

## 7. Audit environment

Scratch root `S=/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad`

| What | Where |
| --- | --- |
| Clean copy of the repo at `ba62768` (npm ci done, `prisma generate` + `astro sync` done) | `$S/repo` (read code here or in the project; same content) |
| **Functional server** (astro dev, workerd) | `http://localhost:4399`, DB `audit_live`, log `$S/audit-server.log` |
| **Attack server** (for security / API fuzz / race / rate-limit tests) | `http://localhost:4398`, DB `audit_attack`, log `$S/attack-server.log` |
| Postgres (Docker container `lanefold-pg`) | `docker exec lanefold-pg psql -U postgres -d audit_live` (or `audit_attack`) — never `-d lanefold` |
| Create a verified user | `cd $S/tools && AUDIT_DB=audit_live node --import $S/repo/tests/load/lib/ts-hook.mjs mkuser.mjs <name>@audit.example.com [Name] [admin]` → prints user id; password `Audit-Only-2026!x`; `admin` gives the site `admin` role |
| API client with cookie jar + CSRF | `import {Client} from '$S/tools/client.mjs'`; `AUDIT_BASE=http://localhost:4398` env selects the attack server; `await new Client().signIn(email)`; `c.req(method, path, body, {headers, raw})` → `{status,json,text,headers}` (path without `/site-api` prefix is prefixed automatically) |
| Headless browser | `/usr/bin/google-chrome` or `/usr/bin/chromium`; Playwright core at `~/.npm/_npx/6bcb61ec6d5aea22/node_modules/playwright-core` (use `executablePath: '/usr/bin/google-chrome'`) |
| Sign-up / email codes (no Site Key locally) | printed in the server log (`code: NNNNNN`) |

- Sign-up via the API is rate limited (5/IP/hour): create users with `mkuser.mjs` instead. Prefix your users with your area (`sec-alice@audit.example.com`).
- Rate limits key on the `cf-connecting-ip` header; locally the client sets it. When you test lockouts, send your own unique `cf-connecting-ip` so you do not lock out other reviewers (and note that in production Cloudflare sets this header, so spoofing it locally is NOT a finding).
- The site **owner** comes only from the platform's "View as admin"; it cannot be reproduced locally. Site admin: `mkuser.mjs … admin`.
- Integration tests are being run separately by the lead (DB `audit_itest`); do not run the full suite. You may run single unit test files with `cd $S/repo && npx vitest run <file>`.

## 8. Output format (your area file `docs/audit/areas/<area>.md`)

1. A findings table, one row per finding, with EVERY column:
   `id` (`<AREA>-<n>`, e.g. `SEC-3`) | `severity` | `title` | `location` | `evidence + label` (Confirmed/Likely/Suspected, how verified, evidence file path) | `failure scenario` (inputs → observed result) | `impact` | `recommended fix` (specific) | `regression test to add` | `effort` (S < 2 h, M < 1 day, L > 1 day)
2. "Checked and OK": what you exercised that held up (one line each), so coverage can be counted.
3. "Not checked": what and why, and what it would take.
4. For your part of the system map (endpoints / transitions you covered), a list.

Final message back to the lead: the findings table only (plus a one-line count), not your working notes.
