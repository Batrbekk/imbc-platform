# Guard-v3 independent local recheck

Decision: **APPROVED within the prepared local deployment-guard scope**. The three previously demonstrated guard-v2 defects are closed by the frozen v3 source and the completed independent controls. This does not authorize a VM deployment or establish production readiness.

The reviewed helper now explicitly selects the inspected PostgreSQL container's local Unix socket and port5432, clears redirecting libpq variables, and checks the SQL system identifier against `pg_controldata` in the verified physical data directory. The reserved-schema prefix is literal, so default `pgboss` is included. Queue inheritance descendants are checked before their data is read. Original migration-prefix, physical mount, candidate-image, runtime/cohort and readonly-transaction checks remain present.

## Exact source and preservation

Owner: `/tmp/imbc-vm-deploy-cutover-guard-corrected-v3-draft-20261117-01`.

- Owned12 manifest: `350e4b241f4c3eb9b7a8d0155b3eaa051e52d97f5616ad2d88a5089a3899ab08`.
- Source149 manifest: `169fce8962c1913c6f5a6c4de018181a61fbf1903d16cfcea2c9b27044616597`.
- Owner acceptance: `e6a183c8e83c9810520859e190ccfa816a87a58c0def474b79a1b030ccd0d0cb`.
- Runtime helper: `159ffc027073778c3e4b94917cd6d9e690fe665a113d1f99800701e855be7d42`.

Independent copy: `/tmp/imbc-astra-vm-cutover-guard-v3-recheck-20261117`. Its `REVIEW-INPUTS.json` is `0d1274011641c351e1e197f28415afcdf7f39bde7d9a7002cf7805eb06eb2eaf`. Four copied harness files have explicit resource-name or copied-baseline-path adapters in `REVIEW-ADAPTERS.json`; runtime, SQL and assertions were not edited. The original reviewer collector remains a pinned dependency.

Final audit: zero unexpected drift in owner149, the adapted independent copy,130 copied contract dependency files,33 pinned owner artifacts and original guard-v2's144 inputs. The existing v1/v2 reports and evidence remain unchanged. No Main runtime, SQL, deployment configuration or Git state was modified; this report is the sole Main addition.

## Completed independent checks

Node26.13.1 independently completed **60 checks**:18 synthetic data-store controls,10 synthetic connection/cluster-binding controls,4 actual packaged-Node/filesystem checks,23 actual isolated PostgreSQL checks and the original5 causal cases. Syntax checks also passed. The owner's186 checks were reviewed through their pinned evidence; the126 shell checks were not rerun or added to the independent60.

The five recorded causal outcomes are:

| Case | Observed result |
| --- | --- |
| Local canonical schema31 | Refused: controlled cutover required |
| Local canonical schema35 | Allowed: finalized |
| Default `pgboss` retains the retired queue, job and schedule | All3 rows counted; deployment refused |
| Container A31 has redirecting environment for B35 | A31 still refused; A has32 journal entries, B36; A data hash unchanged |
| Queue has an unsupported descendant relation | Statement refused before any connection attempt |

The actual23 also preserve the empty-install positive case, prepared32 refusal, final33/35 compatibility, nondefault pg-boss queues, unrelated active connections, extra persisted relations, physical A/B store mismatch and readonly data hashes. These used synthetic local PostgreSQL fixtures and the exact copied shared migrator through35. They do not prove a production data transfer or K3s drain.

The first native attempt completed its10-case group. Its subsequent13-case group stopped when the unchanged **old v1** positive-control helper observed `runtime_inventory_changed` during its whole-Docker inventory comparison. This is retained in `artifacts/native-first-attempt/`; it is not recorded as a v3 product defect or as13 completed tests. A fresh run with unchanged assertions completed all23 after a stable inventory window was coordinated. First-attempt passes are not added to the final count.

The existing causal5 command was resumed using handle97154 and returned terminal exit0. The wrapper checked the actual JSON counts5/0 and captured cleanup, rather than trusting the collector's exit alone. It was not restarted. After the read-only continuation instruction, no new test scenarios were executed. The separately written metadata-relations script remains unexecuted, has no result artifact, and contributes no evidence or accepted cases.

## Evidence and cleanup

- `REVIEW-RESULT.json`: `0ed97ad87364f68fb55780bff940861ad35ccd8c37a8808977ee0ec0fdbf1e51`.
- `artifacts/OBSERVATION-BINDING-RESULT.json`: `2319a62b678ed42f83478cfc4056bc62e5b673d2f63bacb78d655d7fc220bf31`.
- `artifacts/FINAL-AUDIT.json`: `b5128cd5651ec975b9b9d865ff89572fe4ba2bc92e789f0ed8d15b7b35f5e71e`.

Final read-only inspection confirms all11 captured container IDs from first/final native and causal runs absent, all5 owned volumes and the owned network absent, and no listener on55436. No additional cleanup or restart was necessary after the completed collectors. The PostgreSQL image was `sha256:bc06ed2188a33388c6952bc58b9ce06dac389bbded2d70101c7c138218900f2f`.

No Azure, external provider, real SMTP, Main application deployment or production lifecycle action occurred. Root assembly, CI, controlled VM rollout and its current environment validation remain separate gates.
