#!/usr/bin/env python3
"""Run the opt-in browser scenario in a fresh, egress-isolated Docker Desktop project."""
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
LABEL = 'com.docker.compose.project='
VARS = ('HOME', 'PATH', 'USER', 'TMPDIR', 'LANG')
PROXY = '''events {}
stream {
  server { listen 8080; proxy_pass nginx:80; }
  server { listen 8025; proxy_pass mailpit:8025; }
}
'''


def command(args, environment, *, check=True, timeout=120):
    result = subprocess.run(args, cwd=REPO, env=environment, text=True, capture_output=True, timeout=timeout)
    if result.returncode and check:
        raise RuntimeError('Command failed: ' + args[0] + ' (' + str(result.returncode) + ')')
    return result


def get_ports():
    with socket.socket() as api, socket.socket() as mail:
        api.bind(('127.0.0.1', 0))
        mail.bind(('127.0.0.1', 0))
        return api.getsockname()[1], mail.getsockname()[1]


def private_file(path, contents):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as out:
        out.write(contents)


def wait_ready(app, mail, project, environment):
    local = build_opener(ProxyHandler({}))
    for _ in range(80):
        try:
            with local.open(app + '/api/health/ready', timeout=2) as response:
                if response.status != 200 or json.load(response)['status'] != 'ok':
                    continue
            with local.open(mail + '/api/v1/info', timeout=2) as response:
                if response.status == 200:
                    health = command(['docker', 'inspect', '--format', '{{.State.Health.Status}}',
                                      project + '-worker-1'], environment)
                    if health.stdout.strip() == 'healthy':
                        return
        except (URLError, TimeoutError, ValueError, KeyError):
            pass
        time.sleep(1)
    raise RuntimeError('Disposable services did not become ready')


def main():
    if sys.argv[1:] or os.environ.get('PORTAL_WRITE_CASE') != 'manufacturer-request':
        raise RuntimeError('Set PORTAL_WRITE_CASE=manufacturer-request to opt in')
    revision = os.environ.get('PORTAL_MFR_MATRIX_REVISION', '')
    if revision and not re.fullmatch(r'[a-f0-9]{40}', revision):
        raise RuntimeError('Expected the full immutable local candidate revision')
    storage = os.environ.get('PORTAL_MFR_EPHEMERAL_STORAGE', 'disk')
    if storage not in ('disk', 'memory'):
        raise RuntimeError('Choose disk or memory for private rehearsal volumes')
    matrix_cases = os.environ.get('PORTAL_MFR_MATRIX_CASES', '')
    selected = matrix_cases.split(',') if matrix_cases else []
    if selected and (not revision or len(set(selected)) != len(selected) or any(v not in (
            'manufacturer-profile-review', 'anonymous-manufacturer-inquiry', 'confirmed-cooperation', 'manufacturer-survey') for v in selected)):
        raise RuntimeError('Expected explicitly named, nonduplicate manufacturer cases for an immutable local candidate')
    copy = os.environ.get('PORTAL_QA_TEST_IMBC_COPY', '0')
    if copy not in ('0', '1'):
        raise RuntimeError('PORTAL_QA_TEST_IMBC_COPY must be 0 or 1')
    if sys.platform != 'darwin' or any(k in os.environ for k in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'COMPOSE_FILE')):
        raise RuntimeError('A local Docker Desktop socket is required')
    environment = {name: os.environ[name] for name in VARS if name in os.environ}
    chrome = Path(os.environ.get('PORTAL_CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'))
    if not chrome.is_absolute() or not chrome.is_file() or chrome.name != 'Google Chrome':
        raise RuntimeError('Set PORTAL_CHROME to Chrome installed on this Mac')
    if command(['codesign', '-v', '-R=identifier "com.google.Chrome"', str(chrome)], environment, check=False).returncode:
        raise RuntimeError('A signed Google Chrome binary is required')
    module = os.environ.get('PORTAL_PLAYWRIGHT_MODULE')
    if not module or not Path(module).is_absolute() or not Path(module).is_file():
        raise RuntimeError('Set PORTAL_PLAYWRIGHT_MODULE to a local Playwright index.mjs')
    if command(['docker', 'context', 'show'], environment).stdout.strip() != 'desktop-linux':
        raise RuntimeError('Select the local Docker Desktop context')
    endpoint = command(['docker', 'context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}'], environment)
    if not endpoint.stdout.strip().startswith('unix://'):
        raise RuntimeError('Docker is not using a local socket')
    project = 'portalmfrqa_' + secrets.token_hex(6)

    def resources():
        return sum(len(command(['docker', *operation, '--filter', 'label=' + LABEL + project], environment).stdout.splitlines()) for operation in (
            ['ps', '-aq'], ['network', 'ls', '-q'], ['volume', 'ls', '-q'],
        ))

    if resources():
        raise RuntimeError('Refusing to reuse existing Docker resources')
    app_port, mail_port = get_ports()
    app, mail = f'http://localhost:{app_port}', f'http://localhost:{mail_port}'
    with tempfile.TemporaryDirectory(prefix='imbc-cabinet-rehearsal-') as folder:
        scratch = Path(folder)
        env_file, config, proxy = (scratch / name for name in ('scope.env', 'scope.yaml', 'proxy.conf'))
        values = {
            'PUBLIC_URL': app, 'DEPLOYMENT_ENV': 'development', 'COOKIE_SECURE': 'false',
            'KEYCLOAK_SSL_REQUIRED': 'none', 'KEYCLOAK_LOGIN_THEME': 'imbc', 'KEYCLOAK_EMAIL_THEME': 'imbc',
            'KEYCLOAK_IMAGE': 'imbc/keycloak:portal-v3', 'SEED_DEMO': 'true', 'IMAGE_TAG': 'portal-test-local',
            'SMTP_URL': 'smtp://mailpit:1025', 'KEYCLOAK_SMTP_HOST': 'mailpit',
            'ADATA_AUTOMATIC_DISPATCH_ENABLED': 'false', 'ADATA_API_TOKEN': '', 'DEV_FIXED_OTP_ENABLED': 'false',
            'NODE_VERSION': '26', 'LOG_LEVEL': 'warn',
        }
        for key in ('SESSION_SECRET', 'DB_OWNER_PASSWORD', 'DB_APP_PASSWORD', 'KEYCLOAK_DB_PASSWORD',
                    'KEYCLOAK_ADMIN_PASSWORD', 'OIDC_CLIENT_SECRET', 'KEYCLOAK_ADMIN_CLIENT_SECRET',
                    'KEYCLOAK_DEV_USER_PASSWORD', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'):
            values[key] = secrets.token_hex(24)
        private_file(env_file, ''.join(key + '=' + value + '\n' for key, value in values.items()))
        private_file(proxy, PROXY)
        candidate = ''
        if revision:
            for service in ('api','web'):
                tag = f'imbc/{service}:mfr-ui-{revision[:12]}'
                labels = json.loads(command(['docker','image','inspect','--format','{{json .Config.Labels}}',tag],environment).stdout)
                if labels.get('org.opencontainers.image.revision') != revision or labels.get('imbc.purpose') != 'local-manufacturer-ui':
                    raise RuntimeError('Immutable local image identity mismatch')
            candidate = ''.join(f'  {service}:\n    image: imbc/{image}:mfr-ui-{revision[:12]}\n' for service,image in
                                (('api','api'),('worker','api'),('migrate','api'),('web','web')))
        memory_volumes = ''
        if storage == 'memory':
            # Three private Linux filesystems. No shared volume, host path, daemon option or network is changed.
            memory_volumes = 'volumes:\n' + ''.join(
                f'  {name}: {{ driver: local, driver_opts: {{ type: tmpfs, device: tmpfs, o: "size={size},nodev,nosuid" }} }}\n'
                for name,size in [('postgres-data','768m'),('rustfs-data','2g'),('mailpit-data','64m')])
        private_file(config, f'''services:
{candidate}  ingress:
    image: nginx:1.29-alpine
    networks: [default, ingress]
    ports: ["127.0.0.1:{app_port}:8080", "127.0.0.1:{mail_port}:8025"]
    volumes: [{json.dumps(str(proxy) + ":/etc/nginx/nginx.conf:ro")}]
    depends_on:
      nginx: {{ condition: service_started }}
      mailpit: {{ condition: service_healthy }}
  nginx:
    ports: !reset []
  mailpit:
    ports: !reset []
  rustfs:
    ports: !reset []
networks:
  default:
    internal: true
  ingress: {{}}
{memory_volumes}''')
        compose = ['docker', 'compose', '--project-directory', str(REPO), '--project-name', project,
                   '--env-file', str(env_file), '-f', 'compose.yaml', '-f', str(config)]
        try:
            print('Starting clean PostgreSQL, Keycloak and Mailpit on an internal Docker network.', flush=True)
            started = command([*compose, 'up', '-d', '--no-build', '--pull', 'never'], environment, check=False, timeout=180)
            if started.returncode:
                status = command([*compose, 'ps', '--all', '--format', '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}'], environment, check=False)
                safe = [line for line in status.stdout.splitlines() if re.fullmatch(r'[a-z0-9_-]{2,48}\|[a-z]{2,12}\|[a-z]{0,12}\|[0-9]{1,3}',line)]
                # A compose failure must be diagnosable without dumping container logs, connection strings or form data.
                infra = [name for name,needle in [('disk_full','no space left'),('port_busy','port is already allocated'),('image_missing','No such image'),('unhealthy','unhealthy'),('exited','didn\'t complete successfully')] if needle.lower() in started.stderr.lower()]
                raise RuntimeError('Disposable services failed: ' + ','.join(infra+safe))
            wait_ready(app, mail, project, environment)
            print('Running the two-cabinet scenario in Chrome.', flush=True)
            playground = {
                **environment, 'PORTAL_WRITE_CASE': 'manufacturer-request', 'PORTAL_QA_SCOPE': 'isolated-local',
                'PORTAL_QA_PROJECT': project, 'PORTAL_BASE': app, 'PORTAL_MAIL': mail, 'PORTAL_ENV_FILE': str(env_file),
                'PORTAL_CHROME': str(chrome), 'PORTAL_PLAYWRIGHT_MODULE': module, 'PORTAL_MFR_MATRIX_REVISION': revision, 'PORTAL_QA_TEST_IMBC_COPY': copy, 'PORTAL_MFR_MATRIX_CASES': matrix_cases,
            }
            result = command(['node', str(HERE / 'run.mjs')], playground, check=False, timeout=1100 if revision else 360)
            receipt = json.loads(result.stdout.strip().splitlines()[-1]) if result.stdout.strip() else {'passed': 0}
        finally:
            command([*compose, 'down', '-v', '--remove-orphans'], environment, check=False, timeout=120)
            if resources():
                raise RuntimeError('Fixture project cleanup is incomplete: ' + project)
            print('Removed the disposable project, networks and volumes.', flush=True)
    safe = {key: value for key, value in receipt.items() if
            re.fullmatch(r'[a-zA-Z]{1,40}', key) and type(value) in (int, dict, str, list)}
    safe['removedProject'] = 1
    print(json.dumps(safe, separators=(',', ':')), flush=True)
    if (target := os.environ.get('PORTAL_RECEIPT')):
        private_file(Path(target), json.dumps(safe, indent=2) + '\n')
    return 0 if result.returncode == 0 and safe.get('passed') == 1 else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
        detail = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        print('Manufacturer rehearsal stopped: ' + detail, file=sys.stderr)
        sys.exit(1)
