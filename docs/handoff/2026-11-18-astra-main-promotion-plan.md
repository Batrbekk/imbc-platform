# Main promotion preparation — v12, read-only

**Recommendation: prepare a separate managed worktree from exact Main HEAD `41aed5176a997d2a9c017ff1f4d29eb52f10ce30`, then apply an explicit allowlist. Do not mirror the1325-file snapshot over Main.** Main contains preserved user changes, current18November documentation, raw workbooks and separate untracked GitLab/K3s work. No worktree, branch, commit, staging, source edit or deployment was performed by this review.

Candidate: `/tmp/imbc-stage6-root-composition-v12-snapshot-20261118-01`, SOURCE1325 `e9fdab48e0dbeed4f5c73375e7d63fbc4cdf7086b1f29602fb5fc40538717d2b`. Root's593-path preflight still matches the observed Main file hashes. `PROVISIONAL-ACTIONS.json` gives every path, source hash and proposed action; it is a plan, not execution authorization or a final accepted delivery manifest.

## Concrete omission requiring correction before promotion

Main's tracked `Makefile:4` still contains `INFRA := postgres valkey rustfs buckets keycloak clamav mailpit migrate`. Makefile is absent from the v12 source manifest. Preserving it unchanged while adopting the new Compose leaves `make infra` targeting a retired service; deleting it because it is absent from the snapshot would also be incorrect.

Prepare a narrow additional Makefile delta removing only the retired `clamav` service from that target and verify the resulting Compose service list. Preserve existing commands and do not silently change destructive `reset`, startup or migration semantics. This extra path is not covered by the immutable v12 proofs and requires its own review/check. It must appear explicitly in the final promotion manifest.

Main's untracked `infrastructure/kubernetes/` still defines ClamAV, quarantine, and references the two retired config files. Do not add this directory, `.gitlab-ci.yml`, `infrastructure/gitlab/` or related unreviewed deployment docs to a blanket commit. They are separate user work and an unaccepted K3s cutover. A separate worktree preserves them and their old dependencies intact in Main. Publishing the approved Compose source does not validate or update those K3s manifests or any Azure cohort.

## Minimal proposed file treatment

The preflight contains593 changes:382 files absent in Main,202 different older/user files, and9 matching the older v8 version but changed later. It is not a ready copy list.

| Proposed handling | Count | Details |
|---|---:|---|
| Copy exact candidate paths | 577 | Application/schema/contracts/web/tests, portable CI/deployment files and necessary new documents; all explicit paths/hashes in JSON |
| Apply only historical citation hunks | 7 | Existing historical docs gain links to the old source; preserve their remaining wording and any newer Main edits |
| Preserve current overall plan | 1 | Main's18November plan must not be replaced by the candidate's16November snapshot; rebase only any needed citation hunk |
| Exclude unneeded temporary material | 8 | Listed below; leave its original reviewed source/proof intact outside the delivery |

Exclude these eight from the minimal publication:

- `run-root-v5-native.py` and `verify-root-v5-release.py`: old hardcoded local container/port/toolchain harnesses; portable `scripts/run-api-native.mjs` is the actual CI entry.
- `FILE-SCAN-DEPENDENCY-INVENTORY.json`, `IMPLEMENTATION-PLAN.md`, `IMPLEMENTATION-PROVENANCE.json`, `LEGACY-SURVEY-WRITER-PIN.json`, `SQL-BOUNDED-PIN.json`: stand metadata, not active module/CI dependencies.
- `apps/api/drizzle.agar.config.ts`: unused draft generator configuration; normal generator configuration remains.

Do **not** discard necessary tests or provenance solely because their filename contains `root`, `astra`, `legacy`, `original`, `proof` or `dump`. In particular retain:

- Every current139-file suite member and portable helpers, including `root-v5-mounted-full.integration.test.ts` and unchanged original Worker controls.
- The synthetic-only fixture bundle under `apps/api/test/fixtures/file-cutover-2026-11-16/`, its exact approved manifests/proofs, and the175-member old31 source tar/manifest. They are executable CI inputs, not ephemeral output. Preserve synthetic beabaa/7c85/b5b47 lineage; never substitute user workbooks or another cohort.
- Historical notice/scanner runtime and original-test archives, `legacy-source-before-cutover/`, `LEGACY-SCANNER-SOURCE-MANIFEST.json`, and all four `scripts/requirements-history-evidence/` files. The strict history registry references them.
- `operator-notes.org-history-fk.delta.sql`: the actual native history test reads it; it is not a numbered production migration.
- Scripts/CI with full Git checkout (`fetch-depth:0`), native reporter/runner and history checker. Both required Git commits730e228… and41aed517… are present as real commit objects in Main's shared Git object database; a proper worktree preserves that provenance.

The absence list also needs explicit handling. Eleven tracked retired files are intentionally removed from the new application tree: six old active scanner/parser modules, three obsolete active scanner test entrypoints, and `infrastructure/clamav/{clamd.conf,imbc.ndb}`. Verify their accepted archive/Git provenance before removal; do not remove their required archived versions. The full eleven paths are in the JSON.

Six other tracked files are absent from the snapshot but must be retained: `.cursor/mcp.json`, `.editorconfig`, `.gitignore`, `.prettierignore`, `.vscode/mcp.json`, and Makefile (with the separately reviewed delta above). Candidate absence is not permission to delete repository tooling.

## Protected Main state

`infrastructure/docker/web.Dockerfile` is a deliberate user modification and must be retained exactly as SHA `e13414f3cec29a6fcd9acd30cff7a79be289e1e18947a31a0d1d8776400db8f0`. Its chmod/chown changes already match v12. A worktree from HEAD would initially contain the older Dockerfile, so apply this exact approved/user file deliberately and include it in the staged allowlist.

Preserve the current overall plan and all18November handoffs. `PROTECTED-INPUTS.json` pins the inspected text files. Raw XLSX files were neither opened nor copied: `WORKBOOK-METADATA-ONLY.json` records path/size/mtime only. Do not copy `initial-data`, additional source-document collections, local env files, private native contexts, credentials, node_modules/dist, `/tmp` results/screenshots or owner run directories. Main remains untouched, including its untracked user work.

## Safe implementation sequence after the pending runtime gate

1. Retain the existing v12 source/failure/focus proofs. The first selector mistake is79 valid current-native passes followed by an invalid extra phase and outer failure, not a successful whole invocation. Use the separately completed corrected focus and subsequent broad139 terminal results when available; this plan supplies no new native pass.
2. Prepare the separate worktree at41aed517, or use an equally isolated explicitly owned checkout. Copy only the577 listed candidate paths, necessary historical citation hunks, exact user Dockerfile, current plan/document content chosen by Root, and the separately accepted Makefile delta. Apply the eleven explicit retirements. Do not use directory mirroring or `git add .`.
3. Build a fresh delivery manifest over the **actual proposed Git tree**, including preserved repository files and current docs. Verify existing SQL0000–0031 bytes and journal prefix unchanged; append only approved0032–0037 with their snapshots. Schema, grants, runtime gate and app/worker registration must travel together.
4. Validate exact native139 union, portable fixture/history closure, requirement map/current references, formatting/types/build and Compose service consistency on the proposed tree. Existing broad proofs can support unchanged runtime, but exclusions/new Makefile/preserved-file integration must be explicit rather than calling the old1325 hash the final tree. Check removed active files are absent and required historical files still resolve.
5. Review the final staged path/hash list and source delta before commit/push. Hosted CI is a later observed result. A commit/push is not migration execution or deployment authorization, and changes to0032/33 delivery need the controlled cutover workflow; do not run ordinary migration blindly against an existing cohort.

No operation in this preparation changed Main, SQL, Git, Docker or Azure. The safe-publication recommendation is conditional on the pending runtime gate and the explicit extra Makefile correction, and makes no production claim.
