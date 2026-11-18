#!/usr/bin/env python3
"""Prepare (never apply) a reviewed Release 2 Argo CD handoff from local Git objects."""

import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile


HEX = re.compile(r"[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
DNS_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
DNS = re.compile(rf"(?:{DNS_LABEL}\.)+[a-z][a-z0-9-]{{1,62}}")
SEGMENT = r"[a-z0-9][a-z0-9_-]{0,61}"
REPO = re.compile(rf"https://([^/:]+)((?:/{SEGMENT})+)\.git")
SERVER = re.compile(r"https://([^/:]+)(?::([1-9][0-9]{0,4}))?")
REGISTRY = re.compile(rf"([^/:]+)((?:/{SEGMENT})+)")
BUNDLE = re.compile(rf"releases/imbc/production/({SEGMENT})/manifests")
RESERVED = {"local", "localhost", "invalid", "test", "example", "svc", "example.com", "example.net", "example.org",
            "configuration-required", "qualification-required", "placeholder", "preview", "changeme"}
MAX_JSON = 768 * 1024
MAX_MANIFEST_SIZE = 128 * 1024
MAX_MANIFESTS = 40
ROLE_NAMES = {"api": "api", "worker": "api", "web": "web", "identity": "keycloak",
              "renderer": "technical-requirements-renderer"}
OCI_ROLES = set(ROLE_NAMES) | {"file-cutover", "migrator"}
GATES = {
    "strictSchema", "publishedImagesAndNodePlatform", "clusterBootstrapAndAdmission",
    "externalServicesAndSecrets", "migrationAndMatchedRestore", "strIsolationAndEdge", "uatLoadAndOperations",
}
SCOPE = ("environment", "repositoryUrl", "releaseCommit", "sourceSha", "bundlePath", "bundleSha256",
         "platform", "destination", "argoNamespace", "registryPath", "identityMode")
APP_VERSION = "argoproj.io/v1alpha1"
PROJECT_NAME = "imbc-r2-production"
APP_NAME = "imbc-r2-platform"
KUBE_NAMESPACE = "imbc-production"
RENDERER = "technical-requirements-renderer"
WORKLOADS = {
    "imbc-api": {"api": "api"}, "imbc-worker": {"worker": "worker"}, "imbc-web": {"web": "web"},
    "imbc-str-api": {"api": "api", RENDERER: "renderer"},
}
SERVICES = {"api": "imbc-api", "worker-health": "imbc-worker", "web": "imbc-web", "api-str": "imbc-str-api"}
POLICIES = {"imbc-default-deny-ingress", "imbc-namespace-internal", "imbc-edge-and-monitoring", "imbc-str-allow-edge"}
BUDGETS = {"imbc-api", "imbc-worker", "imbc-web"}


class Refused(Exception):
    """Only fixed reason codes leave the offline verifier."""


def check(condition, reason):
    if not condition:
        raise Refused(reason)


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pin(raw, expected, reason):
    check(matches(HEX, expected) and hmac.compare_digest(sha(raw), expected), reason)


def distinct(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs), "duplicate-json-key")
    return result


def nonfinite(_):
    raise Refused("nonfinite-json")


def document(raw):
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=distinct, parse_constant=nonfinite)
    except (ValueError, RecursionError):
        raise Refused("invalid-json") from None
    check(isinstance(value, dict), "invalid-json-object")
    return value


def fields(value, keys, reason):
    check(isinstance(value, dict) and set(value) == set(keys), reason)


def obj(value):
    check(isinstance(value, dict), "invalid-manifest-shape")
    return value


def read_local(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as file:
        check(stat.S_ISREG(os.fstat(file.fileno()).st_mode), "input-not-regular")
        raw = file.read(MAX_JSON + 1)
    check(0 < len(raw) <= MAX_JSON, "input-size")
    return raw


def allowed_host(host):
    return (len(host) <= 253 and matches(DNS, host) and not any(
        host == name or host.endswith("." + name) for name in RESERVED)
        and all(label not in RESERVED for label in host.split(".")))


def immutable_git_source(config):
    repo = REPO.fullmatch(config["repositoryUrl"]) if isinstance(config["repositoryUrl"], str) else None
    check(repo and allowed_host(repo[1]) and not RESERVED.intersection(repo[2].split("/")), "repository-url")
    check(matches(COMMIT, config["releaseCommit"]) and config["releaseCommit"] != "0" * 40,
          "immutable-commit-required")
    path = BUNDLE.fullmatch(config["bundlePath"]) if isinstance(config["bundlePath"], str) else None
    check(path and path[1] not in {"main", "master", "latest", "dev", "staging"}
          and not RESERVED.intersection(re.split(r"[-_]", path[1])), "rendered-bundle-path")
    return repo[1]


def approved(val, expected_sha):
    pin(val, expected_sha, "approval-pin-mismatch")
    config = document(val)
    fields(config, ("version", *SCOPE, "verification"), "approval-schema")
    check(type(config["version"]) is int and config["version"] == 1 and config["environment"] == "production",
          "unsupported-environment")
    repo_host = immutable_git_source(config)
    check(matches(COMMIT, config["sourceSha"]) and config["sourceSha"] != "0" * 40, "immutable-commit-required")
    check(matches(HEX, config["bundleSha256"]), "invalid-bundle-pin")
    check(config["platform"] in ("linux/amd64", "linux/arm64")
          and config["identityMode"] in ("external-realm", "bundled-keycloak"), "platform-or-identity")
    fields(config["destination"], ("server", "namespace"), "invalid-destination")
    destination = config["destination"]
    server = SERVER.fullmatch(destination["server"]) if isinstance(destination["server"], str) else None
    check(server and allowed_host(server[1]) and (server[2] is None or 443 < int(server[2]) <= 65535)
          and server[1] != repo_host and destination["namespace"] == KUBE_NAMESPACE, "invalid-destination")
    control_ns = config["argoNamespace"]
    check(matches(re.compile(DNS_LABEL), control_ns) and control_ns not in RESERVED | {KUBE_NAMESPACE, "default"}
          and not control_ns.startswith("kube-"), "invalid-argo-namespace")
    registry = REGISTRY.fullmatch(config["registryPath"]) if isinstance(config["registryPath"], str) else None
    check(registry and allowed_host(registry[1]) and registry[2].endswith("/imbc")
          and not RESERVED.intersection(registry[2].split("/")), "invalid-registry-path")
    fields(config["verification"], ("ociIntegritySha256", "liveAcceptanceSha256"), "verification-pin-schema")
    check(all(matches(HEX, v) for v in config["verification"].values()), "verification-pin-schema")
    return config


def participants(config, oci_raw, acceptance_raw):
    pins = config["verification"]
    pin(oci_raw, pins["ociIntegritySha256"], "oci-receipt-pin")
    pin(acceptance_raw, pins["liveAcceptanceSha256"], "live-receipt-pin")
    oci = document(oci_raw)
    fields(oci, ("version", "kind", "release", "sourceSha", "platform", "approvalSha256",
                 "journalSha256", "migrations", "roles"), "oci-receipt-schema")
    check(type(oci["version"]) is int and oci["version"] == 1 and oci["kind"] == "oci-static-integrity"
          and type(oci["release"]) is int and oci["release"] == 2 and oci["sourceSha"] == config["sourceSha"]
          and oci["platform"] == config["platform"] and matches(HEX, oci["approvalSha256"])
          and matches(HEX, oci["journalSha256"]), "oci-receipt-scope")
    roles = oci["roles"]
    fields(roles, OCI_ROLES, "oci-receipt-roles")
    for part in roles.values():
        fields(part, ("manifestDigest", "configDigest", "indexSha256"), "oci-receipt-roles")
        check(matches(DIGEST, part["manifestDigest"]) and matches(DIGEST, part["configDigest"])
              and matches(HEX, part["indexSha256"]), "oci-receipt-roles")
    check(roles["worker"] == roles["migrator"] == roles["api"]
          and len({roles[key]["manifestDigest"] for key in OCI_ROLES - {"worker", "migrator"}}) == 5,
          "oci-receipt-image-graph")
    check(isinstance(oci["migrations"], list) and bool(oci["migrations"]), "oci-receipt-journal")
    for row in oci["migrations"]:
        fields(row, ("tag", "sha256"), "oci-receipt-journal")
        check(matches(re.compile(r"[0-9]{4}_[a-z0-9_]{1,120}"), row["tag"]) and matches(HEX, row["sha256"]),
              "oci-receipt-journal")
    prefixes = [row["tag"][:4] for row in oci["migrations"]]
    check(prefixes == sorted(set(prefixes)) and oci["migrations"][-1]["tag"] == "0060_forecast_imbc_staff_read",
          "oci-receipt-journal")
    live = document(acceptance_raw)
    fields(live, ("version", "kind", *SCOPE, "ociIntegritySha256", "journalSha256",
                  "rendererSeccompSha256", "gates"), "live-receipt-schema")
    check(type(live["version"]) is int and live["version"] == 1 and live["kind"] == "imbc-live-acceptance"
          and all(live[key] == config[key] for key in SCOPE)
          and live["ociIntegritySha256"] == pins["ociIntegritySha256"]
          and live["journalSha256"] == oci["journalSha256"]
          and matches(HEX, live["rendererSeccompSha256"]), "live-receipt-scope")
    fields(live["gates"], GATES, "live-gate-inventory")
    check(all(matches(HEX, value) for value in live["gates"].values()), "live-gate-evidence-pin")
    return roles, live["rendererSeccompSha256"], oci["journalSha256"]


def git(repo, *cmd):
    env = {"PATH": "/usr/bin:/bin", "LANG": "C", "HOME": "/nonexistent", "GIT_NO_LAZY_FETCH": "1",
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_NO_REPLACE_OBJECTS": "1",
           "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": ""}
    result = subprocess.run(["/usr/bin/git", "-c", "protocol.allow=never", "-C", str(repo), *cmd],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                            env=env, timeout=15, check=False)
    check(result.returncode == 0, "git-read-failed")
    return result.stdout


def bundle_from_git(repo, config):
    url = config["repositoryUrl"].encode("ascii") + b"\n"
    check(git(repo, "config", "--local", "--get-all", "remote.origin.url") == url
          and git(repo, "remote", "get-url", "--all", "origin") == url, "git-origin-mismatch")
    commit = config["releaseCommit"]
    check(git(repo, "rev-parse", "--verify", commit) == commit.encode("ascii") + b"\n"
          and git(repo, "cat-file", "-t", commit) == b"commit\n", "release-not-a-commit")
    root = commit + ":" + config["bundlePath"]
    check(git(repo, "cat-file", "-t", root) == b"tree\n", "bundle-not-a-tree")
    path = config["bundlePath"].split("/")
    # Git can transform raw blobs on checkout through a .gitattributes in
    # any containing directory. Refuse the entry itself, regardless of type
    # or rules. The flat bundle inventory below rules out deeper attributes.
    for depth in range(len(path) + 1):
        tree = commit if depth == 0 else commit + ":" + "/".join(path[:depth])
        check(not git(repo, "ls-tree", "-z", "--full-tree", tree, "--", ".gitattributes"),
              "committed-git-attributes")
    listing = git(repo, "ls-tree", "-z", "--full-tree", root)
    check(listing.endswith(b"\0") and len(listing) <= 16384, "bundle-git-tree")
    rows = listing[:-1].split(b"\0")
    check(0 < len(rows) <= MAX_MANIFESTS, "bundle-file-count")
    bundle = {}
    for row in rows:
        entry = re.fullmatch(rb"100644 blob ([0-9a-f]{40})\t([a-z0-9][a-z0-9_.-]{0,110}\.json)", row)
        check(entry, "non-rendered-bundle-entry")
        blob, filename = (item.decode("ascii") for item in entry.groups())
        count = git(repo, "cat-file", "-s", blob)
        check(re.fullmatch(rb"[0-9]{1,9}\n", count) and 0 < int(count) <= MAX_MANIFEST_SIZE, "manifest-size")
        raw = git(repo, "cat-file", "blob", blob)
        check(len(raw) == int(count) and filename not in bundle, "manifest-size")
        bundle[filename] = raw
    if "bundleSha256" in config:
        pin(bundle_index(bundle), config["bundleSha256"], "bundle-digest")
    return bundle


def bundle_index(bundle):
    return b"".join(name.encode("ascii") + b"\0" + sha(raw).encode("ascii") + b"\n"
                    for name, raw in sorted(bundle.items()))


def type_and_name(resource, config):
    check(set(resource) <= {"apiVersion", "kind", "metadata", "spec", "data", "binaryData",
                           "automountServiceAccountToken"}, "unexpected-manifest-key")
    metadata = obj(resource.get("metadata"))
    check(set(metadata) <= {"name", "namespace", "labels", "annotations"}
          and metadata.get("namespace") == config["destination"]["namespace"]
          and matches(re.compile(DNS_LABEL), metadata.get("name")), "manifest-namespace-or-name")
    annotations = obj(metadata.get("annotations", {}))
    check(not any(name.startswith(("argocd.argoproj.io/", "helm.sh/", "kustomize.config.k8s.io/",
                                   "kubectl.kubernetes.io/")) for name in annotations), "sync-hook-or-override")
    api, kind = resource.get("apiVersion"), resource.get("kind")
    check(isinstance(api, str) and isinstance(kind, str), "invalid-manifest-kind")
    return api, kind, metadata["name"]


def check_deployment(spec, containers, config, roles, seccomp):
    check(type(spec.get("replicas")) is int and spec["replicas"] > 0, "inert-workload")
    pod = obj(obj(spec.get("template")).get("spec"))
    check(pod.get("serviceAccountName") == "imbc-workload" and pod.get("automountServiceAccountToken") is False
          and all(pod.get(flag, False) is False for flag in ("hostNetwork", "hostPID", "hostIPC", "shareProcessNamespace"))
          and not pod.get("initContainers") and not pod.get("ephemeralContainers"), "unscoped-pod")
    node = obj(pod.get("nodeSelector"))
    check(node.get("kubernetes.io/os") == "linux" and node.get("kubernetes.io/arch") == config["platform"].split("/")[1],
          "node-platform-not-bound")
    volumes = pod.get("volumes", [])
    check(isinstance(volumes, list) and all(not ({"hostPath", "persistentVolumeClaim"} & set(obj(v))) and not any(
        set(obj(src)) & {"serviceAccountToken"} for src in obj(v.get("projected", {})).get("sources", [])
    ) for v in volumes), "external-volume-or-service-token")
    actual = pod.get("containers")
    check(isinstance(actual, list) and len(actual) == len(containers), "workload-container-inventory")
    rest = dict(containers)
    for c in actual:
        name = obj(c).get("name")
        check(isinstance(name, str) and name in rest, "workload-container-inventory")
        role = rest.pop(name)
        check(c.get("image") == f"{config['registryPath']}/{ROLE_NAMES[role]}@{roles[role]['manifestDigest']}"
              and c.get("imagePullPolicy") in ("Always", "IfNotPresent"), "workload-immutable-image")
        context = obj(c.get("securityContext"))
        check(context.get("privileged", False) is False and context.get("allowPrivilegeEscalation") is False
              and context.get("readOnlyRootFilesystem") is True
              and obj(context.get("capabilities")).get("drop") == ["ALL"]
              and not obj(context.get("capabilities")).get("add"), "workload-privilege")
        if role == "renderer":
            check(c.get("command") == ["/app/renderer-with-lock.sh"] and not c.get("args")
                  and context.get("runAsUser") == context.get("runAsGroup") == 1000
                  and context.get("seccompProfile") == {"type": "Localhost",
                                                        "localhostProfile": f"imbc/renderer-{seccomp}.json"}
                  and not c.get("envFrom") and c.get("env") == [{"name": "RENDER_SOCKET",
                                                                 "value": "/run/imbc-renderer/pages.sock"}],
                  "renderer-isolation-contract")


def workload_inventory(bundle, config, roles, seccomp):
    deployments, services = dict(WORKLOADS), dict(SERVICES)
    if config["identityMode"] == "bundled-keycloak":
        deployments["imbc-keycloak"] = {"keycloak": "identity"}
        services["keycloak"] = "imbc-keycloak"
    required = {
        *(("apps/v1", "Deployment", name) for name in deployments),
        *(("v1", "Service", name) for name in services),
        *(("policy/v1", "PodDisruptionBudget", name) for name in BUDGETS),
        *(("networking.k8s.io/v1", "NetworkPolicy", name) for name in POLICIES),
        ("v1", "ServiceAccount", "imbc-workload"),
        ("v1", "ConfigMap", "imbc-config"),
    }
    optional = {("policy/v1", "PodDisruptionBudget", name) for name in deployments}
    allowed = required | optional
    found = set()
    for raw in bundle.values():
        check(not re.search(rb"(?:configuration-required|qualification-required|:preview)", raw, re.I),
              "preview-manifest")
        resource = document(raw)
        key = type_and_name(resource, config)
        check(key in allowed and key not in found, "resource-kind-name-or-duplicate")
        found.add(key)
        group, kind, name = key
        if kind == "Deployment":
            check_deployment(obj(resource.get("spec")), deployments[name], config, roles, seccomp)
        if kind == "Service":
            spec = obj(resource.get("spec"))
            check(spec.get("type", "ClusterIP") == "ClusterIP" and not spec.get("externalIPs")
                  and not {"externalName", "loadBalancerClass", "loadBalancerIP", "loadBalancerSourceRanges"} & set(spec)
                  and obj(spec.get("selector")).get("app.kubernetes.io/name") == services[name]
                  and isinstance(spec.get("ports"), list) and bool(spec["ports"])
                  and all("nodePort" not in obj(port) for port in spec["ports"]), "service-not-private")
        if kind == "ServiceAccount":
            check(resource.get("automountServiceAccountToken") is False, "service-account-token")
        if kind == "ConfigMap":
            data = obj(resource.get("data"))
            check(not resource.get("binaryData") and data.get("DEV_FIXED_OTP_ENABLED") == "false"
                  and not any(re.search(r"(?:PASSWORD|TOKEN|SECRET|PRIVATE_KEY|DATABASE_URL)", name, re.I) for name in data)
                  and all(isinstance(value, str) for value in data.values()), "configmap-credential-or-fixed-otp")
    check(required <= found, "required-workloads-missing")
    return sorted({(api.split("/")[0] if "/" in api else "", kind) for api, kind, _ in found})


def resource(api, kind, name, spec, namespace=None):
    metadata = {"name": name}
    if namespace:
        metadata["namespace"] = namespace
    return {"apiVersion": api, "kind": kind, "metadata": metadata, "spec": spec}


def kube_list(*items):
    return {"apiVersion": "v1", "kind": "List", "items": list(items)}


def control_plane(config, allowed):
    ns = config["argoNamespace"]
    project = resource(APP_VERSION, "AppProject", PROJECT_NAME, {
        "sourceRepos": [config["repositoryUrl"]], "destinations": [config["destination"]],
        "permitOnlyProjectScopedClusters": True, "clusterResourceWhitelist": [],
        "clusterResourceBlacklist": [{"group": "*", "kind": "*"}],
        "namespaceResourceWhitelist": [{"group": group, "kind": kind} for group, kind in allowed],
        "orphanedResources": {"warn": True},
    }, ns)
    app = resource(APP_VERSION, "Application", APP_NAME, {
        "project": PROJECT_NAME, "destination": config["destination"],
        "source": {"repoURL": config["repositoryUrl"], "path": config["bundlePath"],
                   "targetRevision": config["releaseCommit"], "directory": {"include": "*.json", "recurse": False}},
    }, ns)
    return kube_list(project, app)


def cel(value):
    return json.dumps(value, ensure_ascii=True)


def equal_or_unset(field, value):
    return f"(!has({field}) || {field} == {cel(value)})"


def list_empty(field):
    return f"(!has({field}) || size({field}) == 0)"


def same_destination(field, config):
    destination = config["destination"]
    return (f'{field}.server == {cel(destination["server"])} && '
            f'{field}.namespace == {cel(destination["namespace"])} && {equal_or_unset(field + ".name", "")}')


def admission_policy(config, name, kind, scope, rules):
    match_resources = {
        "matchPolicy": "Exact",
        "namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": config["argoNamespace"]}},
        "resourceRules": [{"apiGroups": ["argoproj.io"], "apiVersions": ["v1alpha1"], "scope": "Namespaced",
                           "operations": ["CREATE", "UPDATE", "DELETE"], "resources": [kind]}],
    }
    errors = [
        {"expression": 'request.operation != "DELETE"', "message": "IMBC release binding is controlled by bootstrap."},
        *({"expression": 'request.operation == "DELETE" || (' + expression + ")", "message": message}
          for expression, message in rules),
    ]
    api = "admissionregistration.k8s.io/v1"
    policy = resource(api, "ValidatingAdmissionPolicy", name, {
        "failurePolicy": "Fail", "matchConstraints": match_resources,
        "matchConditions": [{"name": "imbc-release-owner", "expression": scope}], "validations": errors,
    })
    binding = resource(api, "ValidatingAdmissionPolicyBinding", name, {
        "policyName": name, "validationActions": ["Deny"],
    })
    return policy, binding


def admission_bootstrap(config, allowed):
    sha_ref = config["releaseCommit"]
    s = "object.spec.source"
    dest = "object.spec.destination"
    policy_root = "object.spec.syncPolicy"
    o = "object.operation"
    sync = o + ".sync"
    def named(field, name):
        return f"({field} != null && {field}.metadata.name == {cel(name)})"

    app_scope = (f'(request.name == {cel(APP_NAME)}) || {named("object", APP_NAME)} || '
                 f'{named("oldObject", APP_NAME)} || '
                 f'(object != null && has(object.spec.project) && object.spec.project == {cel(PROJECT_NAME)}) || '
                 f'(oldObject != null && has(oldObject.spec.project) && oldObject.spec.project == {cel(PROJECT_NAME)})')
    source = " && ".join((
        f"object.metadata.name == {cel(APP_NAME)}", f"object.spec.project == {cel(PROJECT_NAME)}",
        f"has({s})", f'{s}.repoURL == {cel(config["repositoryUrl"])}',
        f'{s}.path == {cel(config["bundlePath"])}', f"{s}.targetRevision == {cel(sha_ref)}",
        same_destination(dest, config), list_empty("object.spec.sources"),
        "!has(object.spec.sourceHydrator)",
        *(f"!has({s}.{field})" for field in ("helm", "kustomize", "plugin")),
        *(equal_or_unset(f"{s}.{field}", "") for field in ("chart", "ref")),
        f"has({s}.directory)", f'{s}.directory.include == "*.json"',
        equal_or_unset(f"{s}.directory.recurse", False), equal_or_unset(f"{s}.directory.exclude", ""),
        list_empty("object.spec.ignoreDifferences"),
    ))
    manual = (f"!has({policy_root}) || (" + " && ".join((
        f"!has({policy_root}.automated)", list_empty(policy_root + ".syncOptions"),
        f"!has({policy_root}.retry)", f"!has({policy_root}.managedNamespaceMetadata)",
    )) + ")")
    operations = (f"!has({o}) || (" + " && ".join((
        f"has({sync})", f'(!has({sync}.revision) || {sync}.revision in ["", {cel(sha_ref)}])',
        f"(!has({sync}.revisions) || (size({sync}.revisions) <= 1 && "
        f"{sync}.revisions.all(r, r == {cel(sha_ref)})))",
        equal_or_unset(sync + ".prune", False), f"!has({sync}.source)", list_empty(sync + ".sources"),
        list_empty(sync + ".resources"), list_empty(sync + ".syncOptions"), list_empty(sync + ".manifests"),
        f"(!has({sync}.syncStrategy) || (" + " && ".join(
            f"(!has({sync}.syncStrategy.{name}) || {equal_or_unset(f'{sync}.syncStrategy.{name}.force', False)})"
            for name in ("apply", "hook")) + "))",
        f"(!has({o}.initiatedBy) || {equal_or_unset(o + '.initiatedBy.automated', False)})",
        f"(!has({o}.retry) || {equal_or_unset(o + '.retry.limit', 0)})",
    )) + ")")
    app_rules = (
        (source, "The sole application source, revision, path, and destination are pinned."),
        (manual, "Automatic sync and global sync overrides are disabled."),
        (operations, "Only manual, full, non-pruning sync of the pinned revision is admitted."),
    )

    project_scope = (f"request.name == {cel(PROJECT_NAME)} || {named('object', PROJECT_NAME)}"
                     f" || {named('oldObject', PROJECT_NAME)}")
    project = "object.spec"
    kinds = " || ".join(f'((has(k.group) ? k.group : "") == {cel(group)} && k.kind == {cel(kind)})'
                        for group, kind in allowed)
    project_rules = ((" && ".join((
        f'{project}.sourceRepos == [{cel(config["repositoryUrl"])}]',
        f"size({project}.destinations) == 1", same_destination(project + ".destinations[0]", config),
        f"{project}.permitOnlyProjectScopedClusters == true", list_empty(project + ".clusterResourceWhitelist"),
        f'size({project}.clusterResourceBlacklist) == 1 && {project}.clusterResourceBlacklist[0].group == "*"'
        f' && {project}.clusterResourceBlacklist[0].kind == "*"',
        f"size({project}.namespaceResourceWhitelist) == {len(allowed)}",
        f"{project}.namespaceResourceWhitelist.all(k, {kinds})",
        list_empty(project + ".roles"), list_empty(project + ".sourceNamespaces"),
        list_empty(project + ".destinationServiceAccounts"),
    )), "The IMBC project is restricted to the approved repository, destination and kinds."),)
    return kube_list(
        *admission_policy(config, "imbc-r2-application-boundary", "applications", app_scope, app_rules),
        *admission_policy(config, "imbc-r2-project-boundary", "appprojects", project_scope, project_rules),
    )


def write_package(path, control, bootstrap, receipt):
    check(path.parent.is_dir() and not os.path.lexists(path), "output-must-be-new")
    with tempfile.TemporaryDirectory(prefix=".imbc-argo-handoff-", dir=path.parent) as folder:
        staging = Path(folder) / "package"
        staging.mkdir(mode=0o700)
        for name, body in (("argo-control-plane.json", control), ("platform-admission-bootstrap.json", bootstrap),
                           ("handoff-receipt.json", receipt)):
            (staging / name).write_text(json.dumps(body, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        check(not os.path.lexists(path), "output-must-be-new")
        staging.rename(path)


def prepare(args):
    config = approved(read_local(args.approval), args.approval_sha256)
    roles, seccomp, journal = participants(config, read_local(args.oci_receipt), read_local(args.live_receipt))
    manifests = bundle_from_git(args.repo, config)
    allowed = workload_inventory(manifests, config, roles, seccomp)
    control = control_plane(config, allowed)
    bootstrap = admission_bootstrap(config, allowed)
    receipt = {
        "version": 1, "kind": "imbc-manual-argo-handoff", "releaseCommit": config["releaseCommit"],
        "sourceSha": config["sourceSha"], "platform": config["platform"], "environment": config["environment"],
        "approvalSha256": args.approval_sha256, "bundleSha256": config["bundleSha256"], "journalSha256": journal,
        "verification": config["verification"], "manifestCount": len(manifests),
        "controlPlaneSha256": sha((json.dumps(control, indent=2, sort_keys=True) + "\n").encode("utf-8")),
        "admissionBootstrapSha256": sha((json.dumps(bootstrap, indent=2, sort_keys=True) + "\n").encode("utf-8")),
        "liveReceiptsPinned": True, "liveAdmissionQualifiedByThisTool": False,
        "syncAuthorized": False, "deployed": False,
    }
    write_package(args.output, control, bootstrap, receipt)
    print("IMBC_ARGO_HANDOFF=manual-review-package")


class Args(argparse.ArgumentParser):
    def error(self, _):
        self.exit(2, "IMBC_ARGO_HANDOFF=refused reason=invalid-arguments\n")


def main():
    os.umask(0o077)
    parser = Args(description=__doc__, allow_abbrev=False)
    commands = parser.add_subparsers(dest="action", required=True)
    command = commands.add_parser("prepare", help="verify approved inputs and write separate local handoff files",
                                  allow_abbrev=False)
    command.add_argument("--repo", type=Path, required=True)
    command.add_argument("--approval", type=Path, required=True)
    command.add_argument("--approval-sha256", required=True)
    command.add_argument("--oci-receipt", type=Path, required=True)
    command.add_argument("--live-receipt", type=Path, required=True)
    command.add_argument("--output", type=Path, required=True)
    measure = commands.add_parser("bundle-pin", help="measure a local Git bundle for independent review",
                                  allow_abbrev=False)
    measure.add_argument("--repo", type=Path, required=True)
    measure.add_argument("--repository-url", required=True)
    measure.add_argument("--release-commit", required=True)
    measure.add_argument("--bundle-path", required=True)
    args = parser.parse_args()
    try:
        if args.action == "prepare":
            prepare(args)
        else:
            spec = {"repositoryUrl": args.repository_url, "releaseCommit": args.release_commit,
                    "bundlePath": args.bundle_path}
            immutable_git_source(spec)
            data = bundle_from_git(args.repo, spec)
            print(json.dumps({"kind": "imbc-bundle-measurement-only", "manifestCount": len(data),
                              "bundleSha256": sha(bundle_index(data))}, sort_keys=True))
    except (Refused, OSError, UnicodeError, subprocess.TimeoutExpired, TypeError, KeyError) as exc:
        reason = str(exc) if isinstance(exc, Refused) else "local-input-or-git-failed"
        print(f"IMBC_ARGO_HANDOFF=refused reason={reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
