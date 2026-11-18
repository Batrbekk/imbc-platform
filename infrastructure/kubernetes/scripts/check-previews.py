#!/usr/bin/env python3
"""Render inventory only. This command has no cluster or apply mode."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import yaml

ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / 'software.lock.json').read_text())
APPLICATIONS = {'imbc-api', 'imbc-worker', 'imbc-web'}
PREVIEW_IMAGES = {'imbc-api:configuration-required', 'imbc-web:configuration-required',
                  'imbc-keycloak:configuration-required'}
EXPECTED_PHASES = {'dev': {'imbc-buckets', 'imbc-migrate'}, 'production': {'imbc-migrate'}}


def demand(result, message):
    if not result:
        raise ValueError(message)


def child(args, source=None):
    return subprocess.run(args, input=source, capture_output=True, check=True, text=True).stdout


def check(profile, rendered):
    objects = [obj for obj in yaml.safe_load_all(rendered) if obj is not None]
    by_key = {(obj['kind'], obj['metadata']['name']): obj for obj in objects}
    demand(len(by_key) == len(objects), f'{profile}: manifest identity collision')
    demand(all(('Deployment', name) in by_key for name in APPLICATIONS), f'{profile}: missing core workloads')
    demand({name for (kind, name) in by_key if kind == 'Job'} == EXPECTED_PHASES[profile], f'{profile}: changed job scope')
    demand(not any(kind in {'Secret', 'Ingress', 'Gateway'} for kind, _ in by_key), f'{profile}: no live secrets or public edge')
    demand(not any('clamav' in name.lower() for _, name in by_key), f'{profile}: old scanner has no place in the no-scan release')
    for (kind, name), obj in by_key.items():
        if kind == 'Service':
            spec = obj['spec']
            demand(spec.get('type', 'ClusterIP') == 'ClusterIP' and not spec.get('externalIPs') and
                   not any('nodePort' in p for p in spec['ports']), f'{profile}: {name} must stay private')
        for container in obj.get('spec', {}).get('template', {}).get('spec', {}).get('containers', []):
            image = container['image']
            demand(image in PREVIEW_IMAGES or re.fullmatch(r'[^@\s]+@sha256:[0-9a-f]{64}', image),
                   f'{profile}: application placeholder and digest boundary changed')
            if name in APPLICATIONS | {'imbc-migrate'}:
                demand(image in PREVIEW_IMAGES,
                       f'{profile}: runnable application or migration image belongs in the approved sealed bundle')
    worker = by_key['Deployment', 'imbc-worker']['spec']['template']['spec']['containers'][0]
    demand(worker['args'] == ['node', 'dist/worker.js'] and 'command' not in worker, f'{profile}: worker boot entry drift')
    configs = [obj['data'] for (kind, name), obj in by_key.items() if kind == 'ConfigMap' and name.startswith('imbc-config-')]
    demand(len(configs) == 1 and configs[0]['DEV_FIXED_OTP_ENABLED'] == 'false', f'{profile}: fixed OTP must stay disabled')
    demand(not any(key.startswith('CLAMAV_') for key in configs[0]), f'{profile}: legacy scanner configuration')
    if profile == 'production':
        demand(not any(kind == 'StatefulSet' for kind, _ in by_key), 'production: databases and object store require approved external values')
        demand(configs[0]['DEPLOYMENT_ENV'] == 'production' and configs[0]['COOKIE_SECURE'] == 'true',
               'production: secure runtime is required')
        demand(configs[0]['PUBLIC_URL'].endswith('.invalid'), 'production: live values must stay outside this preview')
    else:
        demand(all(('StatefulSet', name) in by_key for name in ('imbc-postgres', 'imbc-rustfs')), 'dev: private stateful preview missing')
        demand(('Service', 'mailpit') in by_key, 'dev: private synthetic mail preview missing')
    return len(objects)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--kubectl', default='kubectl')
    parser.add_argument('--kubeconform', default='kubeconform')
    parser.add_argument('--structural-only', action='store_true', help='Permit a local Kustomize preview with no schema/version claim')
    args = parser.parse_args()
    version = json.loads(child([args.kubectl, 'version', '--client', '-o', 'json']))['clientVersion']['gitVersion']
    if not args.structural_only:
        demand(version == LOCK['tools']['kubectl']['version'], 'exact locked kubectl required')
        conform_version = child([args.kubeconform, '-v']).strip()
        demand(conform_version == LOCK['tools']['kubeconform']['version'], 'exact locked kubeconform required')
    for profile in ('dev', 'production'):
        source = child([args.kubectl, 'kustomize', str(ROOT / 'overlays' / profile), '--load-restrictor', 'LoadRestrictionsNone'])
        count = check(profile, source)
        if not args.structural_only:
            child([args.kubeconform, '-strict', '-summary', '-kubernetes-version', LOCK['kubernetesVersion']], source)
        print(f'{profile}: {count} structural objects; ' + ('schema unverified' if args.structural_only else 'strict schema passed'))
    print(f'Kubectl {version}; preview only. No cluster connection, release approval or deployment.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, subprocess.CalledProcessError, OSError) as error:
        # Do not echo values extracted from configuration or a child diagnostic.
        print(str(error) if isinstance(error, ValueError) else 'Infrastructure verifier prerequisites or source unavailable.')
        raise SystemExit(1) from None
