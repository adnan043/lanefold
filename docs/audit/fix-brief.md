# Fix brief (shared by every fix agent)

The owner asked to fix every audit finding. Findings live in `docs/audit/areas/*.md` (api, data, fe, ops, perf, priv, req, sec, code) and `docs/audit/system-map.md` §7 (MAP-*). Read the rows for YOUR ids in full (location, failure scenario, recommended fix, regression test) before editing.

## Rules (hard)

1. **Project rules first.** Read `AGENTS.md` and the `docs/agent/<topic>.md` for your work before editing (site-api, security, database, ui, background-jobs, performance, cache as relevant). Never edit `src/platform/**`, `docs/agent/**` or any file listed in `scripts/managed-files.json` (managed core). A finding inside managed code: work around it in our own code when the finding says so, otherwise record "upstream" in your status file.
2. **Edit ONLY the files your brief says you own.** Other agents are editing other files in the same working tree at the same time. Never revert, reformat or "clean up" a file you do not own. If a fix needs a change in a file you do not own, do your part, then record it under "Needs from others" in your status file (exact file, exact change).
3. **No commits, no pushes, no branch changes, no `npm install`.** Branch is `audit-project`; the lead commits at the end.
4. **Tests.** Every fix gets the regression test named in its finding (or a better one). Run ONLY the test files you touch or that cover your files: `npx vitest run <files>`. Integration tests: `TEST_DATABASE_URL=<your DB> npx vitest run tests/integration/<file>` — your DB is named in your brief; build the URL from `$(cat /tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/.dbbase)/<db>` and never print it. Never run the full integration suite. Never use `npm test` (it runs `prisma generate`; only the data agent may run `npx prisma generate`). Run `npx tsc --noEmit -p tsconfig.json` before you finish and fix errors in your files.
5. **Migrations: only the data agent writes them** (`prisma/migrations/`, `prisma/schema.prisma`, `tests/integration/support/harness.ts`). Others list needed schema changes under "Needs from others".
6. **Machine is shared** with 6 other agents and the owner's dev server on :4321 (do not stop it, do not start your own dev server). One heavy command at a time. Do not touch the owner's DB `lanefold`.
7. Keep fixes minimal and correct; match the surrounding code style; no new dependencies.
8. At the end, run the `docs/agent/review.md` review for what you touched (authorization first, then performance) and fix what it finds.

## Status file (required)

Write `docs/audit/fix-status/<your-agent>.md` with one row per finding id you own: `id | status (fixed / partial / not fixed / owner action / upstream) | files changed | test added (file:name) | note`. Then "Needs from others" and "Test runs" (command → pass/fail counts). Final message to the lead: that table only, plus "Needs from others".
