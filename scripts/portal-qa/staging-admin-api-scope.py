#!/usr/bin/env python3
"""Reconcile and read-probe the isolated staging Keycloak Admin API at activation verify."""
from __future__ import annotations

import fcntl
import hashlib
import importlib.util
import json
import os
import platform
import re
import stat
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode

PROJECT = "imbc-staging-e8f1692"
BASE = Path("/var/lib") / PROJECT
DOCKER = "/usr/bin/docker"
SOCKET = Path("/run/docker.sock")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root", "LC_ALL": "C", "DOCKER_HOST": f"unix://{SOCKET}"}
TOOL = "scripts/portal-qa/staging-admin-api-scope.py"
GUARD = "scripts/portal-qa/synthetic-catalog/staging.py"
SYNC = "infrastructure/azure/sync-realm.py"
SOURCES = (TOOL, GUARD, SYNC, "compose.yaml", "compose.azure.yaml", "infrastructure/keycloak/imbc-realm.json")
PHASE = "scope"
SOURCE = r"""
import { readFileSync } from 'node:fs';
const base = 'http://keycloak:8080/kc';
const options = { signal: AbortSignal.timeout(8000), redirect: 'error' };
const required = (ok) => { if (!ok) throw new Error('refused'); };
const read = async (r) => { required(r.ok); return r.json(); };
const token = async (realm, body) => {
  const data = await read(await fetch(base + '/realms/' + realm + '/protocol/openid-connect/token', {
    ...options, method: 'POST', body: new URLSearchParams(body),
  }));
  required(typeof data.access_token === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(data.access_token));
  return data.access_token;
};
const clientFields = ['id','clientId','protocol','publicClient','serviceAccountsEnabled','standardFlowEnabled','directAccessGrantsEnabled'];
const idName = (rows, keys) => {
  required(Array.isArray(rows) && rows.every(row => row && typeof row === 'object'));
  return rows.map(row => Object.fromEntries(keys.map(key => [key, row[key]])));
};
try {
  const arg = JSON.parse(readFileSync(0, 'utf8'));
  required(process.env.OIDC_INTERNAL_URL === 'http://keycloak:8080' &&
    process.env.OIDC_ISSUER === 'http://127.0.0.1:18080/kc/realms/imbc' &&
    (process.env.KEYCLOAK_ADMIN_CLIENT_ID ?? 'imbc-admin-api') === 'imbc-admin-api');
  const scope = '/admin/realms/imbc/';
  if (arg.op === 'auth') {
    required(typeof arg.username === 'string' && arg.username && typeof arg.password === 'string' && arg.password);
    const bearer = await token('master', { grant_type: 'password', client_id: 'admin-cli',
      username: arg.username, password: arg.password });
    process.stdout.write(JSON.stringify({ bearer }));
  } else if (arg.op === 'probe') {
    const secret = process.env.KEYCLOAK_ADMIN_CLIENT_SECRET;
    required(typeof secret === 'string' && secret);
    const bearer = await token('imbc', { grant_type: 'client_credentials', client_id: 'imbc-admin-api', client_secret: secret });
    const claims = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString());
    const roles = claims.resource_access?.['realm-management']?.roles;
    required(claims.azp === 'imbc-admin-api' && claims.scope?.split(' ').includes('kc-admin-api') &&
      Array.isArray(roles) && ['manage-users','view-users','query-users','view-events'].every(role => roles.includes(role)));
    const count = await read(await fetch(base + scope + 'users/count', { ...options, headers: { authorization: 'Bearer ' + bearer } }));
    required(Number.isSafeInteger(count) && count >= 0);
    process.stdout.write('{"read":true}');
  } else {
    const membership = /^clients\/[A-Za-z0-9_-]+\/default-client-scopes\/[A-Za-z0-9_-]+$/;
    const client = /^clients\/[A-Za-z0-9_-]+$/;
    const collection = /^clients\/[A-Za-z0-9_-]+\/default-client-scopes$/;
    const query = 'clients?clientId=imbc-admin-api';
    const path = arg.path;
    const headers = { authorization: 'Bearer ' + arg.bearer };
    if (arg.op === 'assign') {
      required(membership.test(path));
      required((await fetch(base + scope + path, { ...options, method: 'PUT', headers })).status === 204);
      process.stdout.write('null');
    } else {
      required(arg.op === 'read' && (path === query || path === 'client-scopes' || client.test(path) || collection.test(path)));
      const data = await read(await fetch(base + scope + path, { ...options, headers }));
      const safe = client.test(path) ? idName([data], clientFields)[0] :
        idName(data, path === query ? ['id','clientId'] : ['id','name']);
      process.stdout.write(JSON.stringify(safe));
    }
  }
} catch {
  process.exitCode = 1;
}
"""


class Refused(Exception):
    pass


def check(ok: bool, reason: str) -> None:
    if not ok:
        raise Refused(reason)


def run(args: list[str], data: str | None = None) -> str:
    completed = subprocess.run(args, input=data, capture_output=True, text=True, env=ENV, timeout=150, check=False)
    check(completed.returncode == 0, "scoped command failed")
    return completed.stdout.strip()


def private_file(path: Path, private: bool = False) -> None:
    st = path.lstat()
    check(path.resolve() == path and st.st_uid == 0 and st.st_nlink == 1 and stat.S_ISREG(st.st_mode)
          and not (st.st_mode & (0o077 if private else 0o022)), "unsafe release file")


def private_directory(path: Path, private: bool = False) -> None:
    st = path.lstat()
    check(path.resolve() == path and st.st_uid == 0 and stat.S_ISDIR(st.st_mode)
          and not (st.st_mode & (0o077 if private else 0o022)), "unsafe release directory")


def inherit_activation_lock(descriptor: int) -> None:
    lock = BASE / "run.lock"
    private_file(lock, True)
    active = os.fstat(descriptor)
    expected = lock.stat()
    check((active.st_dev, active.st_ino) == (expected.st_dev, expected.st_ino), "wrong activation lock descriptor")
    # Prove another open description cannot obtain the lock, then confirm the inherited one owns it.
    # Reacquiring the inherited lock leaves it held by the release script.
    with lock.open("rb") as other:
        try:
            fcntl.flock(other.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            raise Refused("activation lock is not held")
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Refused("activation lock is not inherited") from None


def load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    check(spec is not None and spec.loader is not None, "release helper unavailable")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def owned_image(guard, cid: str, service: str, src: Path, revision: str) -> dict:
    check(bool(re.fullmatch(r"[a-f0-9]{64}", cid)), "invalid live container id")
    row = guard.inspect("container", cid)
    label = row["Config"]["Labels"]
    svc_image = f"imbc/{service}:portal-{revision}"
    image = guard.inspect("image", svc_image)
    check(row["Id"] == cid and row["Name"] == f"/{PROJECT}-{service}-1"
          and row["State"]["Running"] is True and row["State"]["Restarting"] is False
          and label["com.docker.compose.project"] == PROJECT and label["com.docker.compose.service"] == service
          and label["com.docker.compose.project.working_dir"] == str(src)
          and row["Config"]["Image"] == svc_image and row["Image"] == image["Id"]
          and bool(re.fullmatch(r"sha256:[a-f0-9]{64}", row["Image"])), "wrong activation container or image")
    return row


def assign_scope(scope_sync, get, put) -> bool:
    try:
        return scope_sync.reconcile_admin_api_scope(get, put)
    except scope_sync.MissingAdminApiScope:
        # Only a fixed public diagnostic is suitable for the release receipt.
        raise Refused(scope_sync.MissingAdminApiScope.GUIDANCE) from None


def reconcile(scope_sync, api: str, keycloak: dict) -> bool:
    actual_env = dict(line.split("=", 1) for line in keycloak["Config"]["Env"])
    check(actual_env.get("KC_HTTP_RELATIVE_PATH") == "/kc"
          and actual_env.get("KC_DB_URL") == "jdbc:postgresql://postgres:5432/keycloak"
          and actual_env.get("KC_HOSTNAME") == "http://127.0.0.1:18080/kc"
          and actual_env.get("KEYCLOAK_SMTP_HOST") == "mailpit", "wrong Keycloak environment")

    def node(**request):
        # Only source is carried in argv. Request data/secrets use private stdin; output is captured.
        cmd = [DOCKER, "--host", ENV["DOCKER_HOST"], "exec", "-i", api, "node", "--input-type=module", "-e", SOURCE]
        try:
            return json.loads(run(cmd, json.dumps(request)))
        except (Refused, ValueError):
            operation = request["op"] if request["op"] in {"auth", "read", "assign", "probe"} else "operation"
            raise Refused(f"Keycloak staging {operation} failed") from None

    bearer = node(op="auth", username=actual_env["KC_BOOTSTRAP_ADMIN_USERNAME"],
                  password=actual_env["KC_BOOTSTRAP_ADMIN_PASSWORD"])["bearer"]
    check(isinstance(bearer, str) and bool(re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", bearer)),
          "invalid local admin session")

    def get(path: str, _operation: str, *options: str):
        if "-q" in options:
            key, value = options[options.index("-q") + 1].split("=", 1)
            path += "?" + urlencode({key: value})
        return node(op="read", path=path, bearer=bearer)

    def put(path: str) -> None:
        node(op="assign", path=path, bearer=bearer)

    added = assign_scope(scope_sync, get, put)
    if added:
        check(not assign_scope(scope_sync, get, put), "second application should be a no-op")
    # Do not print user counts, user lists, tokens, or usernames.
    check(node(op="probe") == {"read": True}, "service-client read was not verified")
    return added


def main() -> None:
    global PHASE
    check(len(sys.argv) == 4, "expected REVISION checkpoint.XXXXXXXX 8")
    revision, checkpoint, fd = sys.argv[1:]
    check(bool(re.fullmatch(r"[a-f0-9]{40}", revision)) and not revision.startswith("7db4d11")
          and bool(re.fullmatch(r"checkpoint\.[A-Za-z0-9]{8}", checkpoint)) and fd == "8", "invalid activation envelope")
    check(os.geteuid() == 0 and platform.system() == "Linux" and platform.machine() == "x86_64", "wrong activation host")
    check(not any(key in os.environ for key in ("DOCKER_HOST", "DOCKER_CONTEXT", "COMPOSE_FILE", "DATABASE_URL", "S3_ENDPOINT")),
          "unexpected inherited environment")
    st = SOCKET.lstat()
    check(SOCKET.resolve() == SOCKET and st.st_uid == 0 and stat.S_ISSOCK(st.st_mode), "wrong Docker socket")
    private_directory(BASE)
    inherit_activation_lock(int(fd))
    work = BASE / "releases" / revision
    src = work / "src"
    for p, private in ((BASE / "releases", True), (work, True), (src, False), (src / ".git", False)):
        private_directory(p, private)
    for path, private in ((BASE / "staging.env", True), (BASE / "staging.yaml", False), (work / "phase", True)):
        private_file(path, private)
    check((work / "phase").read_text().strip() == "verify" and not (work / "result").exists(),
          "only the current pre-success release can run this tool")
    check(Path(__file__).resolve() == src / TOOL, "use the checked-out activation helper")
    for entry in SOURCES:
        private_file(src / entry)
    # NFR-11: the private deploy receipt authenticates the guard itself before importing it.
    receipt = work / "qa-source-receipt.json"
    private_file(receipt, True)
    check(receipt.stat().st_size <= 32768, "invalid activation receipt")
    head = src / ".git" / "HEAD"; private_file(head)
    check(head.read_text().strip() == revision, "wrong checkout revision")
    entries = json.loads(receipt.read_bytes())
    check(set(entries) == {"revision", "files"} and entries["revision"] == revision and isinstance(entries["files"], dict), "wrong source receipt")
    for entry in SOURCES:
        path = src / entry
        for parent in path.parents: private_directory(parent)
        check(hashlib.sha256(path.read_bytes()).hexdigest() == entries["files"].get(entry), "source differs from reviewed release")
    sys.dont_write_bytecode = True
    guard = load(src / GUARD, "staging_scope_guard")
    guard.machine_identity()
    sync = load(src / SYNC, "staging_scope_reconcile")
    PHASE = "checkpoint"
    guard.check_checkpoint(work, checkpoint)
    PHASE = "running compose"
    cid = guard.containers(src, revision)
    owned_image(guard, cid["api"], "api", src, revision)
    keycloak = owned_image(guard, cid["keycloak"], "keycloak", src, revision)
    imports = [m for m in keycloak["Mounts"] if m.get("Destination") == "/opt/keycloak/data/import/imbc-realm.json"]
    check(len(imports) == 1 and imports[0].get("Type") == "bind" and imports[0].get("RW") is False
          and imports[0].get("Source") == str(src / "infrastructure/keycloak/imbc-realm.json"), "wrong Keycloak realm mount")
    PHASE = "admin API"
    added = reconcile(sync, cid["api"], keycloak)
    print(json.dumps({"stagingAdminApiScope": "assigned" if added else "already_set", "serviceClientRead": True}))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        # Known local guard reasons are constant. Other exceptions can contain private paths or data.
        reason = str(e) if type(e) is Refused else type(e).__name__
        print(f"Staging Admin API stopped during {PHASE}: {reason}", file=sys.stderr)
        sys.exit(1)
