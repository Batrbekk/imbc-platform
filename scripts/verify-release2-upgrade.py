"""Verify sealed snapshots from the synthetic two-image migration rehearsal.

This reads files and local Git objects. It never launches a migrator or
connects to a database; the execution receipt must bind those actions separately.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

R1 = 'bb967a10450162406eaddafc2361457e35237b48'
R2 = 'e8f16925196e149220a3f7dca6e7421767c68ff6'
HEX = re.compile('[a-f0-9]{64}')
DB = re.compile('imbc_r2_upgrade_[a-f0-9]{16}')
UINT = re.compile('[1-9][0-9]{0,19}')
EPOCH = re.compile('[1-9][0-9]{12}')
GIT_ENV = {
    'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent',
    'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1',
    'GIT_NO_LAZY_FETCH': '1', 'GIT_NO_REPLACE_OBJECTS': '1',
    'GIT_ALLOW_PROTOCOL': '', 'GIT_TERMINAL_PROMPT': '0',
}
CHECKS = frozenset({
    'verifiedVisible', 'draftHidden', 'sevenVerifiedSections', 'catalogRegionFacet',
    'surveyReportBound', 'surveyNoticeLinked',
    'currentRequestLinked', 'legacyMappedAndUnresolved', 'currentFixtureNdaLinked',
    'quiescentFixtureQueue', 'restrictedAppRole',
})
MINIMUM = {
    'accounts': 5, 'profiles': 2, 'sections': 7, 'sectionRevisions': 7,
    'catalog': 1, 'catalogSectionLinks': 7, 'catalogFacets': 1, 'dueDiligence': 1, 'files': 7,
    'fileVersions': 7, 'survey': 1, 'surveyOperations': 1, 'surveyPublication': 1,
    'surveyOutbox': 1, 'legacyImbcSource': 1, 'legacyOperatorSource': 1,
    'legacyCaptures': 2, 'legacyMappings': 2, 'operatorRequests': 2,
    'operatorParties': 2, 'requestOperations': 1, 'requestOutbox': 1, 'policyRules': 83,
    'ndaVersions': 1, 'accountNda': 2, 'profileNda': 2, 'audit': 1, 'queueJobs': 1,
}
OPTIONAL = frozenset({'imbcRequests', 'ndaBridge'})


class Refused(ValueError):
    pass


def require(condition, code):
    if not condition:
        raise Refused(code)


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def sha(data):
    return hashlib.sha256(data).hexdigest()


def object_entries(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out, 'duplicate-json-key')
        out[key] = value
    return out


def parse(raw):
    return json.loads(raw, object_pairs_hook=object_entries)


def source_journal(repo, revision, count, last_tag):
    def read(name):
        return subprocess.check_output(
            ['/usr/bin/git', '--no-replace-objects', '-C', str(repo), 'cat-file', 'blob',
             revision + ':apps/api/drizzle/' + name],
            env=GIT_ENV, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15,
        )

    entries = parse(read('meta/_journal.json'))['entries']
    require(len(entries) == count and entries[-1]['tag'] == last_tag, 'source-journal-shape')
    rows = []
    for index, entry in enumerate(entries):
        tag, when = entry['tag'], entry['when']
        require(type(entry['idx']) is int and entry['idx'] == index
                and re.fullmatch(r'[0-9]{4}_[a-z0-9_]+', tag)
                and tag.startswith(f'{index:04d}_') and type(when) is int
                and matches(EPOCH, str(when)) and (not rows or when > int(rows[-1][1])),
                'source-journal-order')
        rows.append([sha(read(tag + '.sql')), str(when)])
    return rows


def snapshot(path, pins):
    require(path.is_file() and not path.is_symlink(), 'snapshot-file')
    with path.open('rb') as stream:
        raw = stream.read(65537)
    require(len(raw) <= 65536, 'snapshot-size')
    value = parse(raw)
    require(isinstance(value, dict) and set(value) == {'schema', 'database', 'journal', 'groups', 'checks'}
            and value['schema'] == 'imbc.release2-upgrade-snapshot.v1', 'snapshot-schema')
    db, checks, journal, groups = (value[k] for k in ('database', 'checks', 'journal', 'groups'))
    require(isinstance(db, dict) and set(db) == {'name','oid','systemId','majorVersion'}
            and db['majorVersion'] == 18 and matches(DB, db['name']) and matches(UINT, db['oid'])
            and matches(UINT, db['systemId']), 'database-identity')
    require(isinstance(checks, dict) and set(checks) == CHECKS, 'fixture-check-set')
    for key in sorted(CHECKS):
        require(checks[key] is True, 'fixture-' + key)
    require(isinstance(journal, list) and len(journal) == len(pins), 'journal-count')
    prior = 0
    for row, pin in zip(journal, pins, strict=True):
        require(isinstance(row, list) and len(row) == 3 and type(row[0]) is int and row[0] > prior
                and row[1:] == pin, 'journal-content')
        prior = row[0]
    require(isinstance(groups, dict) and MINIMUM.keys() <= groups.keys() <= MINIMUM.keys() | OPTIONAL,
            'group-set')
    for name, row in groups.items():
        require(isinstance(row, dict) and set(row) == {'count', 'sha256'} and type(row['count']) is int
                and MINIMUM.get(name, 1) <= row['count'] <= 100000 and matches(HEX, row['sha256'])
                and row['sha256'] != sha(b''), 'group-' + name)
    require(groups['policyRules']['count'] == 83, 'policy-baseline-count')
    return value, sha(raw)


def verify(repo, paths):
    expected_r1 = source_journal(repo, R1, 44, '0043_file_publication_pending')
    expected_r2 = source_journal(repo, R2, 61, '0060_forecast_imbc_staff_read')
    require(expected_r1 == expected_r2[:44], 'source-prefix')
    (before, before_sha), (after, after_sha), (replay, replay_sha) = [
        snapshot(path, pins) for path, pins in zip(paths, (expected_r1, expected_r2, expected_r2), strict=True)
    ]
    require(before['database'] == after['database'] == replay['database'], 'different-database')
    require(before['journal'] == after['journal'][:44], 'baseline-journal-rewritten')
    require(after['journal'] == replay['journal'], 'replay-journal-changed')
    for name in sorted(before['groups'].keys() | after['groups'].keys() | replay['groups'].keys()):
        require(before['groups'].get(name) == after['groups'].get(name) == replay['groups'].get(name),
                'facts-changed-' + name)
    return {
        'schema': 'imbc.release2-upgrade-snapshot-comparison.v1',
        'sourceRevisions': [R1, R2], 'snapshotSha256': [before_sha, after_sha, replay_sha],
        'migrationSteps': [44, 61, 61], 'samePostgres18Database': True,
        'journalMatchesExactSql': True, 'originalJournalUnchanged': True,
        'verifiedFactGroups': sorted(before['groups']), 'replayUnchanged': True,
        'syntheticOnly': True, 'imageExecutionBoundByThisProof': False,
        'targetDeploymentAuthorized': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, type=Path)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('replay', type=Path)
    args = parser.parse_args()
    try:
        result = verify(args.repo, (args.before, args.after, args.replay))
        print(json.dumps(result, sort_keys=True))
        return 0
    except Refused as exc:
        print('Upgrade snapshot comparison refused: ' + str(exc), file=sys.stderr)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, UnicodeError):
        print('Upgrade snapshot comparison refused: invalid input or unavailable source', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
