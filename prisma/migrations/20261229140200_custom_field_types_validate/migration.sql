-- Validate what 20261229140000_custom_field_types added NOT VALID (custom-field-types.md). VALIDATE CONSTRAINT takes a
-- SHARE UPDATE EXCLUSIVE lock: reads and writes of the table go on while it checks the existing rows (all NULL person_id,
-- so nothing can fail).
BEGIN;

ALTER TABLE "custom_fields" VALIDATE CONSTRAINT "custom_fields_type_check";
ALTER TABLE "card_field_values" VALIDATE CONSTRAINT "card_field_values_person_id_fkey";

COMMIT;
