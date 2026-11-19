"""Synthetic Docker snapshots for the host guard; no host Docker/DB mutations."""
import copy
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
import stat
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('guard', Path(__file__).parents[1] / 'check-file-deploy-state.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

PROJECT = 'shared-fixture'
VOLUME = 'shared-fixture_db'
JOURNAL = [{'created_at': str(i), 'hash': f'{i:064x}'} for i in range(44)]
ENTRIES = [{'tag': guard.CATALOG_TAG if i == 40 else guard.FILE_PENDING_TAG if i == 43 else f'{i:04d}_test'}
           for i in range(44)]
DB_ENV = {'DATABASE_URL': 'postgres://imbc_app@postgres:5432/imbc', 'PGBOSS_SCHEMA': 'pgboss'}
DB_SETTINGS = {'POSTGRES_DB': 'imbc', 'POSTGRES_USER': 'imbc'}
OTHER_COHORT = 'other_runtime_cohort_requires_controlled_cutover'
HOST_UNAVAILABLE = 'host_runtime_inventory_unavailable'
BOOT = '00000000-0000-4000-8000-000000000044'
ENGINE = '00000000-0000-4000-8000-000000000045'
IDENTITY = (BOOT, ENGINE, '91', b'123', 1, 2, 'socket:[80]')
MODEL = {'name': PROJECT, 'volumes': {'db': {'name': VOLUME}}, 'services': {
    'postgres': {'environment': DB_SETTINGS, 'volumes': [{'type': 'volume', 'source': 'db', 'target': '/pg'}]},
    'migrate': {'environment': {'DB_APP_ROLE': 'imbc_app'}},
    'api': {'environment': DB_ENV}, 'worker': {'environment': DB_ENV},
}}


def row(service, number, *, active=False, restart='no'):
    env = DB_SETTINGS if service == 'postgres' else dict(DB_ENV, PROCESS_ROLE=service)
    return {'Id': f'{number:064x}', 'Config': {'Env': [f'{key}={val}' for key, val in env.items()],
        'Labels': {'com.docker.compose.project': PROJECT, 'com.docker.compose.service': service}},
        'State': {'Running': active, 'Restarting': False, 'Status': 'running' if active else 'exited',
                  'Pid': number if active else 0},
        'HostConfig': {'RestartPolicy': {'Name': restart}},
        'NetworkSettings': {'Networks': {'net': {'Aliases': [service], 'IPAddress': f'172.19.0.{number}'}}},
        'Mounts': [{'Type': 'volume', 'Name': VOLUME, 'Destination': '/pg'}] if service == 'postgres' else []}


def facts(index=39, grants=False, file_grants=False):
    return {'database': 'imbc', 'systemIdentifier': '1', 'dataDirectory': '/pg', 'activity': [],
            'journal': JOURNAL[:index+1], 'userTables': 128, 'legacyQueueRows': 0, 'queueNamespaces': ['pgboss'],
            'oldColumns': 0, 'registeredColumn': True,
            'cutover': [{'id': '073fe16', 'phase': 'finalized',
                         'source_commit': '073fe16c097293c17474002438a35b0e6116c1f1', 'finalized': True}],
            'catalog': {'objectsPresent': index >= 40, 'grantsReady': grants,
                        'remaining': False if index >= 40 else None, 'prepared': False,
                        'filePendingObjects': 'complete' if index >= 43 else 'absent',
                        'filePendingReady': file_grants}}


class GuardTest(unittest.TestCase):
    def test_newer_journal_is_refused_before_probing_the_host(self):
        newer_entries = [*ENTRIES, {'tag': '0044_unqualified_fixture'}]
        with (patch.object(guard, 'installed_journal', return_value=(JOURNAL, newer_entries)),
              patch.object(guard, 'command') as host_command,
              self.assertRaisesRegex(guard.Refusal, '^candidate_azure_compose_journal_unqualified$')):
            guard.check(Path('/synthetic/candidate'), Path('/synthetic/current'))
        host_command.assert_not_called()

    def setUp(self):
        self.rows = [row('postgres', 1, active=True), row('api', 2), row('worker', 3)]
        self.facts = facts()

    def observe(self, *, ready=False, final_facts=None, changed_rows=None, host_checks=(None, None)):
        with (patch.object(guard, 'installed_journal', return_value=(JOURNAL, ENTRIES)),
              patch.object(guard, 'command', return_value=SimpleNamespace(stdout=json.dumps(MODEL))),
              patch.object(guard, 'docker_inventory', side_effect=[self.rows, self.rows, changed_rows or self.rows]),
              patch.object(guard, 'persisted_volumes', return_value=[{'Name': VOLUME}]),
              patch.object(guard, 'assert_other_cohorts_absent', side_effect=host_checks),
              patch.object(guard, 'verify_data_store'),
              patch.object(guard, 'runtime_probe') as runtime,
              patch.object(guard, 'database_facts', side_effect=[self.facts, final_facts or self.facts])):
            state = guard.check(Path('/synthetic-source'), Path('/synthetic-app'), require_catalog_ready=ready)
            return state, runtime.call_count

    def test_stopped_captured_writers_without_restart_or_pg_activity_are_admitted(self):
        self.assertEqual(self.observe(), ('finalized', 0))

    def test_one_live_writer_blocks_even_when_database_looks_idle(self):
        for service, number in [('api', 2), ('worker', 3)]:
            with self.subTest(service=service):
                self.rows[number - 1] = row(service, number, active=True)
                with self.assertRaisesRegex(guard.Refusal, '^catalog_writer_drain_required$'):
                    self.observe()
                self.rows[number - 1] = row(service, number)

    def test_exited_writer_with_restart_policy_is_not_drained(self):
        self.rows[2] = row('worker', 3, restart='unless-stopped')
        with self.assertRaisesRegex(guard.Refusal, '^catalog_writer_drain_required$'):
            self.observe()

    def test_external_container_bound_to_target_database_refuses(self):
        extra = row('foreign-worker', 4, active=True)
        extra['Config']['Labels']['com.docker.compose.project'] = 'outside'
        self.rows.append(extra)
        with self.assertRaisesRegex(guard.Refusal, '^foreign_database_runtime_requires_controlled_cutover$'):
            self.observe()

    def test_containerized_cluster_must_be_fenced_even_if_stopped(self):
        for image, active, restart in [
            ('rancher/k3s:v1-fixture', True, 'no'),
            ('rancher/k3s@sha256:' + 'a'*64, False, 'unless-stopped'),
        ]:
            with self.subTest(image=image, active=active, restart=restart):
                extra = row('k3s', 4, active=active, restart=restart)
                extra['Config']['Image'] = image
                extra['Config']['Labels']['com.docker.compose.project'] = 'other'
                extra['Config']['Env'] = []
                self.rows.append(extra)
                with self.assertRaisesRegex(guard.Refusal, '^'+OTHER_COHORT+'$'):
                    self.observe()
                self.rows.pop()

    def test_replacement_of_stopped_containerized_cluster_refuses(self):
        old = row('k3s', 4)
        old['Config'].update(Image='rancher/k3s:v1-fixture', Labels={}, Env=[])
        new = copy.deepcopy(old)
        new['Id'] = f'{5:064x}'
        self.rows.append(old)
        with self.assertRaisesRegex(guard.Refusal, '^runtime_inventory_changed$'):
            self.observe(changed_rows=self.rows[:-1] + [new])

    def test_external_runtime_appearing_on_final_host_check_refuses(self):
        for ready in (False, True):
            with self.subTest(postflight=ready):
                if ready:
                    self.healthy_postflight()
                with self.assertRaisesRegex(guard.Refusal, '^'+OTHER_COHORT+'$'):
                    self.observe(ready=ready, host_checks=[None, guard.Refusal(OTHER_COHORT)])

    def test_0043_also_needs_maintenance_if_0040_is_already_ready(self):
        self.facts = facts(42, grants=True)
        self.rows[2] = row('worker', 3, active=True)
        with self.assertRaisesRegex(guard.Refusal, '^catalog_writer_drain_required$'):
            self.observe()

    def test_legacy_file_guard_wins_even_if_no_writers_are_running(self):
        self.facts['cutover'] = None
        with self.assertRaisesRegex(guard.Refusal, '^controlled_file_cutover_required$'):
            self.observe()

    def test_late_database_client_refuses(self):
        late = copy.deepcopy(self.facts)
        late['activity'] = [{'user': 'imbc_app'}]
        with self.assertRaisesRegex(guard.Refusal, '^catalog_database_drain_required$'):
            self.observe(final_facts=late)

    def test_prepared_transaction_refuses(self):
        self.facts['catalog']['prepared'] = True
        with self.assertRaisesRegex(guard.Refusal, '^catalog_database_drain_required$'):
            self.observe()

    def test_writer_replacement_between_observations_refuses(self):
        changed = [self.rows[0], self.rows[1], row('worker', 4)]
        with self.assertRaisesRegex(guard.Refusal, '^runtime_inventory_changed$'):
            self.observe(changed_rows=changed)

    def healthy_postflight(self):
        self.facts = facts(43, grants=True, file_grants=True)
        self.rows[1] = row('api', 2, active=True)
        self.rows[2] = row('worker', 3, active=True)
        self.facts['activity'] = [
            {'user': 'imbc_app', 'application': application, 'address': f'172.19.0.{number}'}
            for role, number in [('api', 2), ('worker', 3)] for application in ('imbc-api', f'imbc-{role}-queue')]

    def test_ready_requires_current_journal_and_both_compatible_runtime_roles(self):
        self.healthy_postflight()
        self.assertEqual(self.observe(ready=True), ('finalized', 2))
        self.rows.pop()
        with self.assertRaisesRegex(guard.Refusal, '^catalog_schema_not_ready$'):
            self.observe(ready=True)

    def test_ready_requires_actual_grants_and_backfill_not_only_matching_journal(self):
        for field, value in [('grantsReady', False), ('remaining', True), ('filePendingReady', False)]:
            with self.subTest(field=field):
                self.healthy_postflight()
                self.facts['catalog'][field] = value
                with self.assertRaisesRegex(guard.Refusal, '^catalog_schema_not_ready$'):
                    self.observe(ready=True)

    def test_inconsistent_0043_journal_is_refused(self):
        self.healthy_postflight()
        self.facts['catalog']['filePendingObjects'] = 'partial'
        with self.assertRaisesRegex(guard.Refusal, '^file_publication_journal_objects_mismatch$'):
            self.observe(ready=True)


class HostQuiescenceTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.proc = Path(directory.name)
        self.process(1, '/init.scope', 'systemd')

    def process(self, pid, group, comm='fixture', argv=()):
        p = self.proc / str(pid)
        p.mkdir(exist_ok=True)
        (p / 'cgroup').write_text('0::'+group+'\n')
        (p / 'comm').write_text(comm+'\n')
        if argv:
            (p / 'cmdline').write_bytes(b'\0'.join(argv)+b'\0')
        return p

    def observe(self, exit_code=1):
        with patch.object(guard.subprocess, 'run', return_value=SimpleNamespace(returncode=exit_code)):
            guard.assert_other_cohorts_absent(self.proc)

    def test_normal_docker_shim_and_workload_are_not_kubernetes(self):
        self.process(20, '/system.slice/docker.service', 'containerd-shim', (b'shim', b'-namespace', b'moby'))
        self.process(21, '/system.slice/docker-f1.scope', 'application')
        self.observe()

    def test_active_control_plane_refuses_even_without_detectable_pod(self):
        with self.assertRaisesRegex(guard.Refusal, '^'+OTHER_COHORT+'$'):
            self.observe(exit_code=0)

    def test_inaccessible_process_probe_refuses(self):
        with self.assertRaisesRegex(guard.Refusal, '^'+HOST_UNAVAILABLE+'$'):
            self.observe(exit_code=2)

    def test_residual_kube_pods_refuse_with_host_daemon_already_down(self):
        for path in (
            '/kubepods.slice/kubepods-burstable.slice/cri-containerd-pod.scope',
            '/kubepods/besteffort/pod-id',
            '/system.slice/k3s-agent.service/another-process',
        ):
            with self.subTest(path=path):
                self.process(44, path)
                with self.assertRaisesRegex(guard.Refusal, '^'+OTHER_COHORT+'$'):
                    self.observe()

    def test_kube_shim_without_a_kube_cgroup_still_refuses(self):
        self.process(44, '/system.slice/containerd.service', 'containerd-shim',
                     (b'shim', b'-namespace', b'k8s.io'))
        with self.assertRaisesRegex(guard.Refusal, '^'+OTHER_COHORT+'$'):
            self.observe()

    def test_ambiguous_shim_namespace_refuses(self):
        for argv in ((b'shim', b'-namespace=unknown'), (b'shim', b'-id', b'id'),
                     (b'shim', b'--namespace=moby', b'-namespace', b'k8s.io')):
            with self.subTest(argv=argv):
                self.process(44, '/system.slice/containerd.service', 'containerd-shim', argv)
                with self.assertRaisesRegex(guard.Refusal, '^'+OTHER_COHORT+'$'):
                    self.observe()

    def test_missing_or_unparseable_host_metadata_refuses(self):
        p = self.process(44, '/')
        for shape in (None, 'ambiguous', '0::/'+16384*'x'):
            with self.subTest(shape_type=type(shape).__name__):
                if shape is None:
                    (p / 'cgroup').unlink()
                else:
                    (p / 'cgroup').write_text(shape)
                with self.assertRaisesRegex(guard.Refusal, '^'+HOST_UNAVAILABLE+'$'):
                    self.observe()

    def test_host_docker_probe_does_not_request_sensitive_container_fields(self):
        plain = row('normal', 7)
        cluster = row('rke2', 8)
        cluster['Config'] = {'Image': 'rancher/rke2:fixture'}
        plain['Config'] = {'Image': 'generic:fixture'}
        with patch.object(guard, 'command', side_effect=[
            SimpleNamespace(stdout=plain['Id']+'\n'+cluster['Id']),
            SimpleNamespace(stdout=json.dumps(plain)+'\n'+json.dumps(cluster)),
        ]) as cmd:
            self.assertEqual(guard.containerized_cohort_inventory(), [cluster])
        docker_inspect = cmd.call_args.args[0]
        self.assertEqual(docker_inspect[:3], ['docker', 'inspect', '--format'])
        self.assertNotIn('Env', docker_inspect[3])
        self.assertNotIn('Health', docker_inspect[3])
        self.assertNotIn('Mounts', docker_inspect[3])

    def test_host_docker_probe_refuses_incomplete_image_identity(self):
        unknown = row('unknown', 4)
        unknown['Config'] = {'Image': None}
        with patch.object(guard, 'command', side_effect=[
            SimpleNamespace(stdout=unknown['Id']), SimpleNamespace(stdout=json.dumps(unknown)),
        ]), self.assertRaisesRegex(guard.Refusal, '^runtime_inventory_unavailable$'):
            guard.containerized_cohort_inventory()

    def test_host_observation_is_not_deployment_permission(self):
        out, err = io.StringIO(), io.StringIO()
        with (patch.object(guard.sys, 'argv', ['guard', '--host-quiescent', 'prepare']),
              patch.object(guard, 'local_docker_identity', return_value=IDENTITY) as identity,
              patch.object(guard, 'assert_other_cohorts_absent') as host,
              patch.object(guard, 'containerized_cohort_inventory', return_value=[]) as docker,
              patch.object(guard, 'check') as deploy,
              redirect_stdout(out), redirect_stderr(err)):
            self.assertEqual(guard.main(), 0)
        self.assertRegex(out.getvalue(), r'^IMBC_HOST_QUIESCENCE=observed scope=kubernetes_runtime_only phase=prepare '
                         r'observed_at=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ boot_id='+BOOT+
                         ' docker_id='+ENGINE+r' guard_sha256=[a-f0-9]{64}\n$')
        self.assertFalse(err.getvalue())
        self.assertEqual((identity.call_count, host.call_count, docker.call_count, deploy.call_count), (2, 2, 2, 0))

    def test_host_observation_rejects_changed_docker_cohort(self):
        row_new = {'Id': 1, 'Config': {'Image': 'rancher/k3s:fixture'}, 'State': {'Status': 'exited',
            'Running': False, 'Restarting': False, 'Pid': 0}, 'HostConfig': {'RestartPolicy': {'Name': 'no'}}}
        out, err = io.StringIO(), io.StringIO()
        with (patch.object(guard.sys, 'argv', ['guard', '--host-quiescent', 'final']),
              patch.object(guard, 'local_docker_identity', return_value=IDENTITY),
              patch.object(guard, 'assert_other_cohorts_absent'),
              patch.object(guard, 'containerized_cohort_inventory', side_effect=[[], [row_new]]),
              redirect_stdout(out), redirect_stderr(err)):
            self.assertEqual(guard.main(), 1)
        self.assertFalse(out.getvalue())
        self.assertEqual(err.getvalue(), 'IMBC_HOST_QUIESCENCE=refused code=runtime_inventory_changed\n')

    def test_host_observation_rejects_different_daemon_or_boot(self):
        for change in ((ENGINE, ENGINE, *IDENTITY[2:]), (BOOT, BOOT, *IDENTITY[2:])):
            with (self.subTest(change=change), patch.object(guard.sys, 'argv', ['guard', '--host-quiescent', 'reconcile']),
                  patch.object(guard, 'local_docker_identity', side_effect=[IDENTITY, change]),
                  patch.object(guard, 'assert_other_cohorts_absent'),
                  patch.object(guard, 'containerized_cohort_inventory', return_value=[]),
                  redirect_stdout(io.StringIO()) as out, redirect_stderr(io.StringIO()) as err):
                self.assertEqual(guard.main(), 1)
                self.assertFalse(out.getvalue())
                self.assertIn('local_docker_identity_changed', err.getvalue())

    def test_docker_commands_ignore_nonlocal_cli_context_and_transport(self):
        with (patch.dict(guard.os.environ, {'DOCKER_CONTEXT': 'review-sandbox', 'DOCKER_HOST': 'ssh://nonlocal.local',
                                           'DOCKER_TLS_VERIFY': '1', 'DOCKER_API_VERSION': '1.24'}),
              patch.object(guard.subprocess, 'run',
                           return_value=SimpleNamespace(returncode=0, stdout='', stderr='')) as run):
            guard.command(['docker', 'inspect', 'fixture'])
        self.assertEqual(run.call_args.args[0], ['docker', '--host', 'unix:///run/docker.sock', 'inspect', 'fixture'])
        self.assertTrue(guard.DOCKER_OVERRIDES.isdisjoint(run.call_args.kwargs['env']))
        self.assertEqual(run.call_args.kwargs['env']['COMPOSE_PROJECT_NAME'], 'imbc')

    def test_local_docker_socket_is_held_by_the_visible_systemd_dockerd(self):
        real_lstat = Path.lstat
        with TemporaryDirectory() as directory:
            proc = Path(directory)
            identity_file = proc/'host-pid-ns'
            identity_file.touch()
            for pid in ('1', 'self', '91'):
                (proc/pid/'ns').mkdir(parents=True)
                (proc/pid/'ns/pid').symlink_to(identity_file)
            (proc/'1/comm').write_text('systemd\n')
            (proc/'91/comm').write_text('dockerd\n')
            (proc/'91/status').write_text('Name:\tdockerd\nUid:\t0\t0\t0\t0\n')
            (proc/'91/stat').write_text('91 (dockerd) S '+18*'0 '+'123\n')
            (proc/'91/fd').mkdir()
            held = proc/'91/fd/3'
            held.symlink_to('socket:[80]')
            (proc/'sys/kernel/random').mkdir(parents=True)
            (proc/'sys/kernel/random/boot_id').write_text(BOOT+'\n')
            (proc/'net').mkdir()
            endpoint = proc/'docker.sock'
            (proc/'net/unix').write_text('a: 00000001 00000000 00010000 0001 01 80 '+str(endpoint)+'\n')
            def shape(path, *args, **kwargs):
                if path == endpoint:
                    return SimpleNamespace(st_mode=stat.S_IFSOCK, st_uid=0, st_dev=1, st_ino=2)
                return real_lstat(path, *args, **kwargs)
            def response(args):
                return SimpleNamespace(stdout='91\n' if args[0] == 'systemctl' else ENGINE+'\n')
            with (patch.object(guard.os, 'geteuid', return_value=0), patch.object(Path, 'lstat', shape),
                  patch.object(guard, 'command', side_effect=response)):
                self.assertEqual(guard.local_docker_identity(proc, endpoint), IDENTITY)
                held.unlink()
                with self.assertRaisesRegex(guard.Refusal, '^local_docker_identity_unverified$'):
                    guard.local_docker_identity(proc, endpoint)
                held.symlink_to('socket:[80]')
                (proc/'self/ns/pid').unlink()
                alternate = proc/'other-pid-ns'
                alternate.touch()
                (proc/'self/ns/pid').symlink_to(alternate)
                with self.assertRaisesRegex(guard.Refusal, '^local_docker_identity_unverified$'):
                    guard.local_docker_identity(proc, endpoint)


if __name__ == '__main__':
    unittest.main()
