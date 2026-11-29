#!/usr/bin/env python3
"""NFR-11: local export of reviewed immutable blobs for the staging activation, never run as root."""
from pathlib import Path
import hashlib, json, os, re, subprocess, sys

ROOT=Path(__file__).resolve().parents[2]
FILES=(
    'compose.yaml','compose.azure.yaml','infrastructure/azure/sync-realm.py','infrastructure/keycloak/imbc-realm.json',
    'scripts/portal-qa/staging-admin-api-scope.py','scripts/portal-qa/qa-target.mjs','scripts/portal-qa/owned-activation.mjs',
    'scripts/portal-qa/browser.mjs','scripts/portal-qa/manufacturer-request/stage-scope.py',
    'scripts/portal-qa/manufacturer-request/stage-scope.mjs','scripts/portal-qa/manufacturer-request/run.mjs',
    'scripts/portal-qa/manufacturer-request/profile.mjs','scripts/portal-qa/synthetic-catalog/staging.py',
    'scripts/portal-qa/synthetic-catalog/owner.sql','scripts/portal-qa/synthetic-catalog/fixture.mjs',
    'scripts/portal-qa/observer-invitation.mjs', 'scripts/portal-qa/lps-director.mjs',
    'apps/api/src/modules/health/health.controller.ts', 'apps/api/src/modules/health/qa-instance.ts',
)
def main(rev):
    if os.geteuid()==0 or not re.fullmatch('[a-f0-9]{40}',rev):raise ValueError('invalid local invocation')
    def git(*args):
        return subprocess.run(['/usr/bin/git','-C',str(ROOT),*args],check=True,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=15).stdout
    if git('rev-parse','--verify',rev+'^{commit}').decode().strip()!=rev:raise ValueError('unresolved revision')
    return {'revision':rev,'files':{path:hashlib.sha256(git('cat-file','blob',rev+':'+path)).hexdigest() for path in FILES}}
if __name__=='__main__':
    try:
        if len(sys.argv)!=2:raise ValueError()
        print(json.dumps(main(sys.argv[1]),sort_keys=True,separators=(',',':')))
    except (ValueError,OSError,subprocess.SubprocessError):sys.exit('QA receipt requires a local reviewed commit')
