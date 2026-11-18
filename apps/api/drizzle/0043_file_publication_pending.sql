-- Publication recovery follows durable changes to exact file pins instead of rescanning every profile.
CREATE TABLE file_publication_refresh_pending (
  profile_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recheck_survey boolean NOT NULL,
  CONSTRAINT file_publication_refresh_profile_org_fk FOREIGN KEY (profile_id, organization_id)
    REFERENCES manufacturer_profile(id, organization_id) ON DELETE CASCADE
);
-- Storage evidence for the exact survey pin. Old intervals can bridge two overlapping reports
-- even when the first one is unavailable by the time a late worker observes their publication.
-- Deliberately no file FK: this technical ledger must not become a file/purge business owner.
-- The owner trigger closes windows, and removes them only when the guarded version is deleted.
CREATE TABLE file_survey_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_version_id uuid NOT NULL,
  available_from timestamptz NOT NULL,
  unavailable_at timestamptz,
  CONSTRAINT file_survey_availability_time_ck CHECK (unavailable_at IS NULL OR unavailable_at>=available_from)
);
CREATE UNIQUE INDEX file_survey_availability_open_uq ON file_survey_availability(file_version_id) WHERE unavailable_at IS NULL;
CREATE INDEX file_survey_availability_history_idx ON file_survey_availability(file_version_id,available_from);
-- The old schema had no continuity evidence. Begin the interval at the first recorded
-- observation instead of assuming an old verification timestamp proves no intervening outage.
INSERT INTO file_survey_availability(file_version_id,available_from)
SELECT v.id,statement_timestamp()
FROM file_version v JOIN file_object f ON f.id=v.file_object_id
WHERE f.purpose='site_survey_report' AND f.data_class='c_imbc'
  AND f.purge_requested_at IS NULL AND v.storage_verified_at IS NOT NULL;
CREATE INDEX survey_record_report_pin_idx ON site_survey_record(file_object_id, file_version_id);
CREATE INDEX revision_file_version_file_pin_idx ON revision_file_version(file_object_id, file_version_id);
--> statement-breakpoint
CREATE FUNCTION file_publication_affected_profiles(target_file uuid, target_version uuid, target_org uuid)
RETURNS TABLE(profile_id uuid, organization_id uuid, recheck_survey boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  WITH pins AS (
    -- A version update has already established that its object is not purged. For an object
    -- transition, only the object's storage-verified versions cross the availability boundary.
    SELECT v.id FROM file_version v
    WHERE v.file_object_id=target_file AND
      (v.id=target_version OR (target_version IS NULL AND v.storage_verified_at IS NOT NULL))
  ), affected AS (
    SELECT r.profile_id,r.organization_id,true AS survey
    FROM pins p JOIN site_survey_record r ON r.file_object_id=target_file AND r.file_version_id=p.id
    JOIN file_object f ON f.id=r.file_object_id AND f.organization_id=r.organization_id
    WHERE r.organization_id=target_org AND f.purpose='site_survey_report' AND f.data_class='c_imbc'
      AND r.result='yes' AND (r.expires_on IS NULL OR r.expires_on>(statement_timestamp() AT TIME ZONE 'Asia/Almaty')::date)
    UNION ALL
    SELECT s.profile_id,s.organization_id,false AS survey
    FROM pins p
    JOIN revision_file_version b ON b.file_object_id=target_file AND b.file_version_id=p.id
    JOIN section_revision r ON r.id=b.section_revision_id AND r.organization_id=b.organization_id
    JOIN profile_section s ON s.id=r.profile_section_id AND s.organization_id=r.organization_id
      AND s.verified_revision_id=r.id
    WHERE b.organization_id=target_org
  )
  SELECT a.profile_id,a.organization_id,bool_or(a.survey)
  FROM affected a GROUP BY a.profile_id,a.organization_id;
$$;
REVOKE EXECUTE ON FUNCTION file_publication_affected_profiles(uuid,uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION file_publication_enqueue_on_availability() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  target_file uuid;
  target_version uuid;
  target_org uuid;
  object_available boolean;
  survey_report boolean;
  changed_on timestamptz;
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM file_survey_availability WHERE file_version_id=OLD.id;
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME='file_version' THEN
    target_file:=NEW.file_object_id;
    target_version:=NEW.id;
  ELSE
    target_file:=NEW.id;
  END IF;
  -- Only flag writers take this lock. Existing readers lock the file object before the version;
  -- acquiring the other row lock here would reverse that order after the version row was updated.
  PERFORM pg_advisory_xact_lock(hashtextextended('file-publication:' || target_file::text,0));
  -- The verified storage event has this business occurrence time if the transaction commits.
  -- A separately observed lapse is still reflected by site_surveyed=false in publication state.
  changed_on:=clock_timestamp();
  SELECT f.organization_id, f.purge_requested_at IS NULL, f.purpose='site_survey_report' AND f.data_class='c_imbc'
    INTO target_org,object_available,survey_report
    FROM file_object f WHERE f.id=target_file;
  IF survey_report THEN
    UPDATE file_survey_availability s SET unavailable_at=greatest(changed_on,s.available_from)
    FROM file_version v WHERE s.file_version_id=v.id AND s.unavailable_at IS NULL AND v.file_object_id=target_file
      AND (target_version IS NULL OR v.id=target_version)
      AND (NOT object_available OR v.storage_verified_at IS NULL);
    IF object_available THEN
      INSERT INTO file_survey_availability(file_version_id,available_from)
      SELECT v.id,changed_on FROM file_version v
      WHERE v.file_object_id=target_file AND (target_version IS NULL OR v.id=target_version)
        AND v.storage_verified_at IS NOT NULL
      ON CONFLICT(file_version_id) WHERE unavailable_at IS NULL DO NOTHING;
    END IF;
  END IF;
  IF TG_OP='INSERT' THEN
    -- A new version can start a storage interval, but has no exact publication binding yet.
    RETURN NEW;
  END IF;
  IF target_org IS NOT NULL AND (target_version IS NULL OR object_available) THEN
    INSERT INTO file_publication_refresh_pending(profile_id,organization_id,recheck_survey)
    SELECT a.profile_id,a.organization_id,a.recheck_survey
    FROM file_publication_affected_profiles(target_file,target_version,target_org) a ORDER BY a.profile_id
    ON CONFLICT(profile_id) DO UPDATE SET request_id=EXCLUDED.request_id,
      requested_at=EXCLUDED.requested_at,
      recheck_survey=file_publication_refresh_pending.recheck_survey OR EXCLUDED.recheck_survey;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION file_publication_enqueue_on_availability() FROM PUBLIC;
CREATE TRIGGER file_version_publication_refresh AFTER UPDATE OF storage_verified_at ON file_version
FOR EACH ROW WHEN ((OLD.storage_verified_at IS NULL) IS DISTINCT FROM (NEW.storage_verified_at IS NULL))
EXECUTE FUNCTION file_publication_enqueue_on_availability();
CREATE TRIGGER file_version_survey_availability AFTER INSERT ON file_version
FOR EACH ROW WHEN (NEW.storage_verified_at IS NOT NULL)
EXECUTE FUNCTION file_publication_enqueue_on_availability();
CREATE TRIGGER file_version_survey_availability_cleanup AFTER DELETE ON file_version
FOR EACH ROW EXECUTE FUNCTION file_publication_enqueue_on_availability();
CREATE TRIGGER file_object_publication_refresh AFTER UPDATE OF purge_requested_at ON file_object
FOR EACH ROW WHEN ((OLD.purge_requested_at IS NULL) IS DISTINCT FROM (NEW.purge_requested_at IS NULL))
EXECUTE FUNCTION file_publication_enqueue_on_availability();
--> statement-breakpoint
CREATE FUNCTION file_publication_complete(target_profile uuid, expected_request uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH completed AS (
    DELETE FROM file_publication_refresh_pending
    WHERE profile_id=target_profile AND request_id=expected_request RETURNING profile_id
  ) SELECT EXISTS(SELECT 1 FROM completed);
$$;
REVOKE EXECUTE ON FUNCTION file_publication_complete(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION file_publication_survey_covers_cutoff(target_profile uuid, target_org uuid, cutoff date, observed_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH boundary AS (
    SELECT cutoff::timestamp AT TIME ZONE 'Asia/Almaty' AS at
  ), bounds AS (
    SELECT greatest(a.available_from,r.updated_at,b.at) AS starts_at,
      least(coalesce(a.unavailable_at,'infinity'::timestamptz),
        coalesce(r.expires_on::timestamp AT TIME ZONE 'Asia/Almaty','infinity'::timestamptz)) AS ends_at
    FROM site_survey_record r
    JOIN file_object f ON f.id=r.file_object_id AND f.organization_id=r.organization_id
    JOIN file_version v ON v.id=r.file_version_id AND v.file_object_id=f.id
    JOIN file_survey_availability a ON a.file_version_id=v.id
    CROSS JOIN boundary b
    WHERE r.profile_id=target_profile AND r.organization_id=target_org
      AND r.result='yes' AND r.visit_started_on IS NOT NULL
      AND f.purpose='site_survey_report' AND f.data_class='c_imbc'
      AND (r.expires_on IS NULL OR r.expires_on>cutoff)
      AND (a.unavailable_at IS NULL OR a.unavailable_at>b.at)
      AND a.available_from<=observed_at
  ), covered AS (
    SELECT range_agg(tstzrange(starts_at,ends_at,'[)')) AS intervals FROM bounds WHERE starts_at<ends_at
  )
  SELECT CASE WHEN b.at<=observed_at
    THEN coalesce(c.intervals @> tstzrange(b.at,observed_at,'[]'),false) ELSE false END
  FROM boundary b CROSS JOIN covered c;
$$;
REVOKE EXECUTE ON FUNCTION file_publication_survey_covers_cutoff(uuid,uuid,date,timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- Catch up exact file changes made before event capture existed. Calendar-only expiry and a
-- merely stale next_refresh_on belong to the normal scheduler, and need no startup marker.
WITH active_survey_pins AS (
  SELECT r.profile_id,r.organization_id,
    bool_or(v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL) AS available,
    CASE WHEN bool_or(r.expires_on IS NULL AND v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL)
      THEN NULL ELSE max(r.expires_on) FILTER (WHERE v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL)
    END AS effective_until
  FROM site_survey_record r
  JOIN file_object f ON f.id=r.file_object_id AND f.organization_id=r.organization_id
  JOIN file_version v ON v.id=r.file_version_id AND v.file_object_id=f.id
  WHERE r.result='yes' AND f.purpose='site_survey_report' AND f.data_class='c_imbc'
    AND (r.expires_on IS NULL OR r.expires_on>(statement_timestamp() AT TIME ZONE 'Asia/Almaty')::date)
  GROUP BY r.profile_id,r.organization_id
), unsettled_surveys AS (
  SELECT a.profile_id,a.organization_id,true AS recheck_survey
  FROM active_survey_pins a
  JOIN site_survey_publication_state s ON s.profile_id=a.profile_id AND s.organization_id=a.organization_id
  WHERE (s.site_surveyed,s.effective_until) IS DISTINCT FROM (a.available,a.effective_until)
    AND (NOT s.site_surveyed OR s.effective_until IS NULL
      OR s.effective_until>(statement_timestamp() AT TIME ZONE 'Asia/Almaty')::date)
), changed AS (
  SELECT a.file_object_id, a.version_id, f.organization_id, c.finalized_at
  FROM file_scan_migration_archive a
  JOIN file_version v ON v.id=a.version_id AND v.file_object_id=a.file_object_id
  JOIN file_object f ON f.id=a.file_object_id
  CROSS JOIN file_cutover_state c
  WHERE c.id='073fe16' AND c.phase='finalized'
    AND (a.original_scan_state='passed' AND a.file_object_row->>'purge_requested_at' IS NULL)
      IS DISTINCT FROM (v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL)
), affected AS (
  SELECT profile_id,organization_id,recheck_survey FROM unsettled_surveys
  UNION ALL
  SELECT p.profile_id,p.organization_id,p.recheck_survey
  FROM changed c
  CROSS JOIN LATERAL file_publication_affected_profiles(c.file_object_id,c.version_id,c.organization_id) p
  LEFT JOIN site_survey_publication_state s ON s.profile_id=p.profile_id AND s.organization_id=p.organization_id
  WHERE NOT p.recheck_survey OR s.changed_at IS NULL OR s.changed_at<c.finalized_at
)
INSERT INTO file_publication_refresh_pending(profile_id,organization_id,recheck_survey)
SELECT profile_id,organization_id,bool_or(recheck_survey) FROM affected
GROUP BY profile_id,organization_id ORDER BY profile_id;
