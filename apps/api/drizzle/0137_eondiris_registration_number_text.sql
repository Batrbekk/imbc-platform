-- Owner rule 07.12.2026 (MAN-25, EXT-02): the first registry-front walk (06.12.2026) quarantined 339 BINs on
-- registration_number/identifier_format: registry entry numbers are not digits only. A registration number is now
-- Latin and Cyrillic letters (Kazakh included), digits, `-./№` and inner spaces; the application also trims,
-- collapses inner whitespace and limits it to 64 characters.
-- Expand (NFR-06): the new checks are strictly weaker than '^[0-9]+$', so every stored row and every row the
-- previous application version writes still satisfies them. Dropped and re-added in one statement per table.
ALTER TABLE "e_ondiris_record" DROP CONSTRAINT IF EXISTS "e_ondiris_record_registration_ck",
  ADD CONSTRAINT "e_ondiris_record_registration_ck"
  CHECK ("registration_number" ~ '^[-A-Za-z0-9Ѐ-ӿ./№ ]+$');--> statement-breakpoint
ALTER TABLE "main_site_source_binding" DROP CONSTRAINT IF EXISTS "main_site_source_binding_registration_ck",
  ADD CONSTRAINT "main_site_source_binding_registration_ck"
  CHECK ("registration_number" ~ '^[-A-Za-z0-9Ѐ-ӿ./№ ]+$');
