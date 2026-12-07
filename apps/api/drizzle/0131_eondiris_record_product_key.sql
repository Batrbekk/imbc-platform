-- Owner decision 06.12.2026 (EXT-02, MAN-25): registry-front returns several products under one registration
-- number (an example company: 91 rows, 18 numbers). The record inside a BIN is registration number + TN VED +
-- product name (MAN-25 "same product" = same name and TN VED); the barcode is not stored in any form (DBML v1.4).
-- Expand (NFR-06): the new current-record index is strictly weaker than the old one, so the previous
-- application version (one current record per registration) never violates it. The old index goes in the same
-- migration, otherwise a second current product under one registration cannot be inserted.
-- NULL TN VED / name compare equal through coalesce (parsing turns '' into NULL, so '' is never a stored value).
CREATE UNIQUE INDEX IF NOT EXISTS "e_ondiris_record_current_product_uq" ON "e_ondiris_record" USING btree
  ("bin","registration_number",coalesce("tn_ved_code", ''),coalesce("product_name", '')) WHERE "e_ondiris_record"."is_current";--> statement-breakpoint
DROP INDEX IF EXISTS "e_ondiris_record_current_uq";
