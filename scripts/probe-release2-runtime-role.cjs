'use strict';

// Run via stdin in each exact, owned API/worker container after the 61-row
// replay and before unrelated traffic. It uses the service's DATABASE_URL as
// installed, and never prints the URL, DB identity, object ACLs or errors.
const checks = [
  'fixtureConnection', 'unprivilegedIdentity', 'noPrivilegedMembership',
  'publicSchemaBoundary', 'migrationSchemaBoundary', 'publicRoleMatrix', 'queuePrivileges',
  'release2DirectAccess', 'release2ColumnAccess', 'release2FunctionAccess',
];

const sql = `
WITH expected(name, class) AS (
  VALUES ('policy_rule','read'), ('request_legacy_capture','read'), ('request_legacy_mapping','read'),
    ('nda_evidence_migration_report','read'), ('notification_rule','read'), ('dictionary','read'),
    ('audit_entries','append'), ('account_nda_acceptance','append'), ('nda_acceptance','append'),
    ('nda_acceptance_bridge','append'), ('site_survey_operation','append'), ('request_operation','append'),
    ('request_notification_outbox','append'), ('operator_request_party','append'), ('notification','append'),
    ('site_survey_record','edit'), ('site_survey_publication_state','edit'),
    ('site_survey_notice_outbox','edit'), ('operator_request','edit'), ('imbc_request','edit')
), public_relations AS (
  SELECT c.oid, e.class FROM expected e
  JOIN pg_namespace n ON n.nspname = 'public'
  JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = e.name
    AND ((e.name = 'nda_evidence_migration_report' AND c.relkind = 'v')
      OR (e.name <> 'nda_evidence_migration_report' AND c.relkind IN ('r','p')))
), private_tables(name) AS (
  VALUES ('forecast_version'), ('forecast_intake_source'), ('forecast_preparation_approval'),
    ('forecast_publication'), ('technical_requirements_product'), ('export_subscription_attempt'),
    ('export_subscription_pause_warning'), ('file_scan_migration_archive'), ('file_scan_queue_archive'),
    ('file_storage_reconciliation'), ('file_survey_availability')
), column_access(name, field, read, write) AS (
  VALUES ('nda_publication_operation','nda_version_id',true,false),
    ('nda_publication_operation','previous_version_number',true,false),
    ('nda_publication_operation','operation_key',false,false),
    ('technical_requirements_file','file_object_id',true,false),
    ('technical_requirements_file','file_version_id',true,false),
    ('technical_requirements_file','organization_id',true,false),
    ('nda_version','id',true,true)
), functions(signature, executable) AS (
  VALUES ('public.publish_nda_version(uuid,uuid,integer,text)',true),
    ('public.forecast_publish_edition(uuid,uuid,uuid,uuid,uuid,text,text,inet)',true),
    ('public.forecast_expert_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)',true),
    ('public.forecast_read_catalog(text,uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)',false),
    ('public.technical_requirements_manufacturer_render_binding(uuid,uuid,uuid,uuid,uuid,uuid)',true),
    ('public.technical_requirements_staff_render_binding(uuid,uuid,uuid,uuid,uuid,uuid)',true),
    ('public.file_publication_complete(uuid,uuid)',true),
    ('public.export_subscription_due(integer)',true),
    ('public.export_subscription_record_failure(uuid,uuid,uuid,timestamptz,text)',false)
), restricted AS (
  SELECT r.*, d.oid AS db_oid, d.datdba
  FROM pg_roles r CROSS JOIN pg_database d
  WHERE r.rolname = current_user AND d.datname = current_database()
)
SELECT
  (
    current_database() = 'imbc_r2_upgrade_' || left($1, 16)
    AND shobj_description(r.db_oid, 'pg_database') = 'imbc:r1-upgrade-fixture:' || $1
    AND current_setting('server_version_num')::integer / 10000 = 18
    AND current_setting('transaction_read_only') = 'on'
  ) AS "fixtureConnection",
  (
    current_user = 'imbc_app' AND session_user = current_user AND r.rolcanlogin
    AND r.oid <> r.datdba AND NOT r.rolsuper AND NOT r.rolbypassrls
    AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication
  ) AS "unprivilegedIdentity",
  NOT EXISTS (
    SELECT 1 FROM pg_roles p WHERE p.oid <> r.oid
    AND (p.oid = r.datdba OR p.rolsuper OR p.rolbypassrls OR p.rolcreatedb OR p.rolcreaterole
      OR p.rolreplication OR p.rolname IN ('pg_read_all_data','pg_write_all_data',
        'pg_read_server_files','pg_write_server_files','pg_execute_server_program'))
    AND pg_has_role(r.oid, p.oid, 'MEMBER')
  ) AS "noPrivilegedMembership",
  (
    has_schema_privilege(r.oid, 'public', 'USAGE')
    AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
  ) AS "publicSchemaBoundary",
  EXISTS (
    SELECT 1 FROM pg_class m JOIN pg_namespace n ON n.oid = m.relnamespace
    WHERE n.nspname = 'drizzle' AND m.relname = '__drizzle_migrations' AND m.relkind = 'r'
    AND NOT has_schema_privilege(r.oid, n.oid, 'USAGE,CREATE')
    AND NOT has_table_privilege(r.oid, m.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_any_column_privilege(r.oid, m.oid, 'SELECT,INSERT,UPDATE')
  ) AS "migrationSchemaBoundary",
  (
    (SELECT count(*) FROM public_relations) = (SELECT count(*) FROM expected)
    AND (SELECT bool_and(
      has_table_privilege(r.oid, p.oid, 'SELECT')
      AND NOT has_table_privilege(r.oid, p.oid, 'DELETE,TRUNCATE')
      AND CASE p.class
        WHEN 'read' THEN NOT has_any_column_privilege(r.oid, p.oid, 'INSERT,UPDATE')
        WHEN 'append' THEN has_table_privilege(r.oid, p.oid, 'INSERT')
          AND NOT has_any_column_privilege(r.oid, p.oid, 'UPDATE')
        WHEN 'edit' THEN has_table_privilege(r.oid, p.oid, 'INSERT')
          AND has_table_privilege(r.oid, p.oid, 'UPDATE')
      END
    ) FROM public_relations p)
  ) AS "publicRoleMatrix",
  EXISTS (
    SELECT 1 FROM pg_class j JOIN pg_namespace n ON n.oid = j.relnamespace
    WHERE n.nspname = 'pgboss' AND j.relname = 'job' AND j.relkind IN ('r','p')
    AND has_schema_privilege(r.oid, n.oid, 'USAGE')
    AND has_table_privilege(r.oid, j.oid, 'SELECT')
    AND has_table_privilege(r.oid, j.oid, 'INSERT')
    AND has_table_privilege(r.oid, j.oid, 'UPDATE')
    AND has_table_privilege(r.oid, j.oid, 'DELETE')
  ) AS "queuePrivileges",
  NOT EXISTS (
    SELECT 1 FROM private_tables t LEFT JOIN pg_class p ON p.oid = to_regclass('public.' || t.name)
    WHERE p.oid IS NULL OR p.relkind <> 'r'
      OR has_any_column_privilege(r.oid, p.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r.oid, p.oid, 'DELETE,TRUNCATE,TRIGGER')
      OR CASE WHEN current_setting('server_version_num')::integer >= 170000
           THEN has_table_privilege(r.oid, p.oid, 'MAINTAIN') ELSE false END
  ) AS "release2DirectAccess",
  (
    has_table_privilege(r.oid, 'public.nda_version', 'SELECT')
    AND NOT EXISTS (
      SELECT 1 FROM column_access a LEFT JOIN pg_class p ON p.oid = to_regclass('public.' || a.name)
      LEFT JOIN pg_attribute c ON c.attrelid = p.oid AND c.attname = a.field AND c.attnum > 0 AND NOT c.attisdropped
      WHERE c.attnum IS NULL OR p.relkind <> 'r'
        OR has_column_privilege(r.oid, p.oid, c.attnum, 'SELECT') IS DISTINCT FROM a.read
        OR has_column_privilege(r.oid, p.oid, c.attnum, 'UPDATE') IS DISTINCT FROM a.write
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_class p JOIN pg_attribute c ON p.oid = c.attrelid AND c.attnum > 0 AND NOT c.attisdropped
      WHERE p.oid IN (to_regclass('public.nda_publication_operation'), to_regclass('public.technical_requirements_file'),
                      to_regclass('public.nda_version'))
        AND (has_column_privilege(r.oid, p.oid, c.attnum, 'INSERT')
          OR has_table_privilege(r.oid, p.oid, 'DELETE,TRUNCATE')
          OR (c.attname <> 'id' AND has_column_privilege(r.oid, p.oid, c.attnum, 'UPDATE'))
          OR (p.oid <> to_regclass('public.nda_version') AND c.attname NOT IN (
              SELECT a.field FROM column_access a WHERE p.oid = to_regclass('public.' || a.name) AND a.read
            ) AND has_column_privilege(r.oid, p.oid, c.attnum, 'SELECT')))
    )
    AND NOT has_any_column_privilege(r.oid, 'public.nda_publication_operation', 'UPDATE')
    AND NOT has_any_column_privilege(r.oid, 'public.technical_requirements_file', 'UPDATE')
  ) AS "release2ColumnAccess",
  NOT EXISTS (
    SELECT 1 FROM functions f LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature)
    WHERE p.oid IS NULL
      OR has_function_privilege(r.oid, p.oid, 'EXECUTE') IS DISTINCT FROM f.executable
  ) AS "release2FunctionAccess"
FROM restricted r`;

let stage = 'fixture-input';
function requireProof(value) {
  if (!value) throw new Error();
}

async function probe() {
  const role = process.env.PROCESS_ROLE;
  const marker = process.env.IMBC_UPGRADE_FIXTURE_NONCE;
  requireProof((role === 'api' || role === 'worker') && /^[a-f0-9]{32}$/.test(marker ?? ''));
  requireProof((process.env.PGBOSS_SCHEMA || 'pgboss') === 'pgboss');
  const url = new URL(process.env.DATABASE_URL);
  requireProof(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === 'postgres'
    && (!url.port || url.port === '5432') && url.username === 'imbc_app'
    && url.pathname === '/imbc_r2_upgrade_' + marker.slice(0, 16) && !url.search && !url.hash);
  stage = 'restricted-connection';
  const { Client } = require('pg');
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    application_name: 'imbc-upgrade-role-proof-' + role,
    connectionTimeoutMillis: 5000,
    statement_timeout: 8000,
    query_timeout: 9000,
  });
  // Do not relay a socket or driver exception to stderr through EventEmitter.
  let socketFailed = false;
  client.on('error', () => { socketFailed = true; });
  let result;
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL search_path = pg_catalog, public');
    stage = 'runtime-privileges';
    const { rows } = await client.query(sql, [marker]);
    requireProof(rows.length === 1 && Object.keys(rows[0]).length === checks.length);
    for (const key of checks) {
      stage = key;
      requireProof(rows[0][key] === true);
    }
    stage = 'restricted-connection-close';
    await client.query('ROLLBACK');
    result = { schema: 'imbc.release2-runtime-role.v2', processRole: role,
      effectiveLoginIsRestricted: true, checks: Object.fromEntries(checks.map(key => [key, true])),
      syntheticOnly: true, deploymentAuthorized: false };
  } finally {
    await client.end();
  }
  requireProof(!socketFailed);
  process.stdout.write(JSON.stringify(result) + '\n');
}

probe().catch(() => {
  process.stderr.write('Release 2 runtime role probe refused: ' + stage + '\n');
  process.exitCode = 1;
});
