"""Offline, local Git only. Receipts and manifests are invented for refusal controls."""

import base64
import atexit
import functools
import tarfile
import sqlite3
import copy
from datetime import datetime, timedelta, timezone
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile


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
ISSUER = "https://identity.cluster-fixture.kz/kc/realms/imbc"
ROUTE = {"OIDC_ISSUER": ISSUER, "OIDC_INTERNAL_URL": "https://identity.cluster-fixture.kz", "KEYCLOAK_REALM": "imbc"}
SERVICE = {"name":"keycloak","port":8080,"containerPort":8080}
FIXTURE_DAY = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
BASE_CONFIG = {
    "version": 2, "environment": "production", "repositoryUrl": GIT, "releaseCommit": "b" * 40, "sourceSha": SOURCE,
    "bundlePath": BASE_PATH, "bundleSha256": "c" * 64, "platform": "linux/amd64",
    "destination": {"server": SERVER, "namespace": HANDOFF.KUBE_NAMESPACE}, "argoNamespace": "imbc-system",
    "registryPath": REGISTRY, "identityMode": "external-realm",
    "verification": {"ociIntegritySha256": "6" * 64, "liveAcceptanceSha256": "8" * 64, "securityDecisionSha256": "9" * 64},
}


def raw(value):
    return json.dumps(value, sort_keys=True).encode("utf-8")


@functools.lru_cache()
def signing_authority(which="approved"):
    # Disposable keys only; never load or print a platform/operator private key.
    d=tempfile.TemporaryDirectory(prefix="imbc-fixture-sca-key-"); atexit.register(d.cleanup)
    key=Path(d.name)/"key"
    subprocess.run(["/usr/bin/ssh-keygen","-q","-t","ed25519","-N","","-C","synthetic","-f",str(key)],check=True,capture_output=True)
    pub=" ".join(key.with_suffix(".pub").read_text().split()[:2])
    return raw({"kind":"imbc-sca-authority.v1","operator":"scan-"+which,"publicKey":pub}),key


def sign(raw_bytes,key,namespace=HANDOFF.SCA_EXEC.NS):
    return subprocess.run(["/usr/bin/ssh-keygen","-q","-Y","sign","-f",str(key),"-n",namespace],
                          input=raw_bytes,capture_output=True,check=True).stdout


def archive_parts(name,platform):
    meta=image_metadata(name,platform); arch=platform.split("/")[1]
    man=base64.b64decode(meta["manifest"]); cfg=base64.b64decode(meta["config"]); layer=("fake-layer-"+name).encode()
    desc={"mediaType":HANDOFF.SCA_EXEC.MANIFEST,"size":len(man),"digest":meta["manifestDigest"],"platform":{"os":"linux","architecture":arch}}
    index=raw({"schemaVersion":2,"mediaType":HANDOFF.SCA_EXEC.INDEX,"manifests":[desc]})
    out=io.BytesIO()
    with tarfile.open(fileobj=out,mode="w",format=tarfile.USTAR_FORMAT) as t:
        files={"index.json":index,"oci-layout":raw({"imageLayoutVersion":"1.0.0"})}
        files.update({"blobs/sha256/"+HANDOFF.sha(v):v for v in (man,cfg,layer)})
        for n,b in sorted(files.items()):
            entry=tarfile.TarInfo(n);entry.size=len(b);t.addfile(entry,io.BytesIO(b))
    return out.getvalue(),HANDOFF.sha(index)


def oci_manifest_receipt():
    roles = {n: {"manifestDigest": image_metadata(n)["manifestDigest"], "configDigest": image_metadata(n)["imageID"],
                 "indexSha256": archive_parts(n,"linux/amd64")[1]} for n in HANDOFF.SECURITY_ROLES}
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

    def pod_container(name, role, workload):
        result = {"name": name, "image": f"{REGISTRY}/{HANDOFF.ROLE_NAMES[role]}@{roles[role]['manifestDigest']}",
                  "imagePullPolicy": "IfNotPresent",
                  "securityContext": {"allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True,
                                      "capabilities": {"drop": ["ALL"]}}}
        if role in ("api", "worker"):
            result["env"] = [{"name":k,"value":v} for k,v in {**ROUTE,"NODE_ENV":"production","DEPLOYMENT_ENV":"production",
                "DEV_FIXED_OTP_ENABLED":"false","COOKIE_SECURE":"true","PROCESS_ROLE":role,"OIDC_CLIENT_ID":"imbc-bff",
                "KEYCLOAK_ADMIN_CLIENT_ID":"imbc-admin-api"}.items()]
            for k in ("DATABASE_URL","S3_ACCESS_KEY","S3_SECRET_KEY","OIDC_CLIENT_SECRET","KEYCLOAK_ADMIN_CLIENT_SECRET","SESSION_SECRET","SMTP_URL"):
                result["env"].append({"name":k,"valueFrom":{"secretKeyRef":{"name":"imbc-"+role+"-runtime","key":k}}})
            for k in ("PUBLIC_URL","S3_ENDPOINT"):
                result["env"].append({"name":k,"valueFrom":{"configMapKeyRef":{"name":"imbc-config","key":k}}})
            if role=="worker":result["args"]=["node","dist/worker.js"]
            if workload=="imbc-str-api":result["env"].append({"name":"TECHNICAL_REQUIREMENTS_RENDERER_SOCKET","value":"/run/imbc-renderer/pages.sock"})
        if role == "identity":
            result["ports"] = [{"name":"https-peer", "containerPort":8080}]
            result["args"]=["start","--optimized"]
            result["env"]=[{"name":k,"value":v} for k,v in {"KC_DB":"postgres","KC_HTTP_ENABLED":"true","KC_HTTP_RELATIVE_PATH":"/kc",
               "KC_HOSTNAME":ROUTE["OIDC_INTERNAL_URL"]+"/kc","KC_PROXY_HEADERS":"xforwarded","KC_HOSTNAME_BACKCHANNEL_DYNAMIC":"false"}.items()]
            for k in ("KC_DB_URL","KC_DB_USERNAME","KC_DB_PASSWORD"):
                result["env"].append({"name":k,"valueFrom":{"secretKeyRef":{"name":"imbc-keycloak-db","key":k}}})
        if role == "renderer":
            result["securityContext"].update(runAsUser=1000, runAsGroup=1000, seccompProfile={
                "type": "Localhost", "localhostProfile": f"imbc/renderer-{FINGERPRINT}.json"})
            result["command"] = ["/app/renderer-with-lock.sh"]
            result["env"] = [{"name": "RENDER_SOCKET", "value": "/run/imbc-renderer/pages.sock"}]
        result["volumeMounts"]=[{"name":key,"mountPath":dest,**({"readOnly":True} if ro else {})}
                                for key,(dest,ro) in HANDOFF.LAUNCH.dir_shapes(workload)[1][name].items()]
        return result

    resources = {
        f"deployment-{name}.json": fixture_resource("apps/v1", "Deployment", name, spec={
            "replicas": 2,
            "selector":{"matchLabels":{"app.kubernetes.io/name":name}},
            "template": {"metadata":{"labels":{"app.kubernetes.io/name":name}},
                         "spec": {"nodeSelector": {"kubernetes.io/os": "linux", "kubernetes.io/arch": "amd64"},
                                  "serviceAccountName": "imbc-workload", "automountServiceAccountToken": False,
                                  "enableServiceLinks":False,
                                  "volumes":[{"name":k,"emptyDir":{**({"medium":m} if m else {}),"sizeLimit":size}}
                                             for k,(size,m) in HANDOFF.LAUNCH.dir_shapes(name)[0].items()],
                                  "containers": [pod_container(key, role, name) for key, role in parts.items()]}},
        }) for name, parts in deployments.items()
    }
    resources.update({f"service-{name}.json": fixture_resource("v1", "Service", name, spec={
        "selector": {"app.kubernetes.io/name": owner}, "ports": [{"port": 3001}]})
        for name, owner in services.items()})
    if identity == "bundled-keycloak":
        resources["service-keycloak.json"]["spec"]["ports"] = [{"name":"https-peer","port":8080,"targetPort":"https-peer"}]
    resources.update({f"pdb-{name}.json": fixture_resource("policy/v1", "PodDisruptionBudget", name, spec={})
                      for name in HANDOFF.BUDGETS})
    resources.update({f"policy-{name}.json": fixture_resource("networking.k8s.io/v1", "NetworkPolicy", name, spec={})
                      for name in HANDOFF.POLICIES})
    resources["account.json"] = fixture_resource("v1", "ServiceAccount", "imbc-workload", automountServiceAccountToken=False)
    resources["config.json"] = fixture_resource("v1", "ConfigMap", "imbc-config",
                                                 data={"DEV_FIXED_OTP_ENABLED": "false","PUBLIC_URL":"https://portal.cluster-fixture.kz","S3_ENDPOINT":"https://objects.cluster-fixture.kz", **ROUTE})
    return resources


def image_metadata(name, platform="linux/amd64"):
    arch = platform.split("/")[1]
    ent,cmd,wd=HANDOFF.LAUNCH.IMAGE.get(name,([],[],"/"))
    user,environ=HANDOFF.LAUNCH.IMAGE_ENV.get(name,("1000",{}))
    config = raw({"os": "linux", "architecture": arch, "config": {"User":user,"Env":[k+"="+v for k,v in environ.items()],"Entrypoint":ent,"Cmd":cmd,"WorkingDir":wd,"Labels": {
        "role": name, "org.opencontainers.image.revision": SOURCE if name != "external" else "d" * 40}}})
    layer=("fake-layer-"+name).encode()
    manifest=raw({"schemaVersion":2,"mediaType":HANDOFF.SCA_EXEC.MANIFEST,
                  "config":{"mediaType":HANDOFF.SCA_EXEC.CONFIG,"size":len(config),"digest":"sha256:"+HANDOFF.sha(config)},
                  "layers":[{"mediaType":"application/vnd.oci.image.layer.v1.tar","size":len(layer),"digest":"sha256:"+HANDOFF.sha(layer)}]})
    return {"manifestDigest": "sha256:"+HANDOFF.sha(manifest), "imageID": "sha256:"+HANDOFF.sha(config),
            "manifest": base64.b64encode(manifest).decode(), "config": base64.b64encode(config).decode(),
            "architecture": arch, "os": "linux"}


def security_fixture(config, tweak=None, external_platform="linux/amd64"):
    now = FIXTURE_DAY
    stamp = lambda value: value.strftime("%Y-%m-%dT%H:%M:%SZ")
    start, expiry = stamp(now), stamp(now+timedelta(days=5))
    blobs = {}
    def add(b):
        b = b if isinstance(b, bytes) else raw(b)
        k = HANDOFF.sha(b); blobs[k] = b
        return k
    scope = {k: config[k] for k in HANDOFF.SCOPE}
    identity_role = "external" if config["identityMode"] == "external-realm" else "identity"
    inspection = add(b"invented inspection of effective target image, runtime mounts and providers")
    identity_platform = external_platform if identity_role=="external" else config["platform"]
    target = {"issuer": ISSUER, "internalOrigin": ROUTE["OIDC_INTERNAL_URL"], "adminRealm":ROUTE["KEYCLOAK_REALM"], "platform":identity_platform,
              "manifestDigest": image_metadata(identity_role,identity_platform)["manifestDigest"],
              "configDigest":image_metadata(identity_role,identity_platform)["imageID"]}
    if tweak: tweak("target",target)
    common = {**target, **{k:config[k] for k in ("destination","identityMode")}, "observedAt":start}
    instances=[]; refs=[]
    for i in range(2):
        binding = add(f"invented serving replica {i}".encode()); instances.append(binding)
        item = {"kind":"imbc-serving-identity-instance.v1", **common, "instanceBindingSha256":binding,
                "additionalProviderSha256":[], "inspectionEvidenceSha256":add(f"invented observed runtime {i}".encode())}
        if tweak: tweak("instance-"+str(i),item)
        refs.append(add(item))
    provider = {"kind": "imbc-effective-identity-providers.v2", **common, "servingReplicas":2,"allServingReplicasMatch":True,
                "additionalProviderSha256": [], "instanceReceipts":refs, "inspectionEvidenceSha256": inspection}
    if tweak: tweak("provider", provider)
    target["providerInventorySha256"] = add(provider)
    target["bundledService"]=copy.deepcopy(SERVICE) if identity_role=="identity" else None
    meta = {"issuer":ISSUER, **{k:ISSUER+"/protocol/openid-connect/"+v for k,v in
             {"authorization_endpoint":"auth","token_endpoint":"token","jwks_uri":"certs","end_session_endpoint":"logout"}.items()}}
    if tweak: tweak("discovery",meta)
    observed={"kind":"imbc-identity-route.v1",**common,"bundledService":target["bundledService"],"providerInventorySha256":target["providerInventorySha256"],
              "servingInstanceBindings":sorted(instances),"discoverySha256":add(meta),"routingEvidenceSha256":add(b"invented observation of route and backends")}
    if tweak:tweak("route",observed)
    target["routeEvidenceSha256"]=add(observed)
    oci = raw(oci_manifest_receipt())
    live = {"version": 3, "kind": "imbc-live-acceptance", **scope, "ociIntegritySha256": HANDOFF.sha(oci),
            "journalSha256": "d"*64, "rendererSeccompSha256": FINGERPRINT, "effectiveIdentity": target,
            "gates": {name:"9"*64 for name in HANDOFF.GATES}}
    fake = io.BytesIO()
    with zipfile.ZipFile(fake,"w") as archive:
        for member in ("META-INF/MANIFEST.MF","com/google/common/collect/ImmutableList.class"):
            archive.writestr(zipfile.ZipInfo(member), b"invented, non-executable test bytes")
    fixed = add(fake.getvalue())
    decision = {"kind":"imbc-target-security.v3", "decision":"reviewed-for-manual-handoff", **scope, "ociIntegritySha256":HANDOFF.sha(oci),
                "liveAcceptanceSha256":HANDOFF.sha(raw(live)), "effectiveIdentity": dict(target),
                "securityOwner":"security-fixture", "ownerReviewSha256":add(b"invented responsible owner review"),
                "publishedAt":start, "expiresAt":expiry, "images":{}, "guava": {
                    "advisory":"CVE-2026-102554", "disposition":"fixed-bytes", "identityManifestDigest":target["manifestDigest"],
                    "providerInventorySha256":target["providerInventorySha256"], "routeEvidenceSha256":target["routeEvidenceSha256"], "expiresAt":expiry,
                    "jarSha256":[fixed], "evidenceSha256":add(b"invented qualified fixed bytes review")}}
    authority,key=signing_authority(); root="/scratch/fixture-scan"
    sql=sqlite3.connect(":memory:")
    try:
        sql.execute("create table synthetic_test_only(example text)")
        synthetic_db=sql.serialize()
    finally: sql.close()
    common_exec={"kind":"imbc-target-sca-execution.v1","operator":"scan-approved","authoritySha256":HANDOFF.sha(authority),
        "scope":copy.deepcopy(scope),"ociIntegritySha256":HANDOFF.sha(oci),"liveAcceptanceSha256":HANDOFF.sha(raw(live)),
        "observedAt":start,"root":root,"environment":HANDOFF.SCA_EXEC.environment(root),"networkDenied":True,
        "cleanScratchAndEnvironment":True,"rawOutputsUnmodified":True,"exitCodes":[0,0],"tools":copy.deepcopy(HANDOFF.SCA_EXEC.TOOLS),
        "database":{"expandedSha256":add(synthetic_db),"schemaVersion":"v6.1.10","built":start,
                    "vendorEvidenceSha256":add(b"synthetic vendor DB receipt")},"images":{}}
    for scanner in ("grype","syft"):
        assert add((SCRIPT.parent/("release2-"+scanner+".yaml")).read_bytes())==HANDOFF.SCA_EXEC.TOOLS[scanner]["configSha256"]
    for role in HANDOFF.SECURITY_ROLES:
        platform = identity_platform if role=="identity" else config["platform"]
        meta = image_metadata(identity_role if role=="identity" else role,platform); loc={"path":"/fixture.jar","layerID":"fixture-layer"}
        profile=HANDOFF.sca_profile()
        inventory = {"descriptor":{"name":"syft", **profile["syft"]}, "source":{"type":"image","metadata":meta,"name":"imbc/"+role,"version":meta["manifestDigest"]},
                     "artifacts":[{"id":role, "name":"guava" if role=="identity" else role, "version":"1",
                                   "type":"java-archive" if role=="identity" else "apk", "locations":[loc]}],
                     "files":[{"location":loc,"digests":[{"algorithm":"sha256","value":fixed}]}]}
        scan = {"source":{"type":"image","target":copy.deepcopy(meta)}, "descriptor":{"name":"grype","version":profile["grype"]["version"],
                "configuration":{**profile["grype"]["configuration"],"only-fixed":False,"only-notfixed":False,"ignore-wontfix":False,"ignore":[],"exclude":[],"vex-documents":[],"vex-add":[]},
                "db":{"status":{"valid":True,"built":start,"schemaVersion":"v6.1.10","path":root+"/db/6/vulnerability.db"}},"timestamp":start},"matches":[]}
        if tweak: tweak(role+"-sbom", inventory); tweak(role+"-scan", scan)
        findings = {HANDOFF.sha(HANDOFF.stable(row)): {"disposition":"fixed-bytes", "evidenceSha256":decision["guava"]["evidenceSha256"]}
                    for row in scan["matches"] if row["vulnerability"]["severity"]=="High"}
        publication = {"kind":"imbc-image-publication.v1", "role":role, "destination":config["destination"],
            "platform":platform, "repository":config["registryPath"]+"/"+HANDOFF.ROLE_NAMES.get(role,role),
            "manifestDigest":meta["manifestDigest"], "configDigest":meta["imageID"], "observedAt":start,
            "registryEvidenceSha256":add(("invented publication bytes for "+role).encode())}
        if tweak: tweak(role+"-publication", publication)
        decision["images"][role] = {"manifestDigest":meta["manifestDigest"], "configDigest":meta["imageID"],
            "publicationEvidenceSha256":add(publication), "sbomSha256":add(inventory),
            "rawScanSha256":add(scan),"highDispositions":findings}
        x=decision["images"][role]; ar, ix=archive_parts(identity_role if role=="identity" else role,platform);ar=add(ar)
        rr={k:x[k] for k in ("manifestDigest","configDigest","sbomSha256","rawScanSha256")}
        rr.update(platform=platform,archiveSha256=ar,indexSha256=ix)
        rr.update(HANDOFF.SCA_EXEC.commands(root,role,platform,rr["manifestDigest"],ar))
        if tweak:tweak(role+"-execution",rr)
        common_exec["images"][role]=rr
    if tweak:tweak("execution",common_exec)
    statement=raw(common_exec)
    decision["scanExecution"]={"authoritySha256":HANDOFF.sha(authority),"statementSha256":add(statement),"signatureSha256":add(sign(statement,key))}
    if tweak: tweak("submitted-blobs",blobs); tweak("decision", decision)
    return oci, raw(live), raw(decision), blobs


def pinned_receipts(config):
    oci, live, decision, _ = security_fixture(config)
    config["verification"] = {"ociIntegritySha256":HANDOFF.sha(oci), "liveAcceptanceSha256":HANDOFF.sha(live),
                              "securityDecisionSha256":HANDOFF.sha(decision)}
    return oci, live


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


class TargetSecurityTests(unittest.TestCase):
    def inspect(self, tweak=None, mode="external-realm", break_store=None, external_platform="linux/amd64"):
        config = {**copy.deepcopy(BASE_CONFIG), "identityMode":mode}
        oci, live, decision, blobs = security_fixture(config, tweak, external_platform)
        config["verification"] = {k: HANDOFF.sha(raw_bytes) for k,raw_bytes in (
            ("ociIntegritySha256",oci), ("liveAcceptanceSha256",live), ("securityDecisionSha256",decision))}
        roles, _, _, identity = HANDOFF.participants(config, oci, live)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for digest, content in blobs.items():
                (directory/digest).write_bytes(content)
            if break_store:
                break_store(directory, json.loads(decision))
            anchor,_=signing_authority()
            return HANDOFF.target_security(config, roles, identity, decision, directory, datetime.now(timezone.utc),anchor,HANDOFF.sha(anchor),directory)

    @staticmethod
    def finding(name, severity="High", guava=False):
        return {"artifact":{"id":name, "name":"guava" if guava else name, "version":"1",
                            "type":"java-archive" if guava else "apk"},
                "vulnerability":{"id":"GHSA-xxph-c9ww-hj94" if guava else "FIXTURE-001", "severity":severity},
                "relatedVulnerabilities":[{"id":"CVE-2026-102554"}] if guava else []}

    def test_exact_effective_image_and_reviewed_high_stay_visible_for_both_modes(self):
        def modify(tag, value):
            if tag=="identity-scan": value["matches"] = [self.finding("identity",guava=True)]
            if tag=="decision":
                value["guava"]["disposition"] = "scoped-reviewed"
                for review in value["images"]["identity"]["highDispositions"].values():
                    review["disposition"] = "scoped-reviewed"
        results = [self.inspect(modify, mode) for mode in ("external-realm","bundled-keycloak")]
        self.assertNotEqual(results[0]["images"]["identity"]["manifestDigest"], results[1]["images"]["identity"]["manifestDigest"])
        for result in results:
            self.assertEqual(set(result["images"]),set(HANDOFF.SECURITY_ROLES))
            self.assertEqual(result["images"]["identity"]["rawBySeverity"]["High"],1)
            self.assertEqual(result["guavaDisposition"],"scoped-reviewed")
            self.assertFalse(result["targetRealityVerifiedByThisTool"])
        self.assertEqual(self.inspect()["guavaDisposition"],"fixed-bytes")
        mixed = self.inspect(external_platform="linux/arm64")["images"]
        self.assertEqual((mixed["identity"]["platform"],mixed["api"]["platform"]),("linux/arm64","linux/amd64"))

    def test_unreported_syft_exclusion_cannot_replace_the_signed_full_catalog(self):
        # Real Syft 1.57.2 can report identical source AND descriptor with two vs one package.
        # No findings are required: the changed inventory must fail even after repinning the security decision.
        seen={}
        def swap(tag,v):
            if tag=="api-sbom":
                v["artifacts"].append({"id":"second","name":"other","version":"1","type":"npm","locations":[]})
            if tag=="submitted-blobs": seen["store"]=v
            if tag=="decision":
                role=v["images"]["api"];store=seen["store"];full=json.loads(store[role["sbomSha256"]])
                excluded=copy.deepcopy(full);excluded["artifacts"].pop()
                self.assertEqual((len(full["artifacts"]),len(excluded["artifacts"])),(2,1))
                for k in ("source","descriptor"):self.assertEqual(excluded[k],full[k])
                b=raw(excluded);role["sbomSha256"]=HANDOFF.sha(b);store[HANDOFF.sha(b)]=b
        with self.assertRaisesRegex(HANDOFF.Refused,"security-scanner-execution"):
            self.inspect(swap)

    def test_even_signed_exclusions_unauthorized_tools_database_or_miswired_inputs_are_refused(self):
        for tag, change in (
            ("api-execution",lambda r:r["syftArgv"].extend(["--exclude","fixture/path"])),
            ("renderer-execution",lambda r:r["syftArgv"].__setitem__(r["syftArgv"].index("squashed"),"all-layers")),
            ("web-execution",lambda r:r["grypeArgv"].__setitem__(1,"sbom:/different/catalog.json")),
            ("api-execution",lambda r:r.update(grypeStdout="/elsewhere/filtered.json")),
            ("identity-execution",lambda r:r.update(archiveSha256="7"*64)),
            ("web-execution",lambda r:r.update(indexSha256="7"*64)),
            ("web-execution",lambda r:r.update(rawScanSha256="7"*64)),
            ("web-execution",lambda r:r.update(sbomSha256="7"*64)),
            ("api-execution",lambda r:r.update(platform="linux/arm64")),
            ("execution",lambda a:a["database"].update(expandedSha256="7"*64)),
            ("execution",lambda a:a["database"].update(schemaVersion="v6.99.2")),
            ("execution",lambda a:a["database"].update(built="2000-01-01T00:00:00Z")),
            ("execution",lambda a:a["tools"]["syft"].update(configSha256="7"*64)),
            ("execution",lambda a:a["tools"]["grype"].update(binarySha256="7"*64)),
            ("execution",lambda a:a["environment"].update(SYFT_EXCLUDE="fixture/path")),
            ("execution",lambda a:a.update(networkDenied=False)),
            ("execution",lambda a:a.update(exitCodes=[True,False])),
            ("execution",lambda a:a["scope"].update(sourceSha="b"*40)),
            ("execution",lambda a:a["images"].pop("identity")),
            ("decision",lambda a:a["scanExecution"].pop("signatureSha256")),
        ):
            with self.subTest(tag=tag,change=change),self.assertRaisesRegex(HANDOFF.Refused,"security-scanner-execution"):
                self.inspect(lambda t,v:change(v) if t==tag else None)
        def bad_bytes(d,a):
            st=json.loads((d/a["scanExecution"]["statementSha256"]).read_bytes())
            (d/st["database"]["expandedSha256"]).write_bytes(b"SQLite format 3\0different bytes")
        with self.assertRaisesRegex(HANDOFF.Refused,"security-scanner-execution"):
            self.inspect(break_store=bad_bytes)

    def test_wrong_operator_signature_wrong_namespace_unsigned_claim_and_external_trust_pin(self):
        for mode in ("self-signed","namespace","tamper-statement","untrusted-authority"):
            altered={}
            def bad(tag,v):
                if tag=="submitted-blobs":altered["store"]=v
                if tag!="decision":return
                st=v["scanExecution"];d=altered["store"];msg=d[st["statementSha256"]]
                authority,key=signing_authority("unknown" if mode in ("self-signed","untrusted-authority") else "approved")
                if mode=="untrusted-authority":st["authoritySha256"]=HANDOFF.sha(authority)
                if mode=="tamper-statement":
                    x=msg+b"\n";st["statementSha256"]=HANDOFF.sha(x);d[HANDOFF.sha(x)]=x;return
                sig=sign(msg,key,"wrong-domain" if mode=="namespace" else HANDOFF.SCA_EXEC.NS)
                st["signatureSha256"]=HANDOFF.sha(sig);d[HANDOFF.sha(sig)]=sig
            with self.subTest(mode=mode),self.assertRaisesRegex(HANDOFF.Refused,"security-scanner-execution"):
                self.inspect(bad)

    def test_oci_entrypoint_user_baked_environment_and_volumes_are_part_of_effective_launch(self):
        for n in HANDOFF.LAUNCH.IMAGE:
            full=json.loads(base64.b64decode(image_metadata(n)["config"]))["config"]
            self.assertTrue(HANDOFF.LAUNCH.image_defaults(n,full))
            for k,v in (("Env",full["Env"]+["NODE_OPTIONS=--trace-warnings"]),("Env",full["Env"]+["HTTP_PROXY=http://fixture.local"]),
                        ("User","0"),("Entrypoint",["alternative"]),("Cmd",["different"]),("Volumes",{"/opt/keycloak/providers":{}})):
                self.assertFalse(HANDOFF.LAUNCH.image_defaults(n,{**full,k:v}))

    def test_constrained_execution_cannot_overlay_providers_or_redirect_api_by_pod_overrides(self):
        def rejected(which,change):
            cfg={**BASE_CONFIG,"identityMode":"bundled-keycloak"}
            b=fixture_bundle("bundled-keycloak");d=b["deployment-"+which+".json"]
            pod=d["spec"]["template"]["spec"]; c=pod["containers"][0]
            change(d,pod,c)
            with self.assertRaises(HANDOFF.Refused):
                HANDOFF.workload_inventory({k:raw(v) for k,v in b.items()},cfg,oci_manifest_receipt()["roles"],FINGERPRINT,ISSUER,SERVICE)
        for source in ({"configMap":{"name":"extra"}},{"secret":{"secretName":"extra"}},{"projected":{"sources":[]}},{"emptyDir":{}}):
            for dst in ("/opt/keycloak/providers/extra.jar","/opt/keycloak/providers","/opt/keycloak"):
                def mutate(d,p,c):
                    p["volumes"].append({"name":"overlay",**source})
                    c["volumeMounts"].append({"name":"overlay","mountPath":dst,"subPath":"extra.jar","readOnly":True})
                with self.subTest(source=next(iter(source)),dst=dst):rejected("imbc-keycloak",mutate)
        for workload in ("imbc-api","imbc-worker","imbc-str-api","imbc-keycloak","imbc-web"):
            for change in (
                lambda d,p,c:p.update(hostAliases=[{"ip":"192.0.2.1","hostnames":["identity.cluster-fixture.kz"]}]),
                lambda d,p,c:p.update(dnsPolicy="None",dnsConfig={"nameservers":["192.0.2.1"]}),
                lambda d,p,c:p.update(hostname="alternate"),lambda d,p,c:p.update(subdomain="alternate"),
                lambda d,p,c:p.update(enableServiceLinks=True),
                lambda d,p,c:p.update(initContainers=[{"name":"setup"}]),
                lambda d,p,c:p.update(ephemeralContainers=[{"name":"extra"}]),
                lambda d,p,c:c.update(command=["/bin/sh"]),lambda d,p,c:c.update(args=["different"]),
                lambda d,p,c:c.update(lifecycle={"postStart":{"exec":{"command":["different"]}}}),
                lambda d,p,c:c.update(livenessProbe={"exec":{"command":["different"]}}),
                lambda d,p,c:c.update(envFrom=[{"secretRef":{"name":"unbounded"}}]),
                lambda d,p,c:c.setdefault("env",[]).append({"name":"NODE_OPTIONS","value":"--trace-warnings"}),
                lambda d,p,c:c.update(volumeDevices=[{"name":"extra","devicePath":"/dev/extra"}]),
                lambda d,p,c:c.update(resources={"limits":{"fixture.vendor/device":"1"}}),
                lambda d,p,c:d["spec"]["template"]["metadata"].update(annotations={"sidecar.istio.io/inject":"true"}),
            ):
                with self.subTest(workload=workload,change=change):rejected(workload,change)
        for key in ("JAVA_OPTS_APPEND","KC_SPI_THEME_CACHE_THEMES","LD_PRELOAD","JAVA_TOOL_OPTIONS"):
            rejected("imbc-keycloak",lambda d,p,c:c["env"].append({"name":key,"value":"alternative"}))
        for change in (lambda d,p,c:c["volumeMounts"][1].update(readOnly=False),
                       lambda d,p,c:c["volumeMounts"][1].update(subPath="other")):
            rejected("imbc-str-api",change)

    def test_binding_expiry_publication_and_provider_scope_fail_closed(self):
        for tag, mutate, reason in (
            ("decision", lambda v:v.update(sourceSha="d"*40),"security-decision-target"),
            ("decision", lambda v:v["destination"].update(namespace="wrong"),"security-decision-target"),
            ("decision", lambda v:v.update(expiresAt=v["publishedAt"]),"security-decision-window"),
            ("decision", lambda v:v.update(publishedAt="2099-01-01T00:00:00Z"),"security-decision-window"),
            ("decision", lambda v:v.update(securityOwner=""),"security-responsible-owner"),
            ("decision", lambda v:v["effectiveIdentity"].update(manifestDigest="sha256:"+"a"*64),"security-effective-identity"),
            ("decision", lambda v:v["images"].pop("file-cutover"),"security-image-inventory"),
            ("decision", lambda v:v["images"]["identity"].update(manifestDigest=image_metadata("identity")["manifestDigest"]),"security-image-digest"),
            ("provider", lambda v:v.update(issuer="https://different.cluster-fixture.kz/realms/imbc"),"security-provider-inventory"),
            ("provider", lambda v:v.update(observedAt="1999-01-01T00:00:00Z"),"security-provider-inventory"),
            ("provider", lambda v:v.update(allServingReplicasMatch=False),"security-provider-inventory"),
            ("web-publication", lambda v:v.update(configDigest=image_metadata("api")["imageID"]),"security-publication"),
            ("api-scan", lambda v:v["source"]["target"].update(config=image_metadata("identity")["config"]),"security-scan-subject"),
            ("api-sbom", lambda v:v["source"]["metadata"].update(architecture="arm64"),"security-scan-subject"),
            ("api-scan", lambda v:v["descriptor"]["configuration"].update({"only-fixed":True}),"security-filtered-scan"),
            ("api-scan", lambda v:v.update(ignoredMatches=[{}]),"security-filtered-scan"),
            ("api-scan", lambda v:v["descriptor"]["db"]["status"].update(built="1999-01-01T00:00:00Z"),"security-scan-date"),
            ("api-scan", lambda v:v.update(matches=[self.finding("api","Critical")]),"security-critical"),
            ("api-scan", lambda v:v.update(matches=[{**self.finding("api","Low"),
                        "relatedVulnerabilities":[{"id":"FIXTURE-002","severity":"Critical"}]}]),"security-critical"),
            ("api-scan", lambda v:v.update(matches=[{**self.finding("api","Low"),
                        "relatedVulnerabilities":[{"id":"FIXTURE-003","severity":"High"}]}]),"security-unresolved-high"),
            ("web-scan", lambda v:v.update(matches=[self.finding("api")]),"security-scan-package"),
        ):
            with self.subTest(tag=tag,reason=reason), self.assertRaisesRegex(HANDOFF.Refused,"^"+reason+"$"):
                self.inspect(lambda k,v:mutate(v) if k==tag else None)

    def test_no_unreviewed_high_or_automatic_guava_waiver(self):
        for issue, reason in (("missing","security-unresolved-high"),("open","security-unresolved-high"),
                              ("invented","security-high-coverage"),("guava-open","security-guava"),
                              ("added-provider","security-provider-inventory"),("guava-other-digest","security-guava"),
                              ("different-review","security-guava-disposition"),("known-old-fixed","security-guava-known-bytes")):
            def modify(tag,v):
                if tag=="identity-scan": v["matches"]=[self.finding("identity",guava=True)]
                if issue=="added-provider" and tag=="provider": v["additionalProviderSha256"]=["1"*64]
                if issue=="known-old-fixed" and tag=="identity-sbom": v["files"][0]["digests"][0]["value"]=HANDOFF.E8_GUAVA_JAR
                if tag!="decision": return
                dispos=v["images"]["identity"]["highDispositions"];ref=next(iter(dispos))
                if issue=="missing": dispos.clear()
                if issue=="open": dispos[ref]["disposition"]="open"
                if issue=="invented": dispos["a"*64]=dispos[ref]
                if issue=="guava-open": v["guava"]["disposition"]="open"
                if issue=="added-provider": v["guava"]["disposition"]="scoped-reviewed"
                if issue=="guava-other-digest": v["guava"]["identityManifestDigest"]=image_metadata("api")["manifestDigest"]
                if issue=="different-review":v["guava"]["disposition"]="scoped-reviewed"
                if issue=="known-old-fixed":v["guava"]["jarSha256"]=[HANDOFF.E8_GUAVA_JAR]
            with self.subTest(issue=issue), self.assertRaisesRegex(HANDOFF.Refused,"^"+reason+"$"):
                self.inspect(modify)

    def test_evidence_is_required_even_for_finding_free_scan(self):
        def change(folder,v):
            (folder/v["images"]["web"]["rawScanSha256"]).write_bytes(b"changed")
        with self.assertRaisesRegex(HANDOFF.Refused,"security-evidence-bytes"):
            self.inspect(break_store=change)
        def remove_fixed(folder,v):
            (folder/v["guava"]["jarSha256"][0]).unlink()
        with self.assertRaises(FileNotFoundError):
            self.inspect(break_store=remove_fixed)
        def unpin(tag,v):
            if tag=="decision": v["guava"]["disposition"]="open"
        with self.assertRaisesRegex(HANDOFF.Refused,"security-guava"):
            self.inspect(unpin)

    def test_explicit_backchannel_and_admin_realm_override_inherited_env(self):
        def verify(bundle):
            return HANDOFF.workload_inventory({k:raw(v) for k,v in bundle.items()},BASE_CONFIG,
                                              oci_manifest_receipt()["roles"],FINGERPRINT,ISSUER,None)
        for service in ("imbc-api","imbc-worker","imbc-str-api"):
            for key in ("OIDC_INTERNAL_URL","KEYCLOAK_REALM"):
                for kind in ("missing","wrong","empty","duplicate","secret-ref","wrong-map","optional"):
                    data=fixture_bundle();c=data["deployment-"+service+".json"]["spec"]["template"]["spec"]["containers"][0]
                    c["envFrom"]=[{"secretRef":{"name":"imbc-runtime"}}]
                    val=next(e for e in c["env"] if e["name"]==key)
                    if kind=="missing":c["env"].remove(val)
                    elif kind=="wrong":val["value"]="https://different.cluster-fixture.kz" if key=="OIDC_INTERNAL_URL" else "other"
                    elif kind=="empty":val["value"]=""
                    elif kind=="duplicate":c["env"].append(copy.deepcopy(val))
                    else:
                        val.pop("value")
                        if kind=="secret-ref":val["valueFrom"]={"secretKeyRef":{"name":"imbc-runtime","key":key}}
                        else:val["valueFrom"]={"configMapKeyRef":{"name":"wrong" if kind=="wrong-map" else "imbc-config","key":key}}
                        if kind=="optional":val["valueFrom"]["configMapKeyRef"]["optional"]=True
                    with self.subTest(service=service,key=key,case=kind), self.assertRaisesRegex(HANDOFF.Refused,"security-manifest-issuer"):
                        verify(data)
        data=fixture_bundle()
        for name in ("imbc-api","imbc-worker","imbc-str-api"):
            c=data["deployment-"+name+".json"]["spec"]["template"]["spec"]["containers"][0]
            c["env"]=[e for e in c["env"] if e["name"] not in ROUTE]+[
                {"name":k,"valueFrom":{"configMapKeyRef":{"name":"imbc-config","key":k}}} for k in ROUTE]
        self.assertTrue(verify(data))
        self.assertEqual(HANDOFF.identity_route("https://sso.cluster-fixture.kz:8443/realms/another"),
                         {"OIDC_ISSUER":"https://sso.cluster-fixture.kz:8443/realms/another",
                          "OIDC_INTERNAL_URL":"https://sso.cluster-fixture.kz:8443","KEYCLOAK_REALM":"another"})

    def test_effective_discovery_backend_set_and_per_instance_evidence(self):
        for tag,change,why in (
            ("target",lambda v:v.update(internalOrigin="https://other.cluster-fixture.kz"),"effective-identity"),
            ("target",lambda v:v.update(internalOrigin=""),"effective-identity"),
            ("target",lambda v:v.update(adminRealm="other"),"effective-identity"),
            ("route",lambda v:v["servingInstanceBindings"].pop(),"identity-route"),
            ("route",lambda v:v.update(providerInventorySha256="1"*64),"identity-route"),
            ("route",lambda v:v.update(internalOrigin="https://other.cluster-fixture.kz"),"identity-route"),
            ("route",lambda v:v.update(adminRealm="other"),"identity-route"),
            ("discovery",lambda v:v.update(issuer=ISSUER+"/other"),"discovery-route"),
            ("discovery",lambda v:v.update(jwks_uri="https://different.cluster-fixture.kz/certs"),"discovery-route"),
            ("discovery",lambda v:v.update(token_endpoint=ISSUER+"/wrong-token"),"discovery-route"),
            ("discovery",lambda v:v.pop("end_session_endpoint"),"discovery-route"),
            ("provider",lambda v:v.update(servingReplicas=1),"provider-inventory"),
            ("provider",lambda v:v.update(instanceReceipts=[v["instanceReceipts"][0]]*2),"provider-inventory"),
            ("provider",lambda v:v.update(additionalProviderSha256=["1"*64]),"provider-inventory"),
            ("instance-0",lambda v:v.update(manifestDigest="sha256:"+"1"*64),"identity-instance"),
            ("instance-0",lambda v:v.update(additionalProviderSha256=["1"*64]),"identity-instance"),
            ("instance-0",lambda v:v.update(observedAt="1999-01-01T00:00:00Z"),"identity-instance"),
            ("instance-1",lambda v:v.update(instanceBindingSha256=HANDOFF.sha(b"invented serving replica 0")),"identity-instance"),
            ("decision",lambda v:v["guava"].update(routeEvidenceSha256="1"*64),"guava"),
        ):
            with self.subTest(tag=tag,why=why),self.assertRaisesRegex(HANDOFF.Refused,"^security-"+why+"$"):
                self.inspect(lambda k,v:change(v) if k==tag else None)

    def test_bundled_service_selects_only_pinned_keycloak_and_qualified_port(self):
        config={**BASE_CONFIG,"identityMode":"bundled-keycloak"}
        for case in ("service-selector","template","deployment-selector","ambiguous-peer","service-port","target-port","protocol","container-port"):
            d=fixture_bundle("bundled-keycloak");svc=d["service-keycloak.json"]["spec"]
            deploy=d["deployment-imbc-keycloak.json"]["spec"];tpl=deploy["template"]
            if case=="service-selector":svc["selector"]["extra"]="absent"
            if case=="template":tpl["metadata"]["labels"]["app.kubernetes.io/name"]="other"
            if case=="deployment-selector":deploy["selector"]["matchLabels"]["env"]="absent"
            if case=="ambiguous-peer":d["deployment-imbc-web.json"]["spec"]["template"]["metadata"]["labels"]=dict(tpl["metadata"]["labels"])
            if case=="service-port":svc["ports"][0]["port"]=9999
            if case=="target-port":svc["ports"][0]["targetPort"]="other"
            if case=="protocol":svc["ports"][0]["protocol"]="UDP"
            if case=="container-port":tpl["spec"]["containers"][0]["ports"][0]["containerPort"]=9000
            with self.subTest(case=case),self.assertRaisesRegex(HANDOFF.Refused,"security-keycloak-service-"):
                HANDOFF.workload_inventory({k:raw(v) for k,v in d.items()},config,oci_manifest_receipt()["roles"],FINGERPRINT,ISSUER,SERVICE)

    def test_narrowed_or_unknown_scanner_profiles_cannot_report_no_findings(self):
        for tag,change in (
            ("api-sbom",lambda d:d.update(version="0.0.0")),
            ("api-sbom",lambda d:d["configuration"]["catalogers"]["used"].remove("java-archive-cataloger")),
            ("api-sbom",lambda d:d["configuration"]["archive"].update({"include-indexed-archives":False})),
            ("api-scan",lambda d:d.update(version="0.0.0")),
            ("api-scan",lambda d:d["configuration"].update(distro="another-os")),
            ("api-scan",lambda d:d["configuration"]["search"].update({"indexed-archives":False})),
            ("api-scan",lambda d:d["configuration"]["match"]["stock"].update({"using-cpes":False})),
        ):
            with self.subTest(tag=tag),self.assertRaisesRegex(HANDOFF.Refused,"security-sca-profile"):
                self.inspect(lambda k,v:change(v["descriptor"]) if k==tag else None)


    def test_issuer_cannot_be_switched_in_the_rendered_bundle(self):
        for name in ("config.json","deployment-imbc-worker.json","deployment-imbc-str-api.json"):
            manifests=fixture_bundle()
            if name=="config.json": manifests[name]["data"]["OIDC_ISSUER"]="https://other.cluster-fixture.kz/realms/imbc"
            else: manifests[name]["spec"]["template"]["spec"]["containers"][0]["env"]=[]
            with self.subTest(name=name), self.assertRaisesRegex(HANDOFF.Refused,"security-manifest-issuer"):
                HANDOFF.workload_inventory({k:raw(v) for k,v in manifests.items()},BASE_CONFIG,oci_manifest_receipt()["roles"],FINGERPRINT,ISSUER,None)


class ManifestTests(unittest.TestCase):
    def verify(self, resources, identity="external-realm"):
        return HANDOFF.workload_inventory({name: raw(item) for name, item in resources.items()},
                                          {**BASE_CONFIG, "identityMode": identity},
                                          oci_manifest_receipt()["roles"], FINGERPRINT, ISSUER, SERVICE if identity=="bundled-keycloak" else None)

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
        _, _, security, blobs = security_fixture(config or self.config)
        evidence = self.root / "evidence"; evidence.mkdir(exist_ok=True)
        for digest, data in blobs.items(): (evidence / digest).write_bytes(data)
        (self.root / "security.json").write_bytes(security)
        authority,_=signing_authority(); (self.root/"scanner-authority.json").write_bytes(authority)
        for name, content in (("approval.json", config_raw), ("oci.json", oci or self.oci),
                              ("acceptance.json", live or self.live)):
            (self.root / name).write_bytes(content)
        out = self.root / "result"
        result = subprocess.run([sys.executable, "-I", str(SCRIPT), "prepare", "--repo", str(repo or self.repo), "--approval",
                                 str(self.root / "approval.json"), "--approval-sha256", expected_sha or HANDOFF.sha(config_raw),
                                 "--oci-receipt", str(self.root / "oci.json"), "--live-receipt",
                                 str(self.root / "acceptance.json"), "--security-decision", str(self.root/"security.json"),
                                 "--security-evidence", str(evidence),"--scanner-authority",str(self.root/"scanner-authority.json"),
                                 "--scanner-authority-sha256",HANDOFF.sha(authority),"--scanner-materials",str(evidence),"--output", str(out)],
                                capture_output=True, timeout=20)
        return result, out

    def test_package_binds_exact_repo_commit_path_namespace_and_manual_operation(self):
        (self.directory / "deployment-imbc-api.json").write_text(SECRET_MARKER)
        result, out = self.run_prepare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(SECRET_MARKER.encode(), result.stdout + result.stderr)
        receipt = json.loads((out / "handoff-receipt.json").read_bytes())
        self.assertEqual(set(receipt["security"]["images"]),set(HANDOFF.SECURITY_ROLES))
        self.assertFalse(receipt["security"]["targetRealityVerifiedByThisTool"])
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

    def test_missing_or_unpinned_security_inputs_never_create_output(self):
        path = self.root/"never-created"
        args = [sys.executable,"-I",str(SCRIPT),"prepare","--repo",str(self.repo),"--approval",str(self.root/"a"),
                "--approval-sha256","0"*64,"--oci-receipt",str(self.root/"o"),"--live-receipt",str(self.root/"l"),"--output",str(path)]
        absent = subprocess.run(args,capture_output=True,timeout=10)
        self.assertEqual(absent.returncode,2)
        self.assertFalse(path.exists())
        bad = copy.deepcopy(self.config);bad["verification"]["securityDecisionSha256"]="f"*64
        failed,out=self.run_prepare(bad)
        self.assertEqual(failed.returncode,1)
        self.assertIn(b"security-decision-pin",failed.stderr)
        self.assertFalse(out.exists())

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
