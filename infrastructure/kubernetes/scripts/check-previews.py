#!/usr/bin/env python3
"""Render inventory only. This command has no cluster or apply mode."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
from tempfile import TemporaryDirectory
import yaml

ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / 'software.lock.json').read_text())
APPLICATIONS = {'imbc-api', 'imbc-worker', 'imbc-web'}
PREVIEW_IMAGES = {f'registry.configuration-required.invalid/imbc/{name}:preview' for name in ('api', 'web', 'keycloak')}
EXPECTED_PHASES = {'dev': {'imbc-buckets', 'imbc-migrate'}, 'production': {'imbc-migrate'}}
INVALID_FIELD = 'imbcSchemaUnknownControl'
CONTROL = {
    'apiVersion': 'apps/v1', 'kind': 'Deployment', 'metadata': {'name': 'imbc-strict-schema-control'},
    'spec': {
        'replicas': 0,
        'selector': {'matchLabels': {'app': 'imbc-strict-schema-control'}},
        'template': {
            'metadata': {'labels': {'app': 'imbc-strict-schema-control'}},
            'spec': {'containers': [{
                'name': 'control', 'image': 'registry.configuration-required.invalid/imbc/control:preview',
                'imagePullPolicy': 'Never',
            }]},
        },
    },
}


def demand(result, message):
    if not result:
        raise ValueError(message)


def child(args, source=None):
    return subprocess.run(args, input=source, capture_output=True, check=True, text=True).stdout


def local_bytes(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        demand(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), 'Schema input must be a regular local file')
        content = stream.read(limit + 1)
    demand(0 < len(content) <= limit, 'Schema input is empty or exceeds the file limit')
    return content


def distinct_object(pairs):
    result = dict(pairs)
    demand(len(result) == len(pairs), 'Schema input contains a duplicate JSON key')
    return result


def require_local_refs(root):
    pending = [root]
    while pending:
        obj = pending.pop()
        if isinstance(obj, dict):
            for key, value in obj.items():
                if key in ('$ref', '$dynamicRef', '$recursiveRef'):
                    demand(isinstance(value, str) and value.startswith('#'), 'Schema contains a nonlocal reference')
                elif isinstance(value, (dict, list)):
                    pending.append(value)
        elif isinstance(obj, list):
            pending.extend(obj)


def load_corpus(manifest_path, expected_sha, destination):
    demand(manifest_path is not None and manifest_path.is_absolute() and
           isinstance(expected_sha, str) and re.fullmatch(r'[0-9a-f]{64}', expected_sha),
           'Strict verification requires an absolute local schema manifest and its independently approved SHA-256')
    manifest = local_bytes(manifest_path, 128 * 1024)
    demand(hashlib.sha256(manifest).hexdigest() == expected_sha, 'Schema manifest SHA-256 mismatch')
    data = json.loads(manifest, object_pairs_hook=distinct_object)
    demand(isinstance(data, dict) and set(data) == {'version', 'kubernetesVersion', 'variant', 'files'} and
           data['version'] == 1, 'Schema manifest format mismatch')
    demand(data['kubernetesVersion'] == LOCK['kubernetesVersion'], 'Schema Kubernetes version mismatch')
    demand(data['variant'] == 'standalone-strict', 'Schema strict variant mismatch')
    entries = data['files']
    demand(isinstance(entries, dict) and 0 < len(entries) <= 128, 'Schema manifest must list the approved local JSON files')
    total = 0
    for name, digest in entries.items():
        demand(re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,126}\.json', name) and
               isinstance(digest, str) and re.fullmatch(r'[0-9a-f]{64}', digest), 'Invalid schema filename or checksum')
        content = local_bytes(manifest_path.parent / name, 8 * 1024 * 1024)
        total += len(content)
        demand(total <= 64 * 1024 * 1024, 'Schema corpus exceeds the total byte limit')
        demand(hashlib.sha256(content).hexdigest() == digest, 'Schema file SHA-256 mismatch')
        schema = json.loads(content, object_pairs_hook=distinct_object)
        demand(isinstance(schema, dict), 'Schema must be a JSON object')
        require_local_refs(schema)
        (destination / name).write_bytes(content)


def strict_schema(kubeconform, source, corpus):
    # One explicit local location replaces kubeconform's mutable default remote catalog.
    location = str(corpus / '{{.ResourceKind}}{{.KindSuffix}}.json')
    child([kubeconform, '-strict', '-summary', '-kubernetes-version', LOCK['kubernetesVersion'],
           '-schema-location', location], source)


def qualify_strict(kubeconform, corpus):
    strict_schema(kubeconform, yaml.safe_dump(CONTROL), corpus)
    invalid = {**CONTROL, 'spec': {**CONTROL['spec'], INVALID_FIELD: True}}
    try:
        strict_schema(kubeconform, yaml.safe_dump(invalid), corpus)
    except subprocess.CalledProcessError as error:
        diagnostic = (error.stdout or '') + '\n' + (error.stderr or '')
        demand(error.returncode == 1 and INVALID_FIELD in diagnostic and
               re.search(r'additional\s*propert|unknown\s*field|not\s+allowed', diagnostic, re.IGNORECASE),
               'Strict schema negative control did not report validation of the unknown Deployment field')
        return
    raise ValueError('Strict schema negative control accepted an unknown Deployment field')


def check(profile, rendered):
    objects = [obj for obj in yaml.safe_load_all(rendered) if obj is not None]
    by_key = {(obj['kind'], obj['metadata']['name']): obj for obj in objects}
    demand(len(by_key) == len(objects), f'{profile}: manifest identity collision')
    demand(all(('Deployment', name) in by_key for name in APPLICATIONS), f'{profile}: missing core workloads')
    demand({name for (kind, name) in by_key if kind == 'Job'} == EXPECTED_PHASES[profile], f'{profile}: changed job scope')
    demand(not any(kind in {'Secret', 'Ingress', 'Gateway'} for kind, _ in by_key), f'{profile}: no live secrets or public edge')
    demand(not any('clamav' in name.lower() for _, name in by_key), f'{profile}: old scanner has no place in the no-scan release')
    for (kind, name), obj in by_key.items():
        if kind in {'Deployment', 'StatefulSet'}:
            demand(obj['spec'].get('replicas') == 0, f'{profile}: {name} must not start in preview')
        if kind == 'Job':
            demand(obj['spec'].get('suspend') is True and
                   'argocd.argoproj.io/hook' not in obj['metadata'].get('annotations', {}),
                   f'{profile}: {name} must be suspended with no Argo hook')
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
            if image in PREVIEW_IMAGES:
                demand(container.get('imagePullPolicy') == 'Never', f'{profile}: preview image pulls must stay disabled')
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
    parser.add_argument('--schema-manifest', type=Path, default=os.environ.get('IMBC_KUBE_SCHEMA_MANIFEST') or None)
    parser.add_argument('--schema-manifest-sha256', default=os.environ.get('IMBC_KUBE_SCHEMA_MANIFEST_SHA256') or None)
    parser.add_argument('--structural-only', action='store_true', help='Permit a local Kustomize preview with no schema/version claim')
    args = parser.parse_args()
    with TemporaryDirectory(prefix='imbc-preview-schemas-') as cache:
        corpus = Path(cache)
        if not args.structural_only:
            load_corpus(args.schema_manifest, args.schema_manifest_sha256, corpus)
        version = json.loads(child([args.kubectl, 'version', '--client', '-o', 'json']))['clientVersion']['gitVersion']
        if not args.structural_only:
            demand(version == LOCK['tools']['kubectl']['version'], 'exact locked kubectl required')
            conform_version = child([args.kubeconform, '-v']).strip()
            demand(conform_version == LOCK['tools']['kubeconform']['version'], 'exact locked kubeconform required')
            qualify_strict(args.kubeconform, corpus)
        for profile in ('dev', 'production'):
            source = child([args.kubectl, 'kustomize', str(ROOT / 'overlays' / profile), '--load-restrictor', 'LoadRestrictionsNone'])
            count = check(profile, source)
            if not args.structural_only:
                strict_schema(args.kubeconform, source, corpus)
            print(f'{profile}: {count} structural objects; ' + ('schema unverified' if args.structural_only else 'strict schema passed'))
    print(f'Kubectl {version}; preview only. No cluster connection, release approval or deployment.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, subprocess.CalledProcessError, OSError) as error:
        # Do not echo values extracted from configuration or a child diagnostic.
        print(str(error) if isinstance(error, ValueError) else 'Infrastructure verifier prerequisites or source unavailable.')
        raise SystemExit(1) from None
