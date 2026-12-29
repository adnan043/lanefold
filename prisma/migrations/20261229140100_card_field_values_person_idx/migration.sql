-- card_field_values(person_id): the users -> card_field_values cascade when an account is deleted (custom-field-types.md).
-- The column is new and empty until people set person fields. CONCURRENTLY, alone in its migration (docs/agent/database.md › Indexes).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "card_field_values_person_id_idx" ON "card_field_values"("person_id");
