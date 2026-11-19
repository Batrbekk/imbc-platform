-- Run as the controlled fixture reader, against the complete dedicated test database only.
-- FULL/LEFT joins preserve unexpected objects and nulls so the manifest verifier rejects them.
SELECT
  p.id AS "profileId", o.organization_id AS "organizationId",
  o.id AS "objectId", v.id AS "versionId", v.version_number AS "versionNumber",
  o.purpose, o.data_class AS "dataClass",
  (v.storage_verified_at IS NOT NULL AND v.uploaded_at IS NOT NULL
    AND o.purge_requested_at IS NULL) AS registered,
  v.storage_key AS "storageKey", v.original_name AS "originalName",
  v.byte_size::integer AS "byteSize", v.declared_media_type AS "declaredMediaType",
  v.detected_media_type AS "detectedMediaType", v.checksum
FROM public.file_object AS o
FULL JOIN public.file_version AS v ON v.file_object_id = o.id
LEFT JOIN public.manufacturer_profile AS p ON p.organization_id = o.organization_id
ORDER BY v.storage_key, o.id, v.id;
