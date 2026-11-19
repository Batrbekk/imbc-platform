#!/usr/bin/env bash
# Local prototype only: one renderer OCI export, no push, deployment or daemon cleanup.
set -euo pipefail
umask 077
: "${IMBC_RENDERER_BUILDER:?set to the already qualified local Buildx builder}"
: "${DOCKER_CONTEXT:?set to an isolated local Docker context with the containerd image store}"
docker_cmd=(docker --context "$DOCKER_CONTEXT")
endpoint=$("${docker_cmd[@]}" context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
[[ $endpoint == unix:///* ]] || { echo 'This probe requires a local Unix Docker endpoint.' >&2; exit 1; }
"${docker_cmd[@]}" buildx inspect --format '{{json .}}' "$IMBC_RENDERER_BUILDER" |
  jq -e --arg context "$DOCKER_CONTEXT" --arg endpoint "$endpoint" '
    (.Driver == "docker" or .Driver == "docker-container") and (.Nodes | length == 1) and
    (.Nodes[0].Endpoint == $context or .Nodes[0].Endpoint == $endpoint)' >/dev/null
source_root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
source_sha=$(git -C "$source_root" rev-parse --verify 'HEAD^{commit}')
probe=scripts/probe-wolfi-renderer.sh
cmp -s "$source_root/$probe" <(git -C "$source_root" show "$source_sha:$probe") || {
  echo 'The probe must match its committed source.' >&2; exit 1; }
out=$(mktemp -d "${TMPDIR:-/tmp}/imbc-wolfi-renderer.XXXXXXXX")
printf 'Private probe artifacts: %s\n' "$out"
mkdir "$out/context"
dockerfile=infrastructure/docker/technical-requirements-renderer.Dockerfile
git -C "$source_root" archive "$source_sha" "$dockerfile" infrastructure/technical-requirements/renderer.mjs \
  infrastructure/technical-requirements/renderer-with-lock.sh | tar -x -C "$out/context"
git -C "$source_root" show "$source_sha:scripts/qualify-wolfi-renderer.mjs" > "$out/qualify.mjs"
printf '%s\n' "$source_sha" > "$out/source.sha"
frontend=docker.io/docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
base=cgr.dev/chainguard/wolfi-base:latest@sha256:7135c6a5e9f29b2542aaefee63d474973312bfdea95555963aef0e648210e4d2
"${docker_cmd[@]}" buildx build --builder "$IMBC_RENDERER_BUILDER" --platform linux/amd64 \
  --provenance=false --sbom=false --build-arg "BUILDKIT_SYNTAX=$frontend" --build-arg "RENDERER_BASE_IMAGE=$base" \
  --label "org.opencontainers.image.revision=$source_sha" --metadata-file "$out/build.json" \
  -f "$out/context/$dockerfile" --output "type=oci,dest=$out/renderer.oci.tar,oci-mediatypes=true,compression=gzip,force-compression=true" \
  "$out/context"

cd "$out"
digest=$(jq -er '.["containerimage.digest"] | select(test("^sha256:[0-9a-f]{64}$"))' build.json)
tar -xOf renderer.oci.tar index.json | jq -e --arg d "$digest" '
  (.manifests | length == 1) and .manifests[0].digest == $d and
  .manifests[0].platform == {"architecture":"amd64","os":"linux"}' >/dev/null
blob() { tar -xOf renderer.oci.tar "blobs/sha256/${1#sha256:}"; }
hash_file() { shasum -a 256 "$1" | awk '{print $1}'; }
blob "$digest" > manifest.json
[[ "sha256:$(hash_file manifest.json)" == "$digest" ]]
config=$(jq -er '.config.digest | select(test("^sha256:[0-9a-f]{64}$"))' manifest.json)
blob "$config" > config.json
[[ "sha256:$(hash_file config.json)" == "$config" ]]
jq -e --arg s "$source_sha" '.os == "linux" and .architecture == "amd64" and
  .config.Labels["org.opencontainers.image.revision"] == $s and .config.User == "1000:1000" and
  .config.Entrypoint == ["node","/app/renderer.mjs"] and (.rootfs.diff_ids | length > 11)' config.json >/dev/null
# Official amd64 base config: hash its eleven uncompressed layer digests, each followed by LF.
[[ $(jq -r '.rootfs.diff_ids[:11][]' config.json | shasum -a 256 | awk '{print $1}') == \
  f4458513c863c405cfefb16f33e58f68518a3e5db555485b53c3463a78e24249 ]]
shasum -a 256 renderer.oci.tar qualify.mjs > SHA256SUMS
"${docker_cmd[@]}" load --platform linux/amd64 --quiet < renderer.oci.tar
"${docker_cmd[@]}" image inspect --platform linux/amd64 --format '{{json .}}' "$digest" |
  jq -e --arg d "$digest" --arg s "$source_sha" '
    .Descriptor.digest == $d and .Descriptor.mediaType == "application/vnd.oci.image.manifest.v1+json" and
    .Architecture == "amd64" and .Os == "linux" and .Config.Labels["org.opencontainers.image.revision"] == $s' >/dev/null
"${docker_cmd[@]}" run --rm -i --pull never --platform linux/amd64 --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges --memory 256m --cpus 0.75 --pids-limit 32 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777,size=64m \
  --tmpfs /run/imbc-renderer:rw,nosuid,nodev,noexec,mode=0700,uid=1000,gid=1000,size=1m \
  --entrypoint /usr/bin/node "$digest" --input-type=module - < qualify.mjs > runtime.pending
jq -se --arg source "$source_sha" --arg manifest "$digest" --arg config "$config" \
  --arg archive "$(hash_file renderer.oci.tar)" --arg fixture "$(hash_file qualify.mjs)" \
  'if length != 1 then error("expected exactly one runtime result") else .[0] end
  | select(.writerContenderRefused and .abortedUploadReleasedSlot and .noTemporaryFilesAfterRequests)
  | {source:$source, manifest:$manifest, config:$config, archiveSha256:$archive, fixtureSha256:$fixture,
     execution:"local-docker", targetCriQualified:false, runtime:.}' runtime.pending > qualification.pending
mv qualification.pending qualification.json
rm runtime.pending
printf 'Standalone renderer passed: %s\nReceipt: %s/qualification.json\n' "$digest" "$out"
