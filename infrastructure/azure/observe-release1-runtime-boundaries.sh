#!/usr/bin/env bash
# Azure dev only. Observes a running host; never grants cutover permission.
set -Eeuo pipefail
set +x
export LC_ALL=C
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]

python3 - <<'PY'
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

docker = ["docker", "--host", "unix:///run/docker.sock"]
kubeconfig = Path("/etc/rancher/k3s/k3s.yaml")
kube_server = "https://127.0.0.1:6443"
kube_base = ["k3s", "kubectl", "--kubeconfig=" + str(kubeconfig), "--request-timeout=8s"]
kube = kube_base + ["--server=" + kube_server, "--insecure-skip-tls-verify=false"]
project_dir = Path("/home/imbc/imbc-platform")
services = ("api", "worker", "postgres", "keycloak", "rustfs", "web", "caddy")
receipt = {"mode": "live_read_only", "cutoverAuthorized": False, "pointInTime": False}
stage = "host"


def read(command, timeout=15, cwd=None):
    result = subprocess.run(
        command, cwd=cwd, capture_output=True, text=True, timeout=timeout, check=True
    )
    if len(result.stdout) > 4 * 1024 * 1024:
        raise ValueError("metadata_size")
    return result.stdout.strip()


def require(condition):
    if not condition:
        raise ValueError("unexpected_metadata")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def boot():
    value = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    require(re.fullmatch(r"[0-9a-f-]{36}", value))
    return value


def deployed_marker():
    markers = [(name, (project_dir / name).read_text().strip())
               for name in (".deployed-source-commit", ".deployed-revision")
               if (project_dir / name).is_file()]
    require(markers and all(re.fullmatch(r"[a-f0-9]{40}", value) for _, value in markers)
            and len({value for _, value in markers}) == 1)
    return markers


def container(service):
    container_id = read(docker + [
        "ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.project=imbc",
        "--filter", "label=com.docker.compose.service=" + service,
    ])
    require(re.fullmatch(r"[0-9a-f]{64}", container_id))
    shape = ('{{.Id}}|{{.Image}}|{{.State.Running}}|{{.State.StartedAt}}|'
             '{{.RestartCount}}|{{.HostConfig.RestartPolicy.Name}}')
    identity = read(docker + ["inspect", "--type", "container", "--format", shape, container_id])
    parts = identity.split("|")
    require(len(parts) == 6 and parts[0] == container_id and parts[2] == "true"
            and re.fullmatch(r"sha256:[0-9a-f]{64}", parts[1]))
    return parts


def compose_volume(container_id, destination):
    shape = ('{{range .Mounts}}{{if and (eq .Type "volume") (eq .Destination "'
             + destination + '")}}{{println .Name}}{{end}}{{end}}')
    name = read(docker + ["inspect", "--type", "container", "--format", shape, container_id])
    require(re.fullmatch(r"[a-zA-Z0-9_.-]+", name))
    driver, options, location = read(docker + [
        "volume", "inspect", "--format", "{{.Driver}}|{{len .Options}}|{{.Mountpoint}}", name
    ]).split("|")
    require(driver == "local" and options == "0")
    directory = Path(location).resolve(strict=True)
    require(directory.is_dir() and directory == docker_root / "volumes" / name / "_data")
    return directory


def kubeconfig_identity():
    facts = kubeconfig.lstat()
    require(kubeconfig.resolve(strict=True) == kubeconfig and stat.S_ISREG(facts.st_mode)
            and facts.st_uid == 0 and not facts.st_mode & 0o022)
    return (facts.st_dev, facts.st_ino, facts.st_mode, facts.st_mtime_ns, facts.st_ctime_ns)


def verify_local_api():
    selected = json.loads(read(kube_base + ["config", "view", "--minify", "-o", "json"]))
    cluster, = selected["clusters"]
    user, = selected["users"]
    config = cluster["cluster"]
    require(config.get("server") == kube_server and config.get("certificate-authority-data")
            and not any(config.get(k) for k in ("insecure-skip-tls-verify", "proxy-url", "tls-server-name"))
            and not any(user["user"].get(k) for k in ("exec", "auth-provider")))


def k3s_volume(pod_name, destination):
    pod = json.loads(read(kube + ["-n", "imbc-dev", "get", "pod", pod_name, "-o", "json"]))
    require(pod["status"]["phase"] == "Running")
    mounts = [mount for c in pod["spec"]["containers"] for mount in c.get("volumeMounts", [])
              if mount["mountPath"] == destination or mount["mountPath"].startswith(destination + "/")]
    require(len(mounts) == 1 and not mounts[0].get("subPath") and not mounts[0].get("subPathExpr"))
    volume = [v for v in pod["spec"]["volumes"] if v["name"] == mounts[0]["name"]]
    require(len(volume) == 1)
    name = volume[0]["persistentVolumeClaim"]["claimName"]
    pvc = json.loads(read(kube + ["-n", "imbc-dev", "get", "pvc", name, "-o", "json"]))
    require(pvc["status"]["phase"] == "Bound" and pvc["metadata"]["namespace"] == "imbc-dev")
    pv = json.loads(read(kube + ["get", "pv", pvc["spec"]["volumeName"], "-o", "json"]))
    claim = pv["spec"]["claimRef"]
    require(claim["uid"] == pvc["metadata"]["uid"] and claim["namespace"] == "imbc-dev"
            and claim["name"] == name and pv["status"]["phase"] == "Bound")
    local_sources = [pv["spec"][key]["path"] for key in ("local", "hostPath") if key in pv["spec"]]
    require(len(local_sources) == 1)
    directory = Path(local_sources[0]).resolve(strict=True)
    require(directory.is_dir())
    return directory, (pod["metadata"]["uid"], pvc["metadata"]["uid"], pv["metadata"]["uid"])


def pg_read(container_id, database, sql):
    shell = '''unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGPASSFILE
export PGPASSWORD="$POSTGRES_PASSWORD"
exec psql -XqAt --host=/var/run/postgresql --port=5432 --username="$POSTGRES_USER" \
  --no-password --dbname="$1" --set=ON_ERROR_STOP=1 --command="$2"'''
    return read(docker + ["exec", container_id, "sh", "-ceu", shell, "sh", database, sql]).splitlines()


def legacy_schema(container_id):
    sql = """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
        SET LOCAL statement_timeout='4s'; SET LOCAL lock_timeout='2s';
        SELECT COALESCE(json_agg(json_build_array(hash, created_at::text) ORDER BY id), '[]'::json)
          FROM drizzle.__drizzle_migrations;
        SELECT json_build_array(
          to_regclass('public.file_cutover_state') IS NOT NULL,
          ARRAY(SELECT column_name::text FROM information_schema.columns
            WHERE table_schema='public' AND table_name='file_version'
              AND column_name IN ('scan_state','scanned_at','rejection_reason','storage_verified_at')
            ORDER BY column_name COLLATE "C"),
          (SELECT count(*) FROM pg_prepared_xacts WHERE database IN ('imbc','keycloak'))
        ); COMMIT;"""
    journal_raw, flags_raw = pg_read(container_id, "imbc", sql)
    journal = json.loads(journal_raw)
    require(type(journal) is list and len(journal) <= 512
            and all(type(row) is list and len(row) == 2 and
                    re.fullmatch(r"[0-9a-f]{64}", row[0]) and re.fullmatch(r"[0-9]{13}", row[1])
                    for row in journal))
    cutover, columns, prepared = json.loads(flags_raw)
    require(type(cutover) is bool and type(columns) is list and type(prepared) is int and prepared >= 0)
    return {"journalRows": len(journal), "journalSha256": digest(journal),
            "fileCutoverTable": cutover, "fileVersionCutoverColumns": columns,
            "preparedTransactions": prepared}


try:
    boot_id = boot()
    docker_root = Path(read(docker + ["info", "--format", "{{.DockerRootDir}}"])).resolve(strict=True)
    stage = "compose_marker"
    markers = deployed_marker()
    stage = "compose_config"
    read(docker + [
        "compose", "--project-name", "imbc", "-f", "compose.yaml", "-f", "compose.azure.yaml",
        "config", "--quiet",
    ], cwd=project_dir)
    stage = "compose_bindings"
    compose = {name: container(name) for name in services}
    postgres = compose_volume(compose["postgres"][0], "/var/lib/postgresql")
    rustfs = compose_volume(compose["rustfs"][0], "/data")
    stage = "compose_postgres"
    sql = """BEGIN READ ONLY; SET LOCAL statement_timeout='4s';
        SELECT system_identifier FROM pg_control_system();
        SELECT datname || '|' || pg_database_size(oid) FROM pg_database
          WHERE datname IN ('imbc','keycloak') ORDER BY datname; COMMIT;"""
    cluster, app, keycloak = pg_read(compose["postgres"][0], "postgres", sql)
    require(re.fullmatch(r"[0-9]{16,21}", cluster) and re.fullmatch(r"imbc\|[1-9][0-9]*", app)
            and re.fullmatch(r"keycloak\|[1-9][0-9]*", keycloak))
    stage = "compose_journal"
    schema = legacy_schema(compose["postgres"][0])
    stage = "k3s_bindings"
    require(read(["systemctl", "is-active", "k3s.service"]) == "active")
    config_facts = kubeconfig_identity()
    verify_local_api()
    k3s_pg, k3s_pg_ids = k3s_volume("imbc-postgres-0", "/var/lib/postgresql")
    k3s_s3, k3s_s3_ids = k3s_volume("imbc-rustfs-0", "/data")
    stage = "recheck"
    mounts = (postgres, rustfs, k3s_pg, k3s_s3)
    for left, first in enumerate(mounts):
        for second in mounts[left + 1:]:
            require(first != second and first not in second.parents and second not in first.parents
                    and not first.samefile(second))
    require(boot_id == boot() and markers == deployed_marker()
            and compose == {name: container(name) for name in services}
            and postgres == compose_volume(compose["postgres"][0], "/var/lib/postgresql")
            and rustfs == compose_volume(compose["rustfs"][0], "/data")
            and schema == legacy_schema(compose["postgres"][0])
            and (k3s_pg, k3s_pg_ids) == k3s_volume("imbc-postgres-0", "/var/lib/postgresql")
            and (k3s_s3, k3s_s3_ids) == k3s_volume("imbc-rustfs-0", "/data")
            and kubeconfig_identity() == config_facts)
    fs = [mount.stat().st_dev for mount in mounts]
    space = os.statvfs(postgres)
    receipt.update(status="observed", bootId=boot_id, composeReportedRevision=markers[0][1],
                   composeMarkerFiles=[name for name, _ in markers],
                   composeServices=list(services), composeIdentitySha256=digest(compose),
                   composePostgresSystemSha256=digest(cluster),
                   composeSchemaObserved=schema,
                   composePostgresBytes={"imbc": int(app.split("|")[1]), "keycloak": int(keycloak.split("|")[1])},
                   composeCaptureFreeBytes=space.f_bavail * space.f_frsize, composeFreeInodes=space.f_favail,
                   k3sActive=True, k3sApi="local_k3s_tls", k3sIdentitySha256=digest((k3s_pg_ids, k3s_s3_ids)),
                   observedDataDirectoriesDistinct=True, allOnSameFilesystem=len(set(fs)) == 1)
except Exception:
    receipt.update(status="unavailable", stage=stage)
    print(json.dumps(receipt, sort_keys=True), flush=True)
    sys.exit(1)
print(json.dumps(receipt, sort_keys=True))
PY
