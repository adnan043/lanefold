-- More custom field types (docs/product/features/custom-field-types.md): multi-select, URL and person. Expand only:
-- two new nullable columns and one new table, nothing existing changes meaning, safe for the previous version of the code.
--   card_field_values.url_value    a URL field's link (http/https, at most 2048 characters; checked by the route)
--   card_field_values.person_id    a person field's user (gone with their account)
--   card_field_options             a multi-select field's chosen options, one row each (no Json, no array column)
BEGIN;

ALTER TABLE "custom_fields" DROP CONSTRAINT "custom_fields_type_check";
-- NOT VALID (no scan under this transaction's locks; new rows are checked): validated in 20261229140200.
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_type_check" CHECK ("type" IN ('text','number','date','checkbox','dropdown','multi','url','person')) NOT VALID;

ALTER TABLE "card_field_values" ADD COLUMN "url_value" VARCHAR(2048);
ALTER TABLE "card_field_values" ADD COLUMN "person_id" INTEGER;

-- The users -> card_field_values cascade (an account deleted): its index is built CONCURRENTLY in the next migration
-- (20261229140100_card_field_values_person_idx), alone, as card_field_values is a live table. The key is added NOT VALID
-- (instant: no scan of card_field_values while ADD COLUMN holds its lock; new writes are enforced) and validated in
-- 20261229140200, which takes only a SHARE UPDATE EXCLUSIVE lock.
ALTER TABLE "card_field_values" ADD CONSTRAINT "card_field_values_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

CREATE TABLE "card_field_options" (
    "card_id" INTEGER NOT NULL,
    "field_id" INTEGER NOT NULL,
    "option_id" INTEGER NOT NULL,
    "workspace_id" INTEGER NOT NULL,

    CONSTRAINT "card_field_options_pkey" PRIMARY KEY ("card_id","field_id","option_id")
);

-- The Table view's board-wide read (field_id, card_id); the option cascade (option_id). card_id leads the key.
CREATE INDEX "card_field_options_field_id_card_id_idx" ON "card_field_options"("field_id", "card_id");
CREATE INDEX "card_field_options_option_id_idx" ON "card_field_options"("option_id");

ALTER TABLE "card_field_options" ADD CONSTRAINT "card_field_options_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "card_field_options" ADD CONSTRAINT "card_field_options_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "custom_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "card_field_options" ADD CONSTRAINT "card_field_options_option_id_fkey" FOREIGN KEY ("option_id") REFERENCES "custom_field_options"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
