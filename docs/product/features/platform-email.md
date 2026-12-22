# Platform email (roadmap item 1)

Branch `feat/platform-email`. Decisions settled in the grilling of 2026-12-22 (Q1 to Q5, all answered "yes").

## What
Every email the app sends goes through the platform's `sendEmail()` (`src/platform/email.ts`, `docs/agent/email.md`),
from the owner's own domain, with no keys to add. The app's own Resend path is removed.

| Email | Today | After |
|---|---|---|
| Invite to a workspace or board | the app emails the typed address (Resend) | **the app no longer emails it** (Q1). The dialog offers **Copy link** and **Open in my email app** (a `mailto:` with the address, subject and message filled in, sent from the inviter's own mailbox) |
| Board access approved | Resend, to the requester's own account address | `sendEmail()`, transactional |
| Notification emails (opt-in, Settings) | Resend + our unsubscribe link and `List-Unsubscribe` headers | `sendEmail()`, transactional (Q2); the footer link becomes **Change email settings** → `/app/settings/notifications` |
| Morning digest (opt-in, Settings) | same as above | same as above |

## What not
- No marketing stream, no newsletter, no postal-address setup (Q2).
- No app-sent invite to a typed address, in any form: the platform forbids it (`email.md` "Who you may email").
- No own unsubscribe link or headers (`email.md` "Never"); turning an email off is the Settings screen.
- No new owner secret. No reading back delivery status (`emailStatus()`); the owner sees each email on the app's Plugins → Email view.
- Tables are not dropped: `email_suppressions` and the `workspace_invites.email_*` columns stay, unused (Q4, D10).

## Removed (Q3: the Resend keys were never added on the live site, so no sent email holds an old link)
- `src/server/mail/send.ts`, `src/server/mail/unsubscribe.ts`, `src/server/routes/resend-webhook.ts`,
  `src/server/routes/email-unsubscribe.ts`, the `/account/unsubscribe/` page (`src/lib/unsubscribe-link.ts`),
  `src/server/jobs/invite-email.ts` and its `invite-emails` list in `background.json`, `src/server/invite-caps.ts`.
- Invite "send email" and "resend email": the `sendEmail` field, `emailStatus` / `emailResendable` in the invite list,
  `POST …/invites/:id/resend-email`, `resend-email-modal.tsx`, the email preview and status notices in the dialog.
- Reads and writes of `email_suppressions` (`src/server/email-suppression.ts` is deleted). The email key
  (`src/server/email-key.ts`) stays: the restore ledger still uses it.
- The invite EMAIL caps (per hour, per recipient, per inviter per day, `emailLimited`, `inviteCapFor`,
  `lockInviteEmail`) and the "confirm your email before sending invite emails" check: they guarded the app's own
  sender, which no longer sends invites. The invite creation cap (30 an hour per workspace) and the board invite
  lookup cap stay.
- The `RESEND_API_KEY`, `MAIL_FROM`, `RESEND_WEBHOOK_SECRET` lines in `owner-actions.md`, `RUNBOOK.md` and the privacy page.

## Invites (Q1)
- `POST /workspaces/:id/invites` and the board guest invite keep `email?`: it still binds the link to that address
  (`email_hash`). `sendEmail` is no longer read (an old client sending it is ignored).
- The answer adds `message: {subject, text}`, the existing invite template rendered in the workspace's language (as
  the email was) with the link. It is shown once, like the token, and never stored or logged.
- The dialog, after creating: the link with **Copy link**, and **Open in my email app**:
  `mailto:<address>?subject=…&body=…` (each part `encodeURIComponent`-ed; no address → `mailto:?subject=…`). The
  address never leaves the inviter's browser again.

## Sending (access approved, notifications, digest)
- One helper `src/server/mail/deliver.ts` wraps `sendEmail()` for our jobs: `stream: 'transactional'`, `html` + `text`,
  a `tags` label, an `idempotencyKey` from our own ids (the keys the jobs build today), never an address in
  `metadata`, `tags`, a log line or the key.
- What a job does with each answer:

| Answer | Job does |
|---|---|
| `ok` | marks its row sent (as today); clears the owner notice |
| `try_later` | throws, so the platform retries with the same key |
| `daily_limit` | stops without retry; the next scheduled run sends what is missing |
| `not_set_up`, `no_emails`, `domain_not_verified`, `paused`, `trial_recipient` | saves the owner notice; no retry (`DontRetry`) |
| `invalid`, `conflict`, anything else | a log line with the problem code only; no retry |

- Every send stays in a background job, never in a request; a failed email never fails anyone's action.
- The Preview and local development answer `ok` with `test: true`; the jobs behave the same either way.

## Owner notice (Q5)
- Two columns on the existing single-row `app_settings` (migration `20261222090000_email_health`), instead of a new
  table: `email_problem varchar(32) null`, `email_problem_at timestamptz`. `EmailHealth` writes once per job run: a
  problem only when it differs from the saved one; a run in which an email went clears it with one conditional
  `UPDATE … WHERE email_problem IS NOT NULL`. `daily_limit` is not the owner's to fix: no notice.
- `GET /site-api/email/setup` (the route the old "bounce handling" notice used), `site:maintenance:manage`: `{problem, at}`.
- The `/dashboard` overview shows a one-line warning while a problem is saved, in plain words with where to fix it
  (for example "Email isn't set up: add a sender on this app's Plugins tab"). Never the platform's code or message.

## In the app
- Settings → Notifications: the switches are always usable; the "email is not set up" hints go.
- Every email footer: **Privacy policy**, and on notification and digest emails **Change email settings**.

## Plan gating
Every plan, Free included (D6).

## Languages
New and changed strings ("Open in my email app", "Change email settings", the dialog copy) in all 20 catalogs and
email footers; non-English marked `needsReview`. The dashboard notice is English, like the rest of `/dashboard`.

## Edge cases
- Free trial: the platform emails only the account's own team (`trial_recipient`); the notice tells the owner that
  emails to everyone else start once the plan is active.
- A person who switched notification emails on before this change keeps them on.
- A very long invite message would make a `mailto:` too long for some mail apps: the message is the short template (link + one line).
- The demo admin: no new write route (the notice is written by jobs only); invite creation already refuses it.

## Tests
- Pure: the problem → action mapping; the `mailto:` builder (encoding, no address, line breaks).
- Integration (`tests/integration/email-setup.test.ts`): the invite answers have `message` and no `emailStatus`, and
  keep no email state; the resend route answers 404; another user gets 404; `GET /email/setup` gives 401 / 403 to
  anyone but a site owner and never passes through a value the screen cannot explain.
- Jobs (`tests/notification-email-job.test.ts`, `tests/platform-email.test.ts`, `server-wave2` OPS-6): a `not_set_up`
  answer gives the claim back, saves the notice and does not throw; an `ok` clears it; busy retries with the same key.
