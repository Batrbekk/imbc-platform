"""Exercise the exact staging activation and notification facts on the disposable local databases."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys

SCRIPT = Path(__file__).with_name('stage-scope.py')
spec = importlib.util.spec_from_file_location('manufacturer_stage_scope', SCRIPT)
scope = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scope)


def main():
    if sys.platform != 'darwin' or any(k in os.environ for k in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG')):
        raise ValueError('expected local Docker Desktop')
    if subprocess.check_output(['docker', 'context', 'show'], text=True, stderr=subprocess.DEVNULL,
                               timeout=8).strip() != 'desktop-linux':
        raise ValueError('unexpected Docker context')
    wire = json.load(sys.stdin)
    phase = wire.get('phase')
    field = 'requestId' if phase == 'notices' else 'subject'
    extra = {'imbcMailbox'} if phase == 'notices' else set()
    if (set(wire) != {'project', 'runId', 'bin', field, 'phase'} | extra or
            not re.fullmatch(r'portalmfrqa_[0-9a-f]{12}', wire['project']) or
            not re.fullmatch(scope.ANY_UUID, wire[field]) or
            phase not in ('invited', 'activated', 'notices')):
        raise ValueError('unexpected local proof input')
    identity = scope.identity(wire['runId'], wire['bin'])
    postgres = wire['project'] + '-postgres-1'
    # The caller has already checked the exact disposable Compose project/namespaces.
    # Re-check this connection belongs to its own local Compose project before reading.
    label = subprocess.check_output(['docker', 'inspect', '--format',
                                     '{{index .Config.Labels "com.docker.compose.project"}}', postgres],
                                    text=True, stderr=subprocess.DEVNULL, timeout=8).strip()
    if label != wire['project']:
        raise ValueError('unexpected local database')

    queried = []
    def sql(database, query, variables):
        args = ['docker', 'exec', '-i', postgres, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                '-v', 'VERBOSITY=verbose', '-U', 'imbc', '-d', database]
        for key, value in variables.items():
            args.extend(['-v', key + '=' + value])
        response = subprocess.run(args, input="begin read only;set local statement_timeout='4s';"+query+";rollback;\n",
                                  text=True, capture_output=True, timeout=10)
        if response.returncode:
            state = re.search(r'ERROR:\s+([0-9A-Z]{5}):', response.stderr)
            raise RuntimeError(database + '_sql_' + (state[1] if state else 'failed'))
        result = response.stdout.strip()
        queried.append((database, result))
        return result

    if phase == 'notices':
        if type(wire['imbcMailbox']) is not bool:
            raise ValueError('unexpected local mailbox flag')
        mailbox = scope.QA_MAILBOX if wire['imbcMailbox'] else None
        print(json.dumps(scope.counts(sql, identity, wire['requestId'], mailbox), separators=(',', ':')))
        return
    subject_hash = hashlib.sha256(wire['subject'].encode('ascii')).hexdigest()
    accepted = scope.subject(sql, identity, subject_hash)
    if wire['phase'] == 'invited':
        if not accepted:
            raise RuntimeError(queried[-1][0] + '_fresh_identity_refused')
        if scope.subject(sql, identity, '0' * 64):
            raise RuntimeError('wrong_subject_accepted')
    elif accepted:
        raise ValueError('already activated signing was accepted')
    print('ok')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Never print an identity, token, database result or command arguments.
        kind = str(error) if type(error) is RuntimeError and re.fullmatch('[A-Za-z0-9_]{1,72}',str(error)) else type(error).__name__
        print('Local staging fact failed: ' + kind, file=sys.stderr)
        sys.exit(1)
