-- The programme roster is annual company membership, not the current product assessment.
CREATE TABLE agar_program_participant (
  program_year smallint NOT NULL,
  profile_id uuid NOT NULL REFERENCES manufacturer_profile(id) ON DELETE RESTRICT,
  tier_at_entry smallint NOT NULL DEFAULT 3,
  status text NOT NULL,
  source_reference text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agar_program_participant_pk PRIMARY KEY (program_year, profile_id),
  CONSTRAINT agar_program_year_ck CHECK (program_year BETWEEN 2000 AND 9999),
  CONSTRAINT agar_program_entry_tier_ck CHECK (tier_at_entry = 3),
  CONSTRAINT agar_program_status_ck CHECK (status IN ('under_assessment','recommendations_issued','in_implementation','ceased'))
);
