# Root v9 Cooperation integration — independent review

18 November 2026. **WITHHELD: one P2 in the new startup readiness gate.** The integrated Cooperation/AppModule native84 passed independently; the additional real WorkerModule suite completed4PASS/1FAIL. This does not revoke the earlier bounded canonical Cooperation acceptance, and does not approve full v9 readiness, broad138, or production.

## P2 — startup accepts a missing serialization singleton

Source: [CooperationSchemaService](stand/apps/api/src/modules/operator-cooperation/cooperation-schema.service.ts#L26), especially lines26–39. The gate checks `major_operator_set_guard` as a relation, but never checks its required singleton row.

The separate synthetic partial-restore fixture starts from actual0037, records the existing singleton, temporarily disables the private row trigger to remove it, re-enables that trigger, then starts a **new actual WorkerModule** under a restricted app role. All tables/functions and the listed enabled triggers still exist. The expected startup refusal does not occur:

- `CooperationSchemaService.onModuleInit()` completes;
- actual `FilePublicationReconciliationService.isReady()` becomes true;
- WorkerModule attempts24 handler registrations and15 schedules;
- no startup error is returned.

The singleton is a functional prerequisite: SQL0037 `lock_major_operator_set()` lines210–214 explicitly raises `Major set serialization unavailable` when the row is absent. This SQL consequence is source-verified; the test directly observes the false-ready worker startup, not a separately executed failing admin request. The corruption fixture is synthetic and privileged; normal runtime users cannot delete this private row. Its purpose is the new gate's promised rejection of an incomplete restored schema, not an authorization bypass claim.

**Correction required:** validate the singleton's actual required shape/cardinality before readiness, together with all mandatory native guards; reject rather than synthesize or rewrite it. Keep the normal/restored/pre37/disabled-seal controls. Root acknowledged this finding and will correct it in a separate snapshot; frozen v9 remains unchanged.

Exact causal file: `worker-stand/apps/api/test/astra-v9-worker-readiness.integration.test.ts`, SHA256 `ae3152962d23dbe7f1aeae68058917d566661a7f244a29907bbe07624020c5f0`.

## Independent execution

Node26.13.1. Both stands were copied in setup-only operations from frozen SOURCE1324 and verified before execution. Contracts were built into the first own stand, then those exact compiled outputs were copied to the worker stand. Dependencies were read-only local package links; `@imbc/contracts` resolved into each own stand. No Root/Main runtime, SQL, Git, or owner proof was edited.

| Run | Actual result | Boundary |
|---|---|---|
| Own current_native2 | 84PASS,0failed/skip/todo/unhandled; child0, outer0 |27 Cooperation +57 full AppModule; actual restricted PG, real services/controllers/policy/audit/publication/native SQL |
| Own WorkerModule5 |4PASS/1FAIL,0skip/todo/unhandled; child1, outer1 | healthy37, disabled seal refusal, restored seal success, missing-singleton failure, actual pre37 refusal |
| Own contracts build | exit0 | compilation, not a second contracts test run |

The84 run recorded197 HTTP responses,19 signed local SDK requests,0 SMTP sends. It includes actual mounted own/staff separation, six roles, canonical count, decision/request replay/history, current policy refusals and pre37 startup refusal. Synthetic Session resolution, Redis and SMTP startup are explicit external seams; files use the real SDK against a local HTTP fixture. No OIDC/Azure/provider behavior is inferred.

WorkerModule and **all business providers** were real, including the new schema service and publication reconciler. Redis/SMTP were bounded external fixtures. Only `boss.work`/`boss.schedule` registration transports were observed without executing queued payloads; `createQueue`, PG initialization, schema reads and reconciliation were real. Healthy/restored startup observed gate completion and reconciliation before registration. Pre37 and disabled seal refused with readiness false, zero work/schedules. The production worker health socket was not opened; this proves Nest lifecycle and its actual readiness state, not a separate health HTTP response or job-delivery acceptance.

## Inputs and preservation

- Source1324 `fd789c5ffd272f98b3a35bc6fd7d2e68d2b25e40a73ad31f0299c9158effcebb`.
- Owner PROOF25 `896c5a97193fb6c9523755212d8b0300138147f3329caa8d75d46b319d463021`; owner acceptance `23175b85a70ac08ff3de52cdc21addfdd7465b582f75826fcf1a95a09f61595f`.
- Final original source1324/proof25 drift0; both own copies have zero original source drift except their declared execution-only suite manifests. The worker stand has one additional reviewer test. Neither original business test file was edited.
-72 old SQL/snapshot files0–36 and journal prefix are unchanged; journal adds exactly0037. Protected delivery/source dependencies remain under the same source manifest.
- Integration receipt adopts17 shared patches+25 new files and excludes8 owner harness paths. Three receipt-to-final differences are declared: AppModule's new readiness provider and two portable native fixture adaptations. They are not unexplained drift.
- Independent AST comparison preserved22/22 owner `it` statements and3/3 original Astra causal statements exactly after syntax/parenthesis normalization. Mounted24/26 are likewise exact; the remaining two changes are the declared0036→0037 title/journal37→38 and two additional Cooperation injection tuples. Existing tuples/assertions remain. Root's first verifier artifact is retained.
- Owner1023 web/518 contracts/type/build evidence was hash-checked/read, **not independently rerun here**.518 is stdout evidence, not claimed JSON output.

## Resources, outputs and limits

Own runner/nonce contexts use their own repositoryRoot and output namespace. Original source/old dumps/seed/no-reset proofs are untouched. `FINAL-INTEGRITY.json` records checks; private context files are hash-verified but deliberately excluded from the public artifact copies. No credentials are printed.

- PG61176, captured `e84086460cc5a21ab8788d78d9f1899a9955f8c9b4f25909e613d26345f5dfb5`: runner removed; independent inspect confirmed absent.
- PG61695, captured `e18f64d397f2c028911978db9a5fbce58df558c5d26c4f7e3fd1f544d04678c0`: runner removed; independent inspect confirmed absent.
- Both child/outer processes terminal; local servers/pools closed by test teardown. No owned resource/handle remains.

The first84 successful raw report is retained separately from the5-case failure; no success RESULT was invented for the failed run. These checks are not added to parent v8's2351 or to Root's concurrent broad138 count. Catalog0040, Stage7/Requests changes, full composed browser, hosted CI, Azure/K3s and production remain outside this acceptance.
