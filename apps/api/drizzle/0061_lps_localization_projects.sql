-- Extend the existing LPS register. The lps_status dictionary already carries the design's stage codes.
-- A blank classification is unknown; the prototype's demonstration values are never imported here.
ALTER TABLE lps_entry
  ADD COLUMN localization_potential text,
  ADD COLUMN manufacturer_profile_id uuid
    CONSTRAINT lps_entry_manufacturer_profile_fk REFERENCES manufacturer_profile(id) ON DELETE SET NULL,
  ADD CONSTRAINT lps_entry_potential_ck CHECK (localization_potential IN ('high', 'medium', 'low'));
--> statement-breakpoint
CREATE INDEX lps_entry_localization_potential_idx ON lps_entry(status_id, localization_potential) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX lps_entry_manufacturer_profile_idx ON lps_entry(manufacturer_profile_id) WHERE manufacturer_profile_id IS NOT NULL;
