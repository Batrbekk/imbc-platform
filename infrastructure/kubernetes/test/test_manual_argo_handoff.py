"""Offline, local Git only. Receipts and manifests are invented for refusal controls."""

import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "prepare-manual-argo-handoff.py"
SPEC = importlib.util.spec_from_file_location("handoff", SCRIPT)
HANDOFF = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HANDOFF)
SOURCE = "a" * 40
GIT = "https://git.imbc-fixture.kz/ops/releases.git"
BASE_PATH = "releases/imbc/production/r2-reviewed/manifests"
SERVER = "https://api.cluster-fixture.kz:6443"
REGISTRY = "registry.build-fixture.kz/imbc"
SECRET_MARKER = "SYNTHETIC_SECRET_SENTINEL"
FINGERPRINT = "7" * 64
BASE_CONFIG = {
    "version": 1, "environment": "production", "repositoryUrl": GIT, "releaseCommit": "b" * 40, "sourceSha": SOURCE,
    "bundlePath": BASE_PATH, "bundleSha256": "c" * 64, "platform": "linux/amd64",
    "destination": {"server": SERVER, "namespace": HANDOFF.KUBE_NAMESPACE}, "argoNamespace": "imbc-system",
    "registryPath": REGISTRY, "identityMode": "external-realm",
    "verification": {"ociIntegritySha256": "6" * 64, "liveAcceptanceSha256": "8" * 64},
}


def raw(value):
    return json.dumps(value, sort_keys=True).encode("utf-8")


def oci_manifest_receipt():
    roles = {name: {"manifestDigest": "sha256:" + str(i) * 64, "configDigest": "sha256:" + "f" * 64,
                    "indexSha256": "e" * 64}
             for i, name in enumerate(("api", "web", "identity", "renderer", "file-cutover"), 1)}
    roles["worker"] = roles["migrator"] = roles["api"]
    return {"version": 1, "kind": "oci-static-integrity", "release": 2, "sourceSha": SOURCE, "platform": "linux/amd64",
            "approvalSha256": "c" * 64, "journalSha256": "d" * 64,
            "migrations": [{"tag": "0000_fixture", "sha256": "e" * 64},
                           {"tag": "0060_forecast_imbc_staff_read", "sha256": "f" * 64}],
            "roles": roles}


def fixture_resource(api, kind, name, **rest):
    return {"apiVersion": api, "kind": kind, "metadata": {"name": name, "namespace": HANDOFF.KUBE_NAMESPACE}, **rest}


def fixture_bundle(identity="external-realm"):
    roles = oci_manifest_receipt()["roles"]
    deployments, services = dict(HANDOFF.WORKLOADS), dict(HANDOFF.SERVICES)
    if identity == "bundled-keycloak":
        deployments["imbc-keycloak"] = {"keycloak": "identity"}
        services["keycloak"] = "imbc-keycloak"

    def pod_container(name, role):
        result = {"name": name, "image": f"{REGISTRY}/{HANDOFF.ROLE_NAMES[role]}@{roles[role]['manifestDigest']}",
                  "imagePullPolicy": "IfNotPresent",
                  "securityContext": {"allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True,
                                      "capabilities": {"drop": ["ALL"]}}}
        if role == "renderer":
            result["securityContext"].update(runAsUser=1000, runAsGroup=1000, seccompProfile={
                "type": "Localhost", "localhostProfile": f"imbc/renderer-{FINGERPRINT}.json"})
            result["command"] = ["/app/renderer-with-lock.sh"]
            result["env"] = [{"name": "RENDER_SOCKET", "value": "/run/imbc-renderer/pages.sock"}]
        return result

    resources = {
        f"deployment-{name}.json": fixture_resource("apps/v1", "Deployment", name, spec={
            "replicas": 2,
            "template": {"spec": {"nodeSelector": {"kubernetes.io/os": "linux", "kubernetes.io/arch": "amd64"},
                                  "serviceAccountName": "imbc-workload", "automountServiceAccountToken": False,
                                  "containers": [pod_container(key, role) for key, role in parts.items()]}},
        }) for name, parts in deployments.items()
    }
    resources.update({f"service-{name}.json": fixture_resource("v1", "Service", name, spec={
        "selector": {"app.kubernetes.io/name": owner}, "ports": [{"port": 3001}]})
        for name, owner in services.items()})
    resources.update({f"pdb-{name}.json": fixture_resource("policy/v1", "PodDisruptionBudget", name, spec={})
                      for name in HANDOFF.BUDGETS})
    resources.update({f"policy-{name}.json": fixture_resource("networking.k8s.io/v1", "NetworkPolicy", name, spec={})
                      for name in HANDOFF.POLICIES})
    resources["account.json"] = fixture_resource("v1", "ServiceAccount", "imbc-workload", automountServiceAccountToken=False)
    resources["config.json"] = fixture_resource("v1", "ConfigMap", "imbc-config", data={"DEV_FIXED_OTP_ENABLED": "false"})
    return resources


def pinned_receipts(config):
    oci = raw(oci_manifest_receipt())
    oci_sha = HANDOFF.sha(oci)
    acceptance = {
        "version": 1, "kind": "imbc-live-acceptance", **{k: config[k] for k in HANDOFF.SCOPE},
        "ociIntegritySha256": oci_sha, "journalSha256": "d" * 64, "rendererSeccompSha256": FINGERPRINT,
        "gates": {name: "9" * 64 for name in HANDOFF.GATES},
    }
    config["verification"] = {"ociIntegritySha256": oci_sha, "liveAcceptanceSha256": HANDOFF.sha(raw(acceptance))}
    return oci, raw(acceptance)


class ApprovalTests(unittest.TestCase):
    def test_rejects_unqualified_sources_destinations_and_mutable_refs(self):
        for field, value, reason in [
            ("sourceSha", "main", "immutable-commit-required"),
            ("releaseCommit", "refs/tags/v2", "immutable-commit-required"),
            ("releaseCommit", "0" * 40, "immutable-commit-required"),
            ("repositoryUrl", "https://token@git.imbc-fixture.kz/ops/releases.git", "repository-url"),
            ("repositoryUrl", GIT + "?token=" + SECRET_MARKER, "repository-url"),
            ("bundlePath", "infrastructure/kubernetes/overlays/production", "rendered-bundle-path"),
            ("bundlePath", "releases/imbc/production/as-preview/manifests", "rendered-bundle-path"),
            ("bundlePath", "releases/imbc/production/latest/manifests", "rendered-bundle-path"),
            ("bundlePath", BASE_PATH + "/../other", "rendered-bundle-path"),
            ("destination", {"server": "https://kubernetes.default.svc", "namespace": HANDOFF.KUBE_NAMESPACE},
             "invalid-destination"),
            ("destination", {"server": SERVER + "/", "namespace": HANDOFF.KUBE_NAMESPACE}, "invalid-destination"),
            ("destination", {"server": SERVER, "namespace": "*"}, "invalid-destination"),
            ("destination", {"name": "in-cluster", "namespace": HANDOFF.KUBE_NAMESPACE}, "invalid-destination"),
            ("argoNamespace", HANDOFF.KUBE_NAMESPACE, "invalid-argo-namespace"),
        ]:
            with self.subTest(field=field, reason=reason):
                encoded = raw({**BASE_CONFIG, field: value})
                with self.assertRaisesRegex(HANDOFF.Refused, f"^{reason}$"):
                    HANDOFF.approved(encoded, HANDOFF.sha(encoded))

    def test_live_acceptance_must_bind_exact_target_and_every_gate(self):
        config = copy.deepcopy(BASE_CONFIG)
        oci, live = pinned_receipts(config)
        self.assertEqual(HANDOFF.participants(config, oci, live)[1], FINGERPRINT)
        with self.assertRaisesRegex(HANDOFF.Refused, "^live-receipt-pin$"):
            HANDOFF.participants(config, oci, live + b" ")
        modified = json.loads(live)
        modified["destination"]["server"] = "https://wrong.fixture.kz"
        config["verification"]["liveAcceptanceSha256"] = HANDOFF.sha(raw(modified))
        with self.assertRaisesRegex(HANDOFF.Refused, "^live-receipt-scope$"):
            HANDOFF.participants(config, oci, raw(modified))
        _, live = pinned_receipts(config)
        incomplete = json.loads(live)
        del incomplete["gates"]["strIsolationAndEdge"]
        config["verification"]["liveAcceptanceSha256"] = HANDOFF.sha(raw(incomplete))
        with self.assertRaisesRegex(HANDOFF.Refused, "^live-gate-inventory$"):
            HANDOFF.participants(config, oci, raw(incomplete))

    def test_oci_receipt_must_be_independently_pinned_and_preserve_shared_api_roles(self):
        config = copy.deepcopy(BASE_CONFIG)
        oci, live = pinned_receipts(config)
        with self.assertRaisesRegex(HANDOFF.Refused, "^oci-receipt-pin$"):
            HANDOFF.participants(config, oci + b" ", live)
        inspected = json.loads(oci)
        inspected["roles"]["migrator"]["manifestDigest"] = "sha256:" + "b" * 64
        config["verification"]["ociIntegritySha256"] = HANDOFF.sha(raw(inspected))
        changed_live = json.loads(live)
        changed_live["ociIntegritySha256"] = config["verification"]["ociIntegritySha256"]
        config["verification"]["liveAcceptanceSha256"] = HANDOFF.sha(raw(changed_live))
        with self.assertRaisesRegex(HANDOFF.Refused, "^oci-receipt-image-graph$"):
            HANDOFF.participants(config, raw(inspected), raw(changed_live))


class ManifestTests(unittest.TestCase):
    def verify(self, resources, identity="external-realm"):
        return HANDOFF.workload_inventory({name: raw(item) for name, item in resources.items()},
                                          {**BASE_CONFIG, "identityMode": identity},
                                          oci_manifest_receipt()["roles"], FINGERPRINT)

    def test_minimal_namespace_privileges_cover_both_explicit_identity_modes(self):
        allowed = self.verify(fixture_bundle())
        self.assertEqual(set(allowed), {("", "ConfigMap"), ("", "Service"), ("", "ServiceAccount"),
                                        ("apps", "Deployment"), ("policy", "PodDisruptionBudget"),
                                        ("networking.k8s.io", "NetworkPolicy")})
        bundled = fixture_bundle("bundled-keycloak")
        self.assertEqual(self.verify(bundled, "bundled-keycloak"), allowed)
        with self.assertRaisesRegex(HANDOFF.Refused, "^resource-kind-name-or-duplicate$"):
            self.verify(bundled)

    def test_separate_platform_resources_and_migration_cannot_enter_bundle(self):
        for api, kind, name in [
            ("v1", "Secret", "imbc-runtime"),
            ("v1", "Namespace", "imbc-production"),
            ("external-secrets.io/v1", "ExternalSecret", "imbc-runtime"),
            ("rbac.authorization.k8s.io/v1", "RoleBinding", "grant"),
            ("networking.k8s.io/v1", "Ingress", "platform-edge"),
            ("batch/v1", "Job", "imbc-migrate"),
            ("apps/v1", "StatefulSet", "postgres"),
        ]:
            with self.subTest(kind=kind), self.assertRaisesRegex(HANDOFF.Refused, "^resource-kind-name-or-duplicate$"):
                self.verify({**fixture_bundle(), "external.json": fixture_resource(api, kind, name)})

    def test_refuses_renderer_missing_or_wrong_digest_profile_and_inert_or_privileged_pods(self):
        cases = ("no-str", "wrong-profile", "mutable-image", "zero-replicas", "foreign-namespace",
                 "argo-hook", "host-path", "external-service")
        for case in cases:
            d = fixture_bundle()
            workload = d["deployment-imbc-str-api.json"]
            pod = workload["spec"]["template"]["spec"]
            renderer = pod["containers"][1]
            if case == "no-str":
                del d["deployment-imbc-str-api.json"]
                reason = "required-workloads-missing"
            elif case == "wrong-profile":
                renderer["securityContext"]["seccompProfile"]["localhostProfile"] = "untrusted.json"
                reason = "renderer-isolation-contract"
            elif case == "mutable-image":
                renderer["image"] = f"{REGISTRY}/tool:stable"
                reason = "workload-immutable-image"
            elif case == "zero-replicas":
                workload["spec"]["replicas"] = 0
                reason = "inert-workload"
            elif case == "foreign-namespace":
                workload["metadata"]["namespace"] = "default"
                reason = "manifest-namespace-or-name"
            elif case == "argo-hook":
                workload["metadata"]["annotations"] = {"argocd.argoproj.io/hook": "PreSync"}
                reason = "sync-hook-or-override"
            elif case == "host-path":
                pod["volumes"] = [{"name": "breakout", "hostPath": {"path": "/synthetic"}}]
                reason = "external-volume-or-service-token"
            else:
                d["service-api.json"]["spec"]["type"] = "LoadBalancer"
                reason = "service-not-private"
            with self.subTest(case=case), self.assertRaisesRegex(HANDOFF.Refused, f"^{reason}$"):
                self.verify(d)


class LocalGitTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="imbc-manual-argo-fixture-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init")
        self.git("remote", "add", "origin", GIT)
        self.directory = self.repo / BASE_PATH
        self.directory.mkdir(parents=True)
        sources = {name: raw(item) for name, item in fixture_bundle().items()}
        for name, data in sources.items():
            (self.directory / name).write_bytes(data)
        self.publish_fixture()
        self.commit = self.git("rev-parse", "HEAD").strip()
        self.config = {**copy.deepcopy(BASE_CONFIG), "releaseCommit": self.commit,
                       "bundleSha256": HANDOFF.sha(HANDOFF.bundle_index(sources))}
        self.oci, self.live = pinned_receipts(self.config)

    def git(self, *args):
        output = subprocess.run(["/usr/bin/git", "-C", str(self.repo), "-c", "user.name=Fixture",
                                 "-c", "user.email=fixture@trace.local", "-c", "core.hooksPath=/dev/null", *args],
                                check=True, timeout=10, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        return output.stdout.decode("ascii")

    def publish_fixture(self):
        self.git("add", "--all")
        self.git("commit", "-m", "synthetic")

    def run_prepare(self, config=None, oci=None, live=None, expected_sha=None, repo=None):
        config_raw = raw(config or self.config)
        for name, content in (("approval.json", config_raw), ("oci.json", oci or self.oci),
                              ("acceptance.json", live or self.live)):
            (self.root / name).write_bytes(content)
        out = self.root / "result"
        result = subprocess.run([sys.executable, "-I", str(SCRIPT), "prepare", "--repo", str(repo or self.repo), "--approval",
                                 str(self.root / "approval.json"), "--approval-sha256", expected_sha or HANDOFF.sha(config_raw),
                                 "--oci-receipt", str(self.root / "oci.json"), "--live-receipt",
                                 str(self.root / "acceptance.json"), "--output", str(out)],
                                capture_output=True, timeout=20)
        return result, out

    def test_package_binds_exact_repo_commit_path_namespace_and_manual_operation(self):
        (self.directory / "deployment-imbc-api.json").write_text(SECRET_MARKER)
        result, out = self.run_prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(SECRET_MARKER.encode(), result.stdout + result.stderr)
        receipt = json.loads((out / "handoff-receipt.json").read_bytes())
        self.assertEqual(receipt["manifestCount"], len(fixture_bundle()))
        self.assertFalse(receipt["syncAuthorized"] or receipt["deployed"] or receipt["liveAdmissionQualifiedByThisTool"])
        controls = (out / "argo-control-plane.json").read_bytes()
        policy = (out / "platform-admission-bootstrap.json").read_bytes()
        self.assertEqual(HANDOFF.sha(controls), receipt["controlPlaneSha256"])
        self.assertEqual(HANDOFF.sha(policy), receipt["admissionBootstrapSha256"])
        project, app = json.loads(controls)["items"]
        self.assertEqual(project["spec"]["sourceRepos"], [GIT])
        self.assertEqual(project["spec"]["clusterResourceWhitelist"], [])
        self.assertEqual(project["spec"]["destinations"], [self.config["destination"]])
        self.assertTrue(project["spec"]["permitOnlyProjectScopedClusters"])
        self.assertNotIn("roles", project["spec"])
        self.assertEqual(app["spec"]["source"], {"path": BASE_PATH, "repoURL": GIT, "targetRevision": self.commit,
                                                "directory": {"recurse": False, "include": "*.json"}})
        self.assertNotIn("syncPolicy", app["spec"])
        self.assertNotIn("finalizers", app["metadata"])
        application_policy, binding, project_policy, project_binding = json.loads(policy)["items"]
        self.assertEqual(application_policy["spec"]["failurePolicy"], "Fail")
        self.assertEqual(binding["spec"]["validationActions"], ["Deny"])
        self.assertEqual(project_binding["spec"]["validationActions"], ["Deny"])
        self.assertEqual(application_policy["spec"]["matchConstraints"]["resourceRules"][0]["resources"], ["applications"])
        self.assertEqual(project_policy["spec"]["matchConstraints"]["resourceRules"][0]["resources"], ["appprojects"])
        spec_lock = " ".join(rule["expression"] for rule in application_policy["spec"]["validations"])
        for item in (GIT, BASE_PATH, SERVER, self.commit, "operation.sync.prune == false", "operation.sync.source",
                     "spec.syncPolicy.automated", "request.operation != \"DELETE\""):
            self.assertIn(item, spec_lock)
        # The ordinary manual full sync can use the exact SHA and omit
        # manifests (or supply an empty list). An inline manifest overrides Git
        # in Argo; the operation guard must require an absent or empty list.
        source_rule, _, operation_rule = [row["expression"] for row in application_policy["spec"]["validations"][1:]]
        self.assertIn(f'(!has(object.operation.sync.revision) || object.operation.sync.revision in ["", "{self.commit}"])',
                      operation_rule)
        self.assertIn("(!has(object.operation.sync.manifests) || size(object.operation.sync.manifests) == 0)",
                      operation_rule)
        self.assertNotIn("sourceHydrator", app["spec"])
        self.assertIn("!has(object.spec.sourceHydrator)", source_rule)
        self.assertNotIn("destinationServiceAccounts", project["spec"])
        self.assertIn("(!has(object.spec.destinationServiceAccounts) || size(object.spec.destinationServiceAccounts) == 0)",
                      project_policy["spec"]["validations"][1]["expression"])
        # An existing result is refused without overwriting it.
        again, _ = self.run_prepare()
        self.assertIn(b"output-must-be-new", again.stderr)
        self.assertEqual((out / "argo-control-plane.json").read_bytes(), controls)

    def test_measurement_and_pins_cannot_trust_a_working_tree_or_an_alternate_origin(self):
        measure = subprocess.run([sys.executable, str(SCRIPT), "bundle-pin", "--repo", str(self.repo),
                                  "--repository-url", GIT, "--release-commit", self.commit, "--bundle-path", BASE_PATH],
                                 capture_output=True, timeout=20, check=True)
        self.assertEqual(json.loads(measure.stdout)["bundleSha256"], self.config["bundleSha256"])
        self.assertIn(b"measurement-only", measure.stdout)
        self.git("config", "--add", "remote.origin.url", "https://alternate.fixture.kz/ops/releases.git")
        result, out = self.run_prepare()
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"git-origin-mismatch", result.stderr)
        self.assertFalse(out.exists())

    def test_symlink_or_unrendered_manifest_in_approved_commit_refuses(self):
        extra = self.directory / "alias.json"
        extra.symlink_to("config.json")
        self.publish_fixture()
        config = {**self.config, "releaseCommit": self.git("rev-parse", "HEAD").strip()}
        oci, live = pinned_receipts(config)
        result, out = self.run_prepare(config, oci, live)
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"non-rendered-bundle-entry", result.stderr)
        self.assertFalse(out.exists())

    def test_checkout_ident_expands_a_pinned_blob_and_both_subcommands_refuse(self):
        manifest = fixture_bundle()["config.json"]
        manifest["data"]["MARKER"] = "$Id$"
        path = self.directory / "config.json"
        path.write_bytes(raw(manifest))
        (self.repo / ".gitattributes").write_text("*.json ident\n")
        self.publish_fixture()
        relative = str(path.relative_to(self.repo))
        original = self.git("cat-file", "blob", "HEAD:" + relative).encode("ascii")
        path.unlink()
        self.git("checkout-index", "--force", "--", relative)
        self.assertIn(b'"$Id$"', original)
        self.assertIn(b'"$Id: ', path.read_bytes())
        self.assertNotEqual(path.read_bytes(), original)
        head = self.git("rev-parse", "HEAD").strip()
        bundle = {name: raw(resource) for name, resource in fixture_bundle().items()}
        bundle[path.name] = original
        config = {**self.config, "releaseCommit": head, "bundleSha256": HANDOFF.sha(HANDOFF.bundle_index(bundle))}
        oci, live = pinned_receipts(config)
        result, out = self.run_prepare(config, oci, live)
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"committed-git-attributes", result.stderr)
        self.assertFalse(out.exists())
        measure = subprocess.run([sys.executable, str(SCRIPT), "bundle-pin", "--repo", str(self.repo),
                                  "--repository-url", GIT, "--release-commit", head, "--bundle-path", BASE_PATH],
                                 capture_output=True, timeout=20)
        self.assertEqual(measure.returncode, 1)
        self.assertIn(b"committed-git-attributes", measure.stderr)

    def test_refuses_attributes_at_each_ancestor_and_within_the_flat_bundle(self):
        ancestors = (self.repo, *reversed([path for path in self.directory.parents if self.repo in path.parents]),
                     self.directory)
        for prefix in ancestors:
            with self.subTest(prefix=prefix.relative_to(self.repo)):
                attr = prefix / ".gitattributes"
                attr.write_text("# Even an inapplicable attributes file is refused.\n")
                self.publish_fixture()
                config = {**self.config, "releaseCommit": self.git("rev-parse", "HEAD").strip()}
                oci, live = pinned_receipts(config)
                result, out = self.run_prepare(config, oci, live, repo=self.directory)
                self.assertEqual(result.returncode, 1)
                self.assertIn(b"committed-git-attributes", result.stderr)
                self.assertFalse(out.exists())
                self.git("reset", "--hard", self.commit)
        nested = self.directory / "nested"
        nested.mkdir()
        (nested / ".gitattributes").write_text("*.json ident\n")
        self.publish_fixture()
        config = {**self.config, "releaseCommit": self.git("rev-parse", "HEAD").strip()}
        oci, live = pinned_receipts(config)
        result, out = self.run_prepare(config, oci, live)
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"non-rendered-bundle-entry", result.stderr)
        self.assertFalse(out.exists())

    def test_sibling_committed_attributes_and_uncommitted_root_attributes_do_not_affect_bundle(self):
        sibling = self.directory.parent / "unrelated"
        sibling.mkdir()
        (sibling / ".gitattributes").write_text("*.json ident\n")
        self.publish_fixture()
        (self.repo / ".gitattributes").write_text("*.json ident\n")
        config = {**self.config, "releaseCommit": self.git("rev-parse", "HEAD").strip()}
        oci, live = pinned_receipts(config)
        result, out = self.run_prepare(config, oci, live, repo=self.directory)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(out.exists())


if __name__ == "__main__":
    unittest.main()
