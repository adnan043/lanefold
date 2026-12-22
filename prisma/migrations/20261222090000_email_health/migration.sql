-- Roadmap item 1 (platform email, docs/product/features/platform-email.md). Expand only: nothing existing changes meaning.
--   app_settings.email_problem     the last reason the platform's email refused one of the app's emails (`not_set_up`,
--                                  `no_emails`, `domain_not_verified`, `paused`, `trial_recipient`), for the owner's
--                                  notice on the /dashboard overview; null once an email goes again. Never an address.
--   app_settings.email_problem_at  when that problem was first seen.
BEGIN;

ALTER TABLE "app_settings" ADD COLUMN "email_problem" VARCHAR(32);
ALTER TABLE "app_settings" ADD COLUMN "email_problem_at" TIMESTAMPTZ(3);

COMMIT;
