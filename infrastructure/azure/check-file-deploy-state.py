#!/usr/bin/env python3
"""Host-only read-only deploy preflight. Never stop processes or modify DB/storage."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
from datetime import datetime, timezone
from urllib.parse import urlsplit, unquote


CATALOG_INDEX = 40
CATALOG_TAG = '0040_full_catalog'
FILE_PENDING_INDEX = 43
FILE_PENDING_TAG = '0043_file_publication_pending'
# The Azure Compose handoff is qualified only through the Release 1 journal.
AZURE_QUALIFIED_JOURNAL_ENTRIES = FILE_PENDING_INDEX + 1
DOCKER_SOCKET = '/run/docker.sock'
DOCKER_ENDPOINT = 'unix://'+DOCKER_SOCKET
DOCKER_OVERRIDES = frozenset({
    'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH', 'DOCKER_API_VERSION',
})
HOST_PHASES = frozenset({'capture', 'prepare', 'reconcile', 'final', 'postflight'})


class Refusal(Exception):
    pass


def refuse(code):
    raise Refusal(code)


def command(args, stdin=None):
    options = {}
    if args[0] == 'docker':
        # A context stored in ~/.docker/config.json can't select a second host when
        # the command carries this host flag and all explicit overrides are absent.
        args = ['docker', '--host', DOCKER_ENDPOINT, *args[1:]]
        options['env'] = {key: value for key, value in os.environ.items() if key not in DOCKER_OVERRIDES}
        options['env']['COMPOSE_PROJECT_NAME'] = 'imbc'
    try:
        result = subprocess.run(args, input=stdin, text=True, capture_output=True, timeout=20, **options)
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
    if len(entries) > CATALOG_INDEX and entries[CATALOG_INDEX]['tag'] != CATALOG_TAG:
        refuse('candidate_catalog_boundary_unverified')
    if len(entries) > FILE_PENDING_INDEX and entries[FILE_PENDING_INDEX]['tag'] != FILE_PENDING_TAG:
        refuse('candidate_file_publication_boundary_unverified')
    return expected, entries


def docker_ids():
    ids = command(['docker', 'ps', '-aq', '--no-trunc']).stdout.split()
    if len(ids) > 128 or len(set(ids)) != len(ids) or any(not re.fullmatch('[0-9a-f]{64}', i) for i in ids):
        refuse('runtime_inventory_unavailable')
    return ids


def docker_inventory():
    ids = docker_ids()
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
            'State': {key: state.get(key) for key in ['Running', 'Restarting', 'Status', 'StartedAt', 'FinishedAt', 'Pid']},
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


def kubernetes_container(row):
    return bool(re.search(r'(^|/)(k3s|rke2)([:/@-]|$)', str(row.get('Config', {}).get('Image', ''))))


def containerized_cohort_inventory():
    # Host-only diagnostic works without access to any container environment/DSN.
    fmt = ('{"Id":{{json .Id}},"Image":{{json .Image}},"Config":{"Image":{{json .Config.Image}}},'
           '"State":{"Status":{{json .State.Status}},"Running":{{json .State.Running}},'
           '"Restarting":{{json .State.Restarting}},"Pid":{{json .State.Pid}},'
           '"StartedAt":{{json .State.StartedAt}},"FinishedAt":{{json .State.FinishedAt}}},'
           '"HostConfig":{"RestartPolicy":{{json .HostConfig.RestartPolicy}}}}')
    ids = docker_ids()
    rows = [object_json(line) for line in command(['docker', 'inspect', '--format', fmt, *ids]).stdout.splitlines()] if ids else []
    if (len(rows) != len(ids)
            or any(not isinstance(row, dict) or not isinstance(row.get('Config'), dict)
                   or not isinstance(row['Config'].get('Image'), str) or not row['Config']['Image']
                   for row in rows)
            or {row.get('Id') for row in rows} != set(ids)):
        refuse('runtime_inventory_unavailable')
    return sorted([row for row in rows if kubernetes_container(row)], key=lambda row: row['Id'])


def related_runtime(rows, project, postgres=None, db=None):
    # Unrelated Docker projects may run concurrently. Observe every known orchestrator
    # container, even when stopped, so a replacement/restart changes the captured inventory.
    return [row for row in rows if labels(row).get('com.docker.compose.project') == project
            or (postgres is not None and same_database(row, postgres, db))
            or kubernetes_container(row)]


def stopped_without_restart(row):
    state = row.get('State', {})
    restart = row.get('HostConfig', {}).get('RestartPolicy') or {}
    return (state.get('Status') == 'exited' and state.get('Pid') == 0
            and state.get('Running') is False and state.get('Restarting') is False
            and restart.get('Name') == 'no')


def assert_no_containerized_cohorts(rows):
    if any(kubernetes_container(row) and not stopped_without_restart(row) for row in rows):
        refuse('other_runtime_cohort_requires_controlled_cutover')


_KUBE_CGROUP = re.compile(
    rb'(?:^|/)(?:kubepods(?:[.-][^/]*)?|(?:k3s|rke2)(?:-server|-agent)?\.service)(?:/|$)'
)


def proc_read(path):
    with path.open('rb') as stream:
        data = stream.read(16_385)
    if not data or len(data) > 16_384:
        refuse('host_runtime_inventory_unavailable')
    return data


def local_docker_identity(proc=Path('/proc'), endpoint=Path(DOCKER_SOCKET)):
    # The Linux VM's systemd unit, PID namespace, Unix listener, and Docker daemon
    # must agree. Matching only a socket path would allow a mounted socket/proxy.
    # Docker socket activation can leave the listener also open in PID 1.
    try:
        if (os.geteuid() != 0 or proc_read(proc/'1/comm').strip() != b'systemd'
                or (proc/'self/ns/pid').stat().st_ino != (proc/'1/ns/pid').stat().st_ino):
            refuse('local_docker_identity_unverified')
        boot = proc_read(proc/'sys/kernel/random/boot_id').decode('ascii').strip()
        if not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', boot):
            refuse('local_docker_identity_unverified')
        pid = command(['systemctl', 'show', 'docker.service', '--property=MainPID', '--value']).stdout.strip()
        if not re.fullmatch(r'[1-9][0-9]{1,8}', pid):
            refuse('local_docker_identity_unverified')
        process = proc/pid
        if ((process/'ns/pid').stat().st_ino != (proc/'1/ns/pid').stat().st_ino
                or proc_read(process/'comm').strip() != b'dockerd'
                or not re.search(rb'^Uid:\s+0\s+0\s+0\s+0\s*$', proc_read(process/'status'), re.M)):
            refuse('local_docker_identity_unverified')
        started = proc_read(process/'stat').rsplit(b')', 1)[1].split()[19]
        if not started.isdigit():
            refuse('local_docker_identity_unverified')
        socket_node = endpoint.lstat()
        if not stat.S_ISSOCK(socket_node.st_mode) or socket_node.st_uid != 0:
            refuse('local_docker_identity_unverified')
        with (proc/'net/unix').open('rb') as stream:
            listeners = stream.read(1_048_577)
        if len(listeners) > 1_048_576:
            refuse('local_docker_identity_unverified')
        paths = {os.fsencode(endpoint)}
        if endpoint == Path(DOCKER_SOCKET) and Path('/var/run').resolve() == Path('/run'):
            paths.add(b'/var/run/docker.sock')
        inodes = set()
        for line in listeners.splitlines():
            columns = line.split(maxsplit=7)
            if len(columns) == 8 and columns[7] in paths and columns[3:6] == [b'00010000', b'0001', b'01']:
                inodes.add(columns[6])
        if len(inodes) != 1:
            refuse('local_docker_identity_unverified')
        listener = 'socket:['+next(iter(inodes)).decode('ascii')+']'
        owner_fds = list((process/'fd').iterdir())
        if len(owner_fds) > 16_384:
            refuse('local_docker_identity_unverified')
        for fd in owner_fds:
            try:
                if os.readlink(fd) == listener:
                    break
            except FileNotFoundError:
                continue
        else:
            refuse('local_docker_identity_unverified')

        engine = command(['docker', 'info', '--format', '{{.ID}}']).stdout.strip()
        if not re.fullmatch(r'[a-zA-Z0-9:_-]{12,120}', engine):
            refuse('local_docker_identity_unverified')
        return (boot, engine, pid, started, socket_node.st_dev, socket_node.st_ino, listener)
    except (OSError, ValueError, IndexError):
        refuse('local_docker_identity_unverified')


def shim_namespace(cmdline):
    # Linux truncates the process name to containerd-shim. Read argv only for that
    # executable family; never print it, or inspect workloads' environments here.
    fields = cmdline.rstrip(b'\0').split(b'\0')
    namespaces = []
    for i, arg in enumerate(fields[1:], 1):
        flag, sep, item = arg.partition(b'=')
        if flag in (b'-namespace', b'--namespace'):
            namespaces.append(item if sep else fields[i+1] if i+1 < len(fields) else b'')
    if len(namespaces) != 1 or namespaces[0] != b'moby':
        # k8s.io is Kubernetes; any other namespace is not demonstrably Docker.
        refuse('other_runtime_cohort_requires_controlled_cutover')


def assert_no_residual_pods(proc):
    try:
        pids = [p for p in proc.iterdir() if re.fullmatch('[0-9]+', p.name)]
        if len(pids) > 32_768 or not any(p.name == '1' for p in pids):
            refuse('host_runtime_inventory_unavailable')
        for pid in pids:
            try:
                groups = proc_read(pid / 'cgroup').splitlines()
                for group in groups:
                    match = re.fullmatch(rb'[0-9]+:[^:]*:(/.*)', group)
                    if match is None:
                        refuse('host_runtime_inventory_unavailable')
                    if _KUBE_CGROUP.search(match.group(1)):
                        refuse('other_runtime_cohort_requires_controlled_cutover')
                if proc_read(pid / 'comm').strip().startswith(b'containerd-shim'):
                    shim_namespace(proc_read(pid / 'cmdline'))
            except (FileNotFoundError, ProcessLookupError):
                # A normally exited task may disappear between listing and open.
                # Missing metadata on a still-visible PID is not a clean observation.
                if pid.name == '1' or pid.exists():
                    refuse('host_runtime_inventory_unavailable')
    except OSError:
        refuse('host_runtime_inventory_unavailable')


def assert_other_cohorts_absent(proc=Path('/proc')):
    try:
        k3s = subprocess.run(['pgrep', '-x', 'k3s|k3s-server|k3s-agent|rke2|rke2-server|rke2-agent'], capture_output=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        refuse('host_runtime_inventory_unavailable')
    if k3s.returncode == 0:
        refuse('other_runtime_cohort_requires_controlled_cutover')
    if k3s.returncode != 1:
        refuse('host_runtime_inventory_unavailable')
    # A stopped K3s service can leave API/worker or storage pods running in containerd.
    assert_no_residual_pods(proc)


FACTS_SQL = r"""
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='8s';
SET LOCAL search_path=pg_catalog;
DO $guard$
DECLARE journal jsonb:='[]'; cutover jsonb:=null; namespaces jsonb:='[]';
  tables_count bigint; legacy_count bigint:=0; ns text; tbl text; n bigint;
  activity jsonb; old_columns bigint; registered_column boolean; catalog jsonb:=null;
  catalog_role oid; visible oid; sections oid; facets oid; writer oid; acquire oid; release_fn oid;
  pending_table oid; complete_fn oid; pending_ready boolean;
  version_column boolean; objects_present boolean; grants_ready boolean; remaining boolean;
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
  -- @CATALOG_FACTS@
  RAISE NOTICE 'IMBC_GUARD_FACTS=%',jsonb_build_object('database',current_database(),
    'dataDirectory',current_setting('data_directory'),'localSocket',inet_server_addr() IS NULL,
    'serverPort',current_setting('port')::integer,
    'systemIdentifier',(pg_control_system()).system_identifier::text,'userTables',tables_count,
    'journal',journal,'cutover',cutover,'queueNamespaces',namespaces,'legacyQueueRows',legacy_count,
    'oldColumns',old_columns,'registeredColumn',registered_column,'activity',activity,'catalog',catalog);
END $guard$;
ROLLBACK;
"""


# The journal row alone does not prove the separate grants transaction or backfill completed.
# Effective privileges include inherited/PUBLIC grants.
CATALOG_FACTS_SQL = r"""
  visible:=to_regclass('public.catalog_visible');
  sections:=to_regclass('public.catalog_projection_section');
  facets:=to_regclass('public.catalog_profile_facet');
  writer:=to_regprocedure('public.catalog_replace_projection(uuid,uuid,jsonb,jsonb,jsonb)');
  acquire:=to_regprocedure('public.catalog_acquire_policy_snapshot_lock()');
  release_fn:=to_regprocedure('public.catalog_release_policy_snapshot_lock()');
  pending_table:=to_regclass('public.file_publication_refresh_pending');
  complete_fn:=to_regprocedure('public.file_publication_complete(uuid,uuid)');
  catalog_role:=to_regrole('@CATALOG_ROLE@');
  SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=visible AND attname='projection_version'
    AND NOT attisdropped) INTO version_column;
  objects_present:=version_column OR sections IS NOT NULL OR facets IS NOT NULL OR writer IS NOT NULL
    OR acquire IS NOT NULL OR release_fn IS NOT NULL;
  IF version_column AND sections IS NOT NULL AND facets IS NOT NULL
    AND writer IS NOT NULL AND acquire IS NOT NULL AND release_fn IS NOT NULL THEN
    IF (SELECT count(*) FROM pg_class WHERE oid IN (visible,sections,facets) AND relkind='r')<>3
      OR EXISTS(SELECT 1 FROM pg_inherits WHERE inhparent IN (visible,sections,facets))
      OR (SELECT count(*) FROM pg_proc WHERE oid IN (writer,acquire,release_fn) AND prosecdef)<>3
    THEN RAISE EXCEPTION 'Invalid catalog contract'; END IF;
    IF catalog_role IS NOT NULL THEN
      grants_ready:= has_schema_privilege(catalog_role,'public','USAGE')
        AND has_table_privilege(catalog_role,visible,'SELECT')
        AND has_table_privilege(catalog_role,sections,'SELECT')
        AND has_table_privilege(catalog_role,facets,'SELECT')
        AND NOT has_table_privilege(catalog_role,visible,'INSERT,UPDATE,TRUNCATE')
        AND NOT has_any_column_privilege(catalog_role,visible,'INSERT')
        AND (SELECT array_agg(attname::text ORDER BY attname::text) FROM pg_attribute
          WHERE attrelid=visible AND attnum>0 AND NOT attisdropped
          AND has_column_privilege(catalog_role,visible,attnum,'UPDATE'))
        =ARRAY['pending_changes','refreshed_at','site_surveyed','update_status','works_with_count']
        AND NOT has_table_privilege(catalog_role,sections,'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_table_privilege(catalog_role,facets,'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege(catalog_role,sections,'INSERT,UPDATE')
        AND NOT has_any_column_privilege(catalog_role,facets,'INSERT,UPDATE')
        AND has_function_privilege(catalog_role,writer,'EXECUTE')
        AND has_function_privilege(catalog_role,acquire,'EXECUTE')
        AND has_function_privilege(catalog_role,release_fn,'EXECUTE')
        AND NOT EXISTS(SELECT 1 FROM pg_proc p
          CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          WHERE p.oid IN (writer,acquire,release_fn) AND a.grantee=0 AND a.privilege_type='EXECUTE');
    END IF;
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM ONLY public.catalog_visible WHERE projection_version IS DISTINCT FROM 2)' INTO remaining;
  END IF;
  IF pending_table IS NOT NULL AND complete_fn IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=pending_table AND relkind='r')
      OR EXISTS(SELECT 1 FROM pg_inherits WHERE inhparent=pending_table)
      OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=complete_fn AND prosecdef)
    THEN RAISE EXCEPTION 'Invalid exact file publication contract'; END IF;
    IF catalog_role IS NOT NULL THEN
      pending_ready:= has_table_privilege(catalog_role,pending_table,'SELECT')
        AND NOT has_table_privilege(catalog_role,pending_table,'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege(catalog_role,pending_table,'INSERT,UPDATE')
        AND has_function_privilege(catalog_role,complete_fn,'EXECUTE')
        AND NOT EXISTS(SELECT 1 FROM pg_proc p
          CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          WHERE p.oid=complete_fn AND a.grantee=0 AND a.privilege_type='EXECUTE');
    END IF;
  END IF;
  catalog:=jsonb_build_object('objectsPresent',objects_present,'remaining',remaining,
    'grantsReady',coalesce(grants_ready,false),
    'filePendingObjects',CASE WHEN pending_table IS NOT NULL AND complete_fn IS NOT NULL THEN 'complete'
      WHEN pending_table IS NOT NULL OR complete_fn IS NOT NULL THEN 'partial' ELSE 'absent' END,
    'filePendingReady',coalesce(pending_ready,false),'prepared',
    EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database=current_database()));
"""


def database_facts(postgres, catalog_role=None):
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
    sql = FACTS_SQL
    if catalog_role is not None:
        if not re.fullmatch('[a-z_][a-z0-9_]{0,62}', catalog_role):
            refuse('candidate_catalog_role_unverified')
        sql = sql.replace('-- @CATALOG_FACTS@', CATALOG_FACTS_SQL.replace('@CATALOG_ROLE@', catalog_role))
    result = command(['docker', 'exec', '-i', postgres['Id'], 'sh', '-c', shell], sql)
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


def catalog_state(facts):
    catalog = facts.get('catalog')
    if not isinstance(catalog, dict) or any(type(catalog.get(key)) is not bool
            for key in ('objectsPresent', 'grantsReady', 'prepared')):
        refuse('invalid_catalog_observation')
    applied = len(facts['journal']) > CATALOG_INDEX
    if not applied:
        if catalog['objectsPresent'] or catalog.get('remaining') is not None:
            refuse('catalog_journal_objects_mismatch')
        return 'pending'
    if not catalog['objectsPresent'] or type(catalog.get('remaining')) is not bool:
        refuse('catalog_journal_objects_mismatch')
    if not catalog['grantsReady'] or catalog['remaining']:
        return 'incomplete'
    return 'ready'


def file_pending_state(facts):
    catalog = facts['catalog']
    objects = catalog.get('filePendingObjects')
    if type(catalog.get('filePendingReady')) is not bool:
        refuse('invalid_file_publication_observation')
    applied = len(facts['journal']) > FILE_PENDING_INDEX
    if (applied and objects != 'complete') or (not applied and objects != 'absent'):
        refuse('file_publication_journal_objects_mismatch')
    if not applied:
        return 'pending'
    return 'ready' if catalog['filePendingReady'] else 'incomplete'


def assert_writer_fenced(row):
    # A stopped container with an automatic restart policy (or a paused container)
    # is not fenced. Do not infer safety from queue size, labels alone or timestamps.
    if not stopped_without_restart(row):
        refuse('catalog_writer_drain_required')


def assert_catalog_drained(writers, facts):
    for row in writers:
        assert_writer_fenced(row)
    if facts['activity'] or facts['catalog']['prepared']:
        refuse('catalog_database_drain_required')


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


def runtime_probe(row, entries, expected, require_catalog=False, require_file_pending=False):
    role = labels(row).get('com.docker.compose.service')
    if row.get('Config', {}).get('Cmd') != ['node', 'dist/main.js' if role == 'api' else 'dist/worker.js']:
        refuse('runtime_command_unverified')
    if require_catalog:
        if row.get('Config', {}).get('WorkingDir') != '/app':
            refuse('catalog_runtime_unverified')
        for mount in row.get('Mounts', []):
            location = canonical_data_path(mount.get('Destination'))
            if location == '/app' or location.startswith('/app/'):
                refuse('catalog_runtime_unverified')
    # Existing containers are not restarted. Probe only reads their immutable packaged release.
    count = FILE_PENDING_INDEX+1 if require_file_pending else CATALOG_INDEX+1 if require_catalog else 34
    pins = [{'tag': item['tag'], 'hash': expected[i]['hash']} for i, item in enumerate(entries[:count])]
    code = '''const fs=require('node:fs'),crypto=require('node:crypto');
const pins=PINS,requireCatalog=REQUIRE_CATALOG,requireFilePending=REQUIRE_FILE_PENDING;
try {
 for(const pin of pins)if(crypto.createHash('sha256').update(fs.readFileSync('drizzle/'+pin.tag+'.sql')).digest('hex')!==pin.hash)throw 0;
 for(const path of ['dist/jobs/file-scan.job.js','dist/jobs/file-scan-sweep.job.js','dist/jobs/scan-file.job.js'])if(fs.existsSync(path))throw 0;
 const publication=fs.readFileSync('dist/modules/site-survey/file-publication-reconciliation.service.js','utf8');
 const app=fs.readFileSync('dist/app.module.js','utf8'),worker=fs.readFileSync('dist/worker/worker.module.js','utf8');
 if(!publication.includes('file_cutover_state')||!publication.includes('onApplicationBootstrap')||!app.includes('FilePublicationReconciliationService')||!worker.includes('FilePublicationReconciliationService')||/FileScan(Job|Sweep)|fileScan/.test(worker))throw 0;
 if(requireCatalog){
   const projection=fs.readFileSync('dist/modules/due-diligence/catalog-projection.js','utf8');
   if(!projection.includes('catalog_replace_projection')||!projection.includes('catalogV2Available'))throw 0;
 }
 if(requireFilePending&&(!publication.includes('file_publication_refresh_pending')||!publication.includes('reconcilePending')))throw 0;
 console.log(JSON.stringify({compatible:true}));
}catch{process.stderr.write('runtime_unverified\\n');process.exitCode=1}
'''.replace('PINS', json.dumps(pins)).replace('REQUIRE_CATALOG', json.dumps(require_catalog)).replace(
        'REQUIRE_FILE_PENDING', json.dumps(require_file_pending))
    error_code = ('catalog_runtime_unverified' if require_catalog else
                  'legacy_or_unverified_runtime_requires_controlled_cutover')
    try:
        result = command(['docker', 'exec', '-i', row['Id'], 'node', '-'], code)
    except Refusal:
        refuse(error_code)
    if object_json(result.stdout) != {'compatible': True}:
        refuse(error_code)


def check(source, app, require_catalog_ready=False):
    expected, entries = installed_journal(source)
    if len(entries) > AZURE_QUALIFIED_JOURNAL_ENTRIES:
        refuse('candidate_azure_compose_journal_unqualified')
    has_catalog = len(entries) > CATALOG_INDEX
    has_file_pending = len(entries) > FILE_PENDING_INDEX
    if require_catalog_ready and not has_catalog:
        refuse('candidate_catalog_boundary_unverified')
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
    assert_no_containerized_cohorts(inventory)
    own = [r for r in inventory if labels(r).get('com.docker.compose.project') == project]
    databases = [r for r in own if labels(r).get('com.docker.compose.service') == 'postgres']
    volume_rows = persisted_volumes()
    related = related_volumes(volume_rows, project, volume_key, volume_name)
    if len(databases) == 0:
        if require_catalog_ready:
            refuse('catalog_schema_not_ready')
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
    writers = [r for r in own if labels(r).get('com.docker.compose.service') in ('api', 'worker')]
    runtimes = [r for r in writers if running(r)]
    catalog_role = None
    if has_catalog:
        catalog_role = services.get('migrate', {}).get('environment', {}).get('DB_APP_ROLE')
        if not isinstance(catalog_role, str) or not re.fullmatch('[a-z_][a-z0-9_]{0,62}', catalog_role):
            refuse('candidate_catalog_role_unverified')
        if any(database_scope(services.get(role, {}).get('environment', {}).get('DATABASE_URL', ''))[3]
               != catalog_role for role in ('api', 'worker')):
            refuse('candidate_catalog_role_unverified')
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
    facts = database_facts(postgres, catalog_role) if has_catalog else database_facts(postgres)
    if facts.get('database') != db:
        refuse('runtime_database_scope_mismatch')
    verify_data_store(postgres, pg_model, volume_name, facts)
    state = assess_facts(facts, expected)
    catalog = catalog_state(facts) if has_catalog else None
    file_pending = file_pending_state(facts) if has_file_pending else None
    maintenance = catalog in ('pending', 'incomplete') or file_pending in ('pending', 'incomplete')
    if require_catalog_ready and (maintenance or facts['journal'] != expected
            or sorted(labels(r)['com.docker.compose.service'] for r in runtimes) != ['api', 'worker']):
        refuse('catalog_schema_not_ready')
    if has_catalog:
        if facts['catalog']['prepared'] or any(running(r) and labels(r).get('com.docker.compose.service')
                in ('migrate', 'file-cutover', 'file-publication-reconcile') for r in own):
            refuse('catalog_database_drain_required')
        for row in writers:
            if not running(row):
                assert_writer_fenced(row)
    if maintenance:
        assert_catalog_drained(writers, facts)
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
            if has_catalog:
                runtime_probe(row, entries, expected, require_catalog=True, require_file_pending=has_file_pending)
            else:
                runtime_probe(row, entries, expected)
        for activity in facts.get('activity', []):
            if (activity.get('user'), activity.get('address')) not in known:
                refuse('unmapped_database_runtime_requires_controlled_cutover')
    if related_runtime(docker_inventory(), project, postgres, db) != related_runtime(inventory, project, postgres, db) or related_volumes(persisted_volumes(), project, volume_key, volume_name) != related:
        refuse('runtime_inventory_changed')
    verify_data_store(postgres, pg_model, volume_name, facts)
    if maintenance:
        # After the Docker/PGDATA check, reject late clients or a changed
        # database binding before returning a maintenance transition verdict.
        final_facts = database_facts(postgres, catalog_role)
        if (final_facts.get('database') != db or final_facts.get('journal') != facts['journal']
                or final_facts.get('systemIdentifier') != facts['systemIdentifier']
                or final_facts.get('dataDirectory') != facts['dataDirectory']
                or assess_facts(final_facts, expected) != state or catalog_state(final_facts) != catalog
                or (has_file_pending and file_pending_state(final_facts) != file_pending)):
            refuse('catalog_transition_observation_changed')
        assert_catalog_drained(writers, final_facts)
        if related_runtime(docker_inventory(), project, postgres, db) != related_runtime(inventory, project, postgres, db):
            refuse('runtime_inventory_changed')
    assert_other_cohorts_absent()
    return state


def main():
    host_only = sys.argv[1:2] == ['--host-quiescent']
    receipt = 'IMBC_HOST_QUIESCENCE' if host_only else 'IMBC_FILE_DEPLOY_GUARD'
    try:
        if host_only:
            if len(sys.argv) != 3 or sys.argv[2] not in HOST_PHASES:
                refuse('arguments')
            identity = local_docker_identity()
            assert_other_cohorts_absent()
            first = containerized_cohort_inventory()
            assert_no_containerized_cohorts(first)
            last = containerized_cohort_inventory()
            assert_no_containerized_cohorts(last)
            if first != last:
                refuse('runtime_inventory_changed')
            assert_other_cohorts_absent()
            if local_docker_identity() != identity:
                refuse('local_docker_identity_changed')
            observed = datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')
            digest = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            print(receipt+'=observed scope=kubernetes_runtime_only phase='+sys.argv[2]
                  +' observed_at='+observed+' boot_id='+identity[0]+' docker_id='+identity[1]
                  +' guard_sha256='+digest)
            return 0
        require_catalog_ready = len(sys.argv) == 4 and sys.argv[3] == '--catalog-ready'
        if len(sys.argv) != 3 and not require_catalog_ready:
            refuse('arguments')
        identity = local_docker_identity()
        state = check(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True),
                      require_catalog_ready=require_catalog_ready)
        if local_docker_identity() != identity:
            refuse('local_docker_identity_changed')
        print('IMBC_FILE_DEPLOY_GUARD=ok state='+state)
        if require_catalog_ready:
            print('IMBC_CATALOG_DEPLOY_GUARD=ok state=ready')
        return 0
    except Refusal as error:
        print(receipt+'=refused code='+str(error), file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        print(receipt+'=refused code=invalid_observation', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
