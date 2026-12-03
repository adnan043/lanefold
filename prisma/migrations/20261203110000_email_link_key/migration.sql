-- OPS-3: the key for email-suppression hashes and email unsubscribe links, kept in the Site Database instead of
-- being derived from JWT_SECRET (rotating that secret emptied the suppression list and broke every sent link).
-- One row per named key, made on first use by the app (src/server/email-key.ts, insert-if-absent, so two isolates
-- agree). Never sent to the browser or logged.
BEGIN;

CREATE TABLE "app_secrets" (
    "name" VARCHAR(40) NOT NULL,
    "value" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_secrets_pkey" PRIMARY KEY ("name")
);

COMMIT;
