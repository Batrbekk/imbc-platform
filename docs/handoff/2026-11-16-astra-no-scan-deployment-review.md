# Astra review — prepared no-scan deployment and admin image

16 November 2026. **Approved within this local boundary:** prepared Compose configuration, exact API/admin builds and actual Docker drain usability on a dedicated synthetic process. No actionable implementation defect was found in this scope. This does not approve deployment, a complete database/storage CLI migration, K3s drain or production operation.

## Exact inputs and builds

Deployment source `/tmp/imbc-no-scan-deployment-draft-20261116-01`: owned5 manifest SHA-256 `a336abd446040b8640cf1a2beebad4984f248a06463ef69a7cb08d1039241362`. Its five paths are `compose.yaml`, root/API `.env.example`, `infrastructure/docker/file-cutover.Dockerfile` and the no-scan runbook.

API runtime source `/tmp/imbc-file-cutover-root-composition-v3-draft-20261116-01`: frozen1123 manifest `4fc1a98466a5dd35864b5351eaa56ba8fe83d10dfb75dd8b644fcd29e1b8af65`. I copied every pinned file into a new independent build context, applied only deployment5 and explicitly added `.dockerignore` from Git `41aed5176a997d2a9c017ff1f4d29eb52f10ce30`, SHA-256 `c7d2ca072c203174d64cd1ba80ffda9e4693f63f8b05673ba6348d04cfe78bc8`. No unknown Main environment or pre-existing web Dockerfile edit was copied.

Actual builds completed with exit0:

| Image | Exact image ID |
| --- | --- |
| API, `imbc/astra-api:noscan-review-20261116` | `sha256:f7b0239bfb2ae7686c8e3b32951f1797d30eae4fbcac3118f65b2141f1b0f69b` |
| Admin, `imbc/astra-file-cutover:review-20261116` | `sha256:eceae034dd20abd8b44187afc3d441dfdb43bfb5036ab4a6d62802cdd95f4953` |

The unchanged API Dockerfile builds contracts/API, then deploys production dependencies. The admin Dockerfile uses that exact reviewed API image and adds docker-cli. Actual runtime: Node **26.13.1**; admin docker-cli **29.9.3**, successfully negotiated with Docker Engine **28.3.2**. API runs as UID1000; admin uses root for the explicitly administrative socket operation. Its default entrypoint correctly rejects missing arguments with a sanitized usage error before any DB access.

All **67 packaged migration files** match the source bytes. The cutover CLI, publication-reconciliation CLI and drain implementation are present. Raw source, runtime `.env`, `.env.example` and the retired scan-job module are absent from the production API payload.

## Compose and process proof

Four actual Compose models passed: default and all profiles, each with and without the Azure overlay. Only public example values were used, with a synthetic `.local` hostname. No Compose service was started.

The ordinary API/worker receive app-role database access and no Docker socket. The new `file-cutover` owner tool is absent by default and requires its explicit profile; its model has a read-only root filesystem, tmpfs `/tmp`, all capabilities dropped, no-new-privileges and the socket bind. `file-publication-reconcile` receives only app-role access and no socket. The existing ordinary `migrate` task remains an owner-role job; the claim is not that owner credentials disappeared from that pre-existing migration task. Worker health targets `/health/ready`. ClamAV/active scan dependencies and new quarantine bucket bootstrap are removed; only private files/exports buckets are created.

The actual admin image imported its packaged, unmodified `DockerLegacyFileDrain`. It operated solely on the full captured ID of a newly created labelled synthetic container, under the same read-only/capability/socket controls. The synthetic process had no network and wrote a heartbeat only into a dedicated reviewer directory.

Nine grouped checks passed: default CLI argument refusal; running-process refusal; restart-policy disable plus exact-ID stop; repeated drain/assertion; acknowledged SIGTERM with no later heartbeat; refusal of an exited container with restart enabled; refusal of a restarted captured process; empty/short/duplicate identity refusal; and missing-ID refusal. Final state was exited, not running/restarting, exit0, restart policy `no`. The synthetic container was removed. No other container, DB, provider, SMTP destination or paid resource was changed.

This proves Docker process usability, not `prepare/reconcile/final` against a database or storage cohort. Prior bounded migration/reconciliation evidence is separate. A Docker socket grants daemon control; read-only rootfs and dropped capabilities do not narrow the socket's authority. Keeping this tool inactive except for the captured administrative operation is therefore part of the reviewed configuration.

## Rollout boundaries

The runbook correctly separates image building, captured process identities, restart prevention, backups, prepare32, exact-object reconciliation, final33, app-role publication reconciliation and readiness. It preserves old objects/volumes and states that scan-runtime code rollback after0033 is not a safe code-only rollback. K3s/containerd belongs to a separate cohort and lacks a proven adapter here.

`vm-deploy.sh` is unchanged and still invokes ordinary Compose build/up without an automatic cutover transition guard. Its current regular redeploy must not be treated as this controlled transition. Full cohort inventory, accepted backup/restore, database/storage observations, CLI migration execution and deployment checks remain required. These are explicit pending boundaries, not successes inferred from the synthetic process.

## Evidence and provenance

Own artifact directory: `/tmp/imbc-astra-no-scan-deployment-review-20261116`.

- `BUILD-INPUTS.json`: 1127 exact context files, SHA-256 `6694fd3411efd89c646b3bb99099e938fa6ff380e36dc40216780f86cc81f52b`.
- `ADMIN-RUNTIME-RESULT.json`: SHA-256 `749fd932af8322fd520cd19b8edc54bfe6ecb84e3c32dbb298d833f2c48ed764`.
- `REVIEW-RESULT.json`: exact build/model/payload/script/log hashes and limits, SHA-256 `413bf59e714cf9ceebd7b3b18043a792429a8e3f1d55efcada0f6e8a74568eda`.

Runtime1123, deployment5 and build1127 were rechecked with zero drift. An initial reviewer invocation used `/tmp` instead of the new working directory and failed before building because `context` was absent. Its short `/tmp/api-build.log` was copied into `api-build-initial-cwd-failure.log`; the corrected actual build logs remain separate. Known owner frozen inputs/proofs were unchanged. No Main source, Git, SQL, Azure or provider configuration was changed. Built local images are retained as evidence; test containers are removed.
