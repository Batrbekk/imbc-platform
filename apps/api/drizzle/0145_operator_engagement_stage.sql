-- OP-03, OPR-19/20: legacy positive marks do not prove a vendor listing, trial order or contract.
-- Keep the historical boolean (including for public counts) and record the precise stage on new writes.
ALTER TABLE operator_relation_entries ADD COLUMN engagement_stage text,
  ADD CONSTRAINT operator_engagement_stage_ck CHECK (
    engagement_stage IS NULL OR (kind = 'cooperation' AND
    engagement_stage IN ('none','avl','trial_orders','contract') AND cooperation_value = (engagement_stage <> 'none'))
  );
