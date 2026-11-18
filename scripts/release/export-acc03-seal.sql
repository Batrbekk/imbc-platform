\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT jsonb_build_object(
  'version', 1,
  'batchId', b.id,
  'sealId', a.id,
  'sourceKind', b.source_kind,
  'sourceSha256', b.source_sha256,
  'rowCount', b.row_count,
  'manifestSha256', a.manifest_sha256,
  'manifestText', a.manifest::text
)::text
FROM public.import_batch b
JOIN public.import_attestation a ON a.batch_id = b.id
WHERE b.id = :'batch_id'::uuid
  AND a.id = :'seal_id'::uuid
  AND b.source_kind = 'manufacturer'
  AND a.kind = 'sme_seal';
COMMIT;
