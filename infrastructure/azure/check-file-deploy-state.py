#!/usr/bin/env python3
"""Host-only read-only deploy preflight. Never stop processes or modify DB/storage."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
from urllib.parse import urlsplit, unquote


class Refusal(Exception):
    pass


def refuse(code):
    raise Refusal(code)


def command(args, stdin=None):
    try:
        result = subprocess.run(args, input=stdin, text=True, capture_output=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        refuse('observation_unavailable')
    if result.returncode != 0:
        refuse('observation_unavailable')
    if len(result.stdout) + len(result.stderr) > 4 * 1024 * 1024:
        refuse('observation_too_large')
    return result


def object_json(text):
    try:
        return json.loads(text)
    except (ValueError, TypeError):
        refuse('invalid_observation')


def environment(container):
    rows = container.get('Config', {}).get('Env') or []
    if not isinstance(rows, list):
        refuse('invalid_runtime_environment')
    result = {}
    for item in rows:
        if not isinstance(item, str) or '=' not in item:
            refuse('invalid_runtime_environment')
        key, value = item.split('=', 1)
        if key in result:
            refuse('ambiguous_runtime_environment')
        result[key] = value
    return result


def database_scope(value):
    try:
        parts = urlsplit(value)
        if parts.scheme not in ('postgres', 'postgresql') or not parts.hostname or not parts.username:
            refuse('database_scope_unavailable')
        if parts.query or parts.fragment or not re.fullmatch('/[a-zA-Z_][a-zA-Z0-9_-]*', parts.path):
            refuse('unsupported_database_scope')
        return (parts.hostname.lower(), parts.port or 5432, unquote(parts.path[1:]), unquote(parts.username))
    except (ValueError, TypeError):
        refuse('database_scope_unavailable')


def installed_journal(source):
    folder = source / 'apps/api/drizzle'
    raw = object_json((folder / 'meta/_journal.json').read_text())
    entries = raw.get('entries')
    if not isinstance(entries, list) or not 34 <= len(entries) <= 512:
        refuse('candidate_journal_invalid')
    expected = []
    last = -1
    for index, item in enumerate(entries):
        tag, stamp = item.get('tag'), item.get('when')
        if item.get('idx') != index or not isinstance(tag, str) or not re.fullmatch(r'[0-9]{4}_[a-z0-9_]+', tag):
            refuse('candidate_journal_invalid')
        if int(tag[:4]) != index or not isinstance(stamp, int) or stamp <= last:
            refuse('candidate_journal_invalid')
        sql = folder / (tag + '.sql')
        if sql.is_symlink() or not sql.is_file():
            refuse('candidate_journal_invalid')
        expected.append({'created_at': str(stamp), 'hash': hashlib.sha256(sql.read_bytes()).hexdigest()})
        last = stamp
    if entries[32]['tag'] != '0032_file_cutover_prepare' or entries[33]['tag'] != '0033_file_cutover_final':
        refuse('candidate_cutover_missing')
    return expected, entries


def docker_inventory():
    ids = command(['docker', 'ps', '-aq', '--no-trunc']).stdout.split()
    if len(ids) > 128 or len(set(ids)) != len(ids) or any(not re.fullmatch('[0-9a-f]{64}', i) for i in ids):
        refuse('runtime_inventory_unavailable')
    rows = object_json(command(['docker', 'inspect', *ids]).stdout) if ids else []
    if not isinstance(rows, list) or {r.get('Id') for r in rows} != set(ids):
        refuse('runtime_inventory_unavailable')
    # Health-check timestamps change during a healthy deployment. Capture process lifetime,
    # immutable image/environment/network/mount identity, not unrelated health-log samples.
    captured = []
    for row in rows:
        config = row.get('Config', {}); state = row.get('State', {})
        captured.append({
            'Id': row['Id'], 'Image': row.get('Image'),
            'Config': {key: config.get(key) for key in ['Image', 'Env', 'Cmd', 'WorkingDir', 'Entrypoint', 'Labels']},
            'State': {key: state.get(key) for key in ['Running', 'Restarting', 'Status', 'StartedAt', 'Pid']},
            'Mounts': row.get('Mounts', []),
            'NetworkSettings': {'Networks': row.get('NetworkSettings', {}).get('Networks', {})},
            'HostConfig': {key: row.get('HostConfig', {}).get(key) for key in ['RestartPolicy', 'NetworkMode', 'Mounts', 'Binds', 'Tmpfs']},
        })
    return sorted(captured, key=lambda r: r['Id'])


def running(row):
    state = row.get('State', {})
    return state.get('Running') is True or state.get('Restarting') is True


def labels(row):
    return row.get('Config', {}).get('Labels') or {}


def addresses(row):
    return {net.get('IPAddress') for net in row.get('NetworkSettings', {}).get('Networks', {}).values() if net.get('IPAddress')}


def persisted_volumes():
    rows = [object_json(line) for line in command(['docker', 'volume', 'ls', '--format', '{{json .}}']).stdout.splitlines() if line.strip()]
    if len(rows) > 1024 or any(not isinstance(r.get('Name'), str) for r in rows):
        refuse('database_volume_inventory_unavailable')
    return rows


def related_volumes(rows, project, key, name):
    selected = []
    for row in rows:
        meta = row.get('Labels') or {}
        if isinstance(meta, str):
            meta = dict(item.split('=', 1) for item in meta.split(',') if '=' in item)
        if not isinstance(meta, dict):
            refuse('database_volume_inventory_unavailable')
        if row['Name'] == name or (meta.get('com.docker.compose.project') == project and meta.get('com.docker.compose.volume') == key):
            selected.append({'Name': row['Name'], 'Labels': meta})
    return sorted(selected, key=lambda row: row['Name'])


def same_database(row, postgres, db):
    env = environment(row)
    if not env.get('DATABASE_URL'):
        return False
    # Classification must tolerate unrelated services using another DB/protocol/SSL query.
    # Strict URI/policy validation remains mandatory for every actual target API/worker.
    try:
        parts = urlsplit(env['DATABASE_URL'])
        if parts.scheme not in ('postgres', 'postgresql') or not parts.hostname:
            return False
        host, port, name = parts.hostname.lower(), parts.port or 5432, unquote(parts.path[1:])
    except (ValueError, TypeError):
        return False
    if name != db or port != 5432:
        return False
    if host in addresses(postgres):
        return True
    networks = row.get('NetworkSettings', {}).get('Networks', {})
    for name, pg_net in postgres.get('NetworkSettings', {}).get('Networks', {}).items():
        if name in networks and host in {str(x).lower() for x in (pg_net.get('Aliases') or [])}:
            return True
    return False


def related_runtime(rows, project, postgres=None, db=None):
    # Unrelated Docker builds/tests may run concurrently. Fence every target-project process,
    # a foreign process using this exact DB endpoint, and any K3s cohort, not another database.
    return [row for row in rows if labels(row).get('com.docker.compose.project') == project
            or (postgres is not None and same_database(row, postgres, db))
            or (running(row) and re.search(r'(^|/)k3s([:/-]|$)|(^|/)rke2([:/-]|$)', str(row.get('Config', {}).get('Image', ''))))]


def assert_other_cohorts_absent():
    try:
        k3s = subprocess.run(['pgrep', '-x', 'k3s|k3s-server|k3s-agent|rke2|rke2-server|rke2-agent'], capture_output=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        refuse('host_runtime_inventory_unavailable')
    if k3s.returncode == 0:
        refuse('other_runtime_cohort_requires_controlled_cutover')
    if k3s.returncode != 1:
        refuse('host_runtime_inventory_unavailable')


FACTS_SQL = r"""
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='8s';
DO $guard$
DECLARE journal jsonb:='[]'; cutover jsonb:=null; namespaces jsonb:='[]';
  tables_count bigint; legacy_count bigint:=0; ns text; tbl text; n bigint;
  activity jsonb; old_columns bigint; registered_column boolean;
BEGIN
  SELECT count(*) INTO tables_count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','m','f','S') AND left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema';
  IF to_regclass('drizzle.__drizzle_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT coalesce(jsonb_agg(jsonb_build_object(''hash'',hash,''created_at'',created_at::text) ORDER BY id),''[]''::jsonb) FROM drizzle.__drizzle_migrations' INTO journal;
  END IF;
  IF to_regclass('public.file_cutover_state') IS NOT NULL THEN
    EXECUTE 'SELECT jsonb_agg(jsonb_build_object(''id'',id,''phase'',phase,''source_commit'',source_commit,''finalized'',finalized_at IS NOT NULL)) FROM public.file_cutover_state' INTO cutover;
  END IF;
  -- Missing pg-boss functions cannot make persisted queue/job/schedule footprints invisible.
  -- Ambiguous or external relations refuse observation; never read foreign table contents.
  FOR ns IN SELECT DISTINCT n.nspname FROM pg_namespace n WHERE left(n.nspname,3)<>'pg_'
    AND n.nspname<>'information_schema' AND (
      EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace=n.oid AND p.proname='delete_queue'
        AND p.pronargs=1 AND p.proargtypes[0]='text'::regtype)
      OR EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace=n.oid AND c.relname IN ('queue','job','schedule'))
    ) LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=ns AND p.proname='delete_queue' AND p.pronargs=1 AND p.proargtypes[0]='text'::regtype)
      THEN RAISE EXCEPTION 'Unrecognized queue footprint'; END IF;
    namespaces:=namespaces||jsonb_build_array(ns);
    FOREACH tbl IN ARRAY ARRAY['queue','job','schedule'] LOOP
      IF NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=ns AND c.relname=tbl AND c.relkind IN ('r','p'))
        THEN RAISE EXCEPTION 'Incomplete queue namespace'; END IF;
      -- An ordinary or partitioned root may inherit a foreign descendant. Check the
      -- entire catalog graph before SELECT can open any foreign connection.
      IF EXISTS(WITH RECURSIVE descendants(oid) AS (
          SELECT c.oid FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace
            WHERE s.nspname=ns AND c.relname=tbl
          UNION
          SELECT i.inhrelid FROM pg_inherits i JOIN descendants d ON i.inhparent=d.oid
        ) SELECT 1 FROM descendants d JOIN pg_class c ON c.oid=d.oid
          WHERE c.relkind NOT IN ('r','p'))
        THEN RAISE EXCEPTION 'External queue descendant'; END IF;
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE name=ANY($1)',ns,tbl) INTO n
        USING ARRAY['scan-file','file-scan','file-scan-sweep'];
      legacy_count:=legacy_count+n;
    END LOOP;
  END LOOP;
  SELECT count(*) INTO old_columns FROM information_schema.columns WHERE table_schema='public'
    AND table_name='file_version' AND column_name IN ('scan_state','scanned_at','rejection_reason');
  SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='file_version'
    AND column_name='storage_verified_at') INTO registered_column;
  SELECT coalesce(jsonb_agg(jsonb_build_object('user',usename,'application',application_name,'address',client_addr::text)),'[]'::jsonb)
    INTO activity FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
    AND backend_type='client backend';
  RAISE NOTICE 'IMBC_GUARD_FACTS=%',jsonb_build_object('database',current_database(),
    'dataDirectory',current_setting('data_directory'),'localSocket',inet_server_addr() IS NULL,
    'serverPort',current_setting('port')::integer,
    'systemIdentifier',(pg_control_system()).system_identifier::text,'userTables',tables_count,
    'journal',journal,'cutover',cutover,'queueNamespaces',namespaces,'legacyQueueRows',legacy_count,
    'oldColumns',old_columns,'registeredColumn',registered_column,'activity',activity);
END $guard$;
ROLLBACK;
"""


def database_facts(postgres):
    # Credentials stay in existing postgres environment, not arguments or report text.
    settings = environment(postgres)
    if any(not isinstance(settings.get(key), str) or not re.fullmatch('[a-zA-Z_][a-zA-Z0-9_-]{0,62}', settings[key])
           for key in ['POSTGRES_USER', 'POSTGRES_DB']):
        refuse('database_scope_unavailable')
    # Libpq inherits PGHOST/service/options even inside Docker. Explicitly select the
    # inspected container's standard Unix socket; a remote server is never an observation.
    shell = '''unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGPASSFILE
export PGPASSWORD="$POSTGRES_PASSWORD"
exec psql -X -qAt -v ON_ERROR_STOP=1 --no-password --host /var/run/postgresql --port 5432 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"'''
    result = command(['docker', 'exec', '-i', postgres['Id'], 'sh', '-c', shell], FACTS_SQL)
    lines = [line.split('IMBC_GUARD_FACTS=', 1)[1] for line in result.stderr.splitlines() if 'IMBC_GUARD_FACTS=' in line]
    if len(lines) != 1:
        refuse('database_observation_unavailable')
    facts = object_json(lines[0])
    if facts.get('localSocket') is not True or facts.get('serverPort') != 5432:
        refuse('database_server_unverified')
    return facts


def assess_facts(facts, expected):
    journal = facts.get('journal')
    if type(facts.get('userTables')) is not int or type(facts.get('legacyQueueRows')) is not int or not isinstance(facts.get('activity'), list):
        refuse('invalid_database_observation')
    if facts.get('userTables') == 0 and journal == [] and facts.get('cutover') is None and facts.get('queueNamespaces') == [] and facts.get('legacyQueueRows') == 0:
        return 'fresh'
    if not isinstance(journal, list) or len(journal) < 34:
        refuse('controlled_file_cutover_required')
    if len(journal) > len(expected) or journal != expected[:len(journal)]:
        refuse('migration_journal_incompatible')
    cutover = facts.get('cutover')
    if cutover != [{'id': '073fe16', 'phase': 'finalized', 'source_commit': '073fe16c097293c17474002438a35b0e6116c1f1', 'finalized': True}]:
        refuse('controlled_file_cutover_required')
    if facts.get('oldColumns') != 0 or facts.get('registeredColumn') is not True:
        refuse('file_schema_incompatible')
    if facts.get('legacyQueueRows') != 0:
        refuse('legacy_file_queue_requires_controlled_cutover')
    return 'finalized'


def canonical_data_path(value):
    if not isinstance(value, str) or not value.startswith('/') or any(ord(c) < 32 or ord(c) == 127 for c in value):
        refuse('database_data_path_unverified')
    path = value.rstrip('/')
    if not path or str(PurePosixPath(path)) != path or any(p in ('.', '..') for p in path.split('/')):
        refuse('database_data_path_unverified')
    return path


def deepest_data_mount(mounts, path, destination_key):
    if not isinstance(mounts, list):
        refuse('database_data_mount_unverified')
    found = []
    for mount in mounts:
        target = canonical_data_path(mount.get(destination_key))
        if path == target or path.startswith(target+'/'):
            found.append((len(target), target, mount))
    if not found:
        refuse('database_data_mount_unverified')
    maximum = max(x[0] for x in found)
    selected = [x for x in found if x[0] == maximum]
    if len(selected) != 1:
        refuse('database_data_mount_ambiguous')
    _, target, mount = selected[0]
    return mount, path[len(target):].lstrip('/')


def verify_data_store(postgres, pg_model, volume_name, facts):
    actual_path = canonical_data_path(facts.get('dataDirectory'))
    # pwd -P observes the running container's physical directory. A symlink would change
    # the mount mapping, so refuse it instead of guessing where the candidate will write.
    resolved = command(['docker', 'exec', postgres['Id'], 'sh', '-c', 'cd -- "$1" && pwd -P', 'sh', actual_path]).stdout
    if resolved != actual_path+'\n':
        refuse('database_data_path_unverified')
    # Bind the SQL server to the physical cluster inside this inspected container.
    # This also refuses a shared/redirected socket serving some other mounted cluster.
    identifier = facts.get('systemIdentifier')
    if not isinstance(identifier, str) or not re.fullmatch('[0-9]{1,20}', identifier):
        refuse('database_server_unverified')
    control = command(['docker', 'exec', postgres['Id'], 'env', 'LC_ALL=C',
                       'pg_controldata', '--pgdata='+actual_path]).stdout
    identifiers = re.findall(r'^Database system identifier:\s*([0-9]+)\s*$', control, re.MULTILINE)
    if identifiers != [identifier]:
        refuse('database_server_unverified')
    actual_mount, actual_suffix = deepest_data_mount(postgres.get('Mounts'), actual_path, 'Destination')
    if actual_mount.get('Type') != 'volume' or actual_mount.get('Name') != volume_name or actual_mount.get('RW') is False:
        refuse('database_data_store_mismatch')
    for item in postgres.get('HostConfig', {}).get('Mounts') or []:
        if item.get('Target') == actual_mount.get('Destination') and (item.get('VolumeOptions') or {}).get('Subpath'):
            refuse('database_data_mount_unverified')
    if pg_model.get('command') not in (None, [], ['postgres']) or pg_model.get('entrypoint') not in (None, []):
        refuse('candidate_data_path_unverified')
    image_name = pg_model.get('image')
    if not isinstance(image_name, str) or not image_name or image_name.startswith('-'):
        refuse('candidate_data_path_unverified')
    # Local immutable image inspection only: no pull, daemon creation or source change.
    images = object_json(command(['docker', 'image', 'inspect', image_name]).stdout)
    if not isinstance(images, list) or len(images) != 1 or images[0].get('Id') != postgres.get('Image'):
        refuse('candidate_database_image_unverified')
    image = images[0]
    if image.get('Config', {}).get('Cmd') != ['postgres'] or image.get('Config', {}).get('Entrypoint') != ['docker-entrypoint.sh']:
        refuse('candidate_data_path_unverified')
    image_env = environment(image)
    candidate_env = pg_model.get('environment') or {}
    candidate_path = canonical_data_path(candidate_env.get('PGDATA', image_env.get('PGDATA')))
    if pg_model.get('tmpfs'):
        refuse('candidate_data_mount_unverified')
    candidate_mount, candidate_suffix = deepest_data_mount(pg_model.get('volumes'), candidate_path, 'target')
    if candidate_mount.get('type') != 'volume' or candidate_mount.get('read_only') is True or (candidate_mount.get('volume') or {}).get('subpath'):
        refuse('candidate_data_mount_unverified')
    if candidate_mount.get('target') != actual_mount.get('Destination') or candidate_suffix != actual_suffix:
        refuse('database_data_store_mismatch')


def runtime_probe(row, entries, expected):
    role = labels(row).get('com.docker.compose.service')
    if row.get('Config', {}).get('Cmd') != ['node', 'dist/main.js' if role == 'api' else 'dist/worker.js']:
        refuse('runtime_command_unverified')
    # Existing containers are not restarted. Probe only reads their immutable packaged release.
    pins = [{'tag': item['tag'], 'hash': expected[i]['hash']} for i, item in enumerate(entries[:34])]
    code = '''const fs=require('node:fs'),crypto=require('node:crypto');
const pins=PINS;
try {
 for(const pin of pins)if(crypto.createHash('sha256').update(fs.readFileSync('drizzle/'+pin.tag+'.sql')).digest('hex')!==pin.hash)throw 0;
 for(const path of ['dist/jobs/file-scan.job.js','dist/jobs/file-scan-sweep.job.js','dist/jobs/scan-file.job.js'])if(fs.existsSync(path))throw 0;
 const publication=fs.readFileSync('dist/modules/site-survey/file-publication-reconciliation.service.js','utf8');
 const app=fs.readFileSync('dist/app.module.js','utf8'),worker=fs.readFileSync('dist/worker/worker.module.js','utf8');
 if(!publication.includes('file_cutover_state')||!publication.includes('onApplicationBootstrap')||!app.includes('FilePublicationReconciliationService')||!worker.includes('FilePublicationReconciliationService')||/FileScan(Job|Sweep)|fileScan/.test(worker))throw 0;
 console.log(JSON.stringify({compatible:true}));
}catch{process.stderr.write('runtime_unverified\\n');process.exitCode=1}
'''.replace('PINS', json.dumps(pins))
    try:
        result = command(['docker', 'exec', '-i', row['Id'], 'node', '-'], code)
    except Refusal:
        refuse('legacy_or_unverified_runtime_requires_controlled_cutover')
    if object_json(result.stdout) != {'compatible': True}:
        refuse('legacy_or_unverified_runtime_requires_controlled_cutover')


def check(source, app):
    expected, entries = installed_journal(source)
    # Preview never calls this helper. No stdout from Compose or inspect is forwarded.
    args = ['docker', 'compose', '--project-directory', str(app)]
    env = app / '.env'
    if env.exists():
        if env.is_symlink() or not env.is_file():
            refuse('environment_unverified')
        args += ['--env-file', str(env)]
    args += ['-f', str(source/'compose.yaml'), '-f', str(source/'compose.azure.yaml'), 'config', '--format', 'json']
    if not env.exists():
        args += ['--no-interpolate']
    model = object_json(command(args).stdout)
    project, services = model.get('name'), model.get('services', {})
    if not isinstance(project, str) or not re.fullmatch('[a-z0-9][a-z0-9_-]{0,62}', project):
        refuse('compose_project_unverified')
    pg_model = services.get('postgres', {})
    volumes = [v for v in pg_model.get('volumes', []) if v.get('type') == 'volume']
    if len(volumes) != 1:
        refuse('database_volume_unverified')
    volume_key = volumes[0].get('source')
    volume_name = model.get('volumes', {}).get(volume_key, {}).get('name')
    if not isinstance(volume_name, str) or not re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}', volume_name):
        refuse('database_volume_unverified')
    # All Docker projects plus non-Docker K3s must be considered, not only a container name.
    assert_other_cohorts_absent()
    inventory = docker_inventory()
    if any(running(r) and re.search(r'(^|/)k3s([:/-]|$)|(^|/)rke2([:/-]|$)', str(r.get('Config', {}).get('Image', ''))) for r in inventory):
        refuse('other_runtime_cohort_requires_controlled_cutover')
    own = [r for r in inventory if labels(r).get('com.docker.compose.project') == project]
    databases = [r for r in own if labels(r).get('com.docker.compose.service') == 'postgres']
    volume_rows = persisted_volumes()
    related = related_volumes(volume_rows, project, volume_key, volume_name)
    if len(databases) == 0:
        if related or own or model.get('volumes', {}).get(volume_key, {}).get('external'):
            refuse('persisted_database_requires_controlled_observation')
        if related_runtime(docker_inventory(), project) != related_runtime(inventory, project) or related_volumes(persisted_volumes(), project, volume_key, volume_name) != related:
            refuse('runtime_inventory_changed')
        assert_other_cohorts_absent()
        return 'fresh'
    if len(databases) != 1 or not running(databases[0]) or databases[0].get('State', {}).get('Restarting') is not False:
        refuse('database_runtime_unavailable')
    postgres = databases[0]
    mounted = [m for m in postgres.get('Mounts', []) if m.get('Type') == 'volume' and m.get('Name') == volume_name and m.get('Destination') == volumes[0].get('target')]
    if len(mounted) != 1 or not any(r.get('Name') == volume_name for r in volume_rows):
        refuse('database_volume_unverified')
    pg_env = environment(postgres)
    if not pg_env.get('POSTGRES_DB') or not pg_env.get('POSTGRES_USER'):
        refuse('database_scope_unavailable')
    if pg_env.get('POSTGRES_DB') != pg_model.get('environment', {}).get('POSTGRES_DB') or pg_env.get('POSTGRES_USER') != pg_model.get('environment', {}).get('POSTGRES_USER'):
        refuse('database_scope_mismatch')
    runtimes = [r for r in own if labels(r).get('com.docker.compose.service') in ('api', 'worker') and running(r)]
    db = pg_env['POSTGRES_DB']
    for row in inventory:
        if running(row) and same_database(row, postgres, db) and row not in runtimes:
            refuse('foreign_database_runtime_requires_controlled_cutover')
    namespaces = set()
    for row in runtimes:
        role = labels(row)['com.docker.compose.service']; settings = environment(row)
        scope = database_scope(settings.get('DATABASE_URL', ''))
        target = database_scope(services.get(role, {}).get('environment', {}).get('DATABASE_URL', ''))
        if not same_database(row, postgres, db) or scope[2:] != target[2:] or target[0] != 'postgres' or target[1] != 5432 or settings.get('PROCESS_ROLE') != role:
            refuse('runtime_database_scope_mismatch')
        namespace = settings.get('PGBOSS_SCHEMA', 'pgboss')
        target_namespace = services.get(role, {}).get('environment', {}).get('PGBOSS_SCHEMA', 'pgboss')
        if not re.fullmatch('[a-z_][a-z0-9_]{0,62}', namespace) or namespace != target_namespace:
            refuse('runtime_queue_scope_mismatch')
        namespaces.add(namespace)
    facts = database_facts(postgres)
    if facts.get('database') != db:
        refuse('runtime_database_scope_mismatch')
    verify_data_store(postgres, pg_model, volume_name, facts)
    state = assess_facts(facts, expected)
    if state == 'fresh' and (runtimes or facts.get('activity')):
        refuse('fresh_database_has_live_runtime')
    if state == 'finalized':
        if any(n not in facts.get('queueNamespaces', []) for n in namespaces):
            refuse('runtime_queue_scope_unverified')
        known = set()
        for row in runtimes:
            role = labels(row)['com.docker.compose.service']; user = database_scope(environment(row)['DATABASE_URL'])[3]
            ips = addresses(row)
            if not ips:
                refuse('runtime_network_unverified')
            for application in ['imbc-api', 'imbc-'+role+'-queue']:
                if not any(a.get('user') == user and a.get('application') == application and a.get('address') in ips for a in facts.get('activity', [])):
                    refuse('runtime_database_connection_unverified')
            known.update((user, ip) for ip in ips)
            runtime_probe(row, entries, expected)
        for activity in facts.get('activity', []):
            if (activity.get('user'), activity.get('address')) not in known:
                refuse('unmapped_database_runtime_requires_controlled_cutover')
    if related_runtime(docker_inventory(), project, postgres, db) != related_runtime(inventory, project, postgres, db) or related_volumes(persisted_volumes(), project, volume_key, volume_name) != related:
        refuse('runtime_inventory_changed')
    verify_data_store(postgres, pg_model, volume_name, facts)
    assert_other_cohorts_absent()
    return state


def main():
    try:
        if len(sys.argv) != 3:
            refuse('arguments')
        state = check(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True))
        print('IMBC_FILE_DEPLOY_GUARD=ok state='+state)
        return 0
    except Refusal as error:
        print('IMBC_FILE_DEPLOY_GUARD=refused code='+str(error), file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        print('IMBC_FILE_DEPLOY_GUARD=refused code=invalid_observation', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
