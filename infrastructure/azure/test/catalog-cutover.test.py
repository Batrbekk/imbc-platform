"""Synthetic Docker snapshots for the host guard; no host Docker/DB mutations."""
import copy
import importlib.util
import json
from pathlib import Path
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
    def setUp(self):
        self.rows = [row('postgres', 1, active=True), row('api', 2), row('worker', 3)]
        self.facts = facts()

    def observe(self, *, ready=False, final_facts=None, changed_rows=None):
        with (patch.object(guard, 'installed_journal', return_value=(JOURNAL, ENTRIES)),
              patch.object(guard, 'command', return_value=SimpleNamespace(stdout=json.dumps(MODEL))),
              patch.object(guard, 'docker_inventory', side_effect=[self.rows, self.rows, changed_rows or self.rows]),
              patch.object(guard, 'persisted_volumes', return_value=[{'Name': VOLUME}]),
              patch.object(guard, 'assert_other_cohorts_absent'),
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


if __name__ == '__main__':
    unittest.main()
