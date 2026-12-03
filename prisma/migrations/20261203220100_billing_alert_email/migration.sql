-- Audit 2026-12-03, Wave 1 follow-up of REQ-8. Expand only: nothing existing changes meaning.
--   app_settings.alert_email   the address the site's owners saved on /dashboard Billing for billing alerts (the
--                              owner's own sign-in has no address by design). Never cached, never logged.
--   billing_alerts.emailed_at  when the alert's email was accepted by the platform (null: not sent, or no address).
--   billing_alerts.email_problem  why the email did not go, in the platform's words (`not_set_up`, `no_emails`, …),
--                              for the Billing screen; cleared once it goes.
BEGIN;

ALTER TABLE "app_settings" ADD COLUMN "alert_email" VARCHAR(254);
ALTER TABLE "billing_alerts" ADD COLUMN "emailed_at" TIMESTAMPTZ(3);
ALTER TABLE "billing_alerts" ADD COLUMN "email_problem" VARCHAR(32);

COMMIT;
