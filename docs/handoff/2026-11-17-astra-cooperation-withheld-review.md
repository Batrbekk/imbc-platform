# Cooperation49 independent review — WITHHELD

Date: 2026-11-17. Reviewed immutable source `/tmp/imbc-stage6-operator-cooperation-draft-20261117-01` in separate copy `/tmp/imbc-astra-cooperation-final-review-20261117`. No owner, Main, Root, historical SQL or proof files were edited.

## Actionable finding

**P2 — a vacant major-operator slot permits replacement of the fixed NCOC/TCO/KPO membership.** `apps/api/src/modules/admin/organizations.service.ts:124` checks organization type and updates the boolean; `apps/api/drizzle/0037_operator_cooperation.sql:196` checks only the number of flags. The authoritative reply in `docs/analyst/2026-11-13/2026-11-13-replies.md:217–221` restricts the flag to the fixed trio and requires application validation. Replacement is explicitly a separate scope change.

Actual local reproduction: start with the three seeded major organizations, create an ordinary operator, demote NCOC using the real `OrganizationsService`, then promote the ordinary operator. Both direct SQL and the real service succeed; the service returns `isMajorOperator: true`. Both refusal assertions fail. The occupied-three control rejects the fourth flag with SQLSTATE `23514`, constraint `major_operator_limit`, and passes. No authorization stub or replacement business service was used. The derived count function at SQL line 83 accepts any flagged operator, so the missing membership check affects the meaning of the count, even though the numerical maximum stays three.

The three trials ran inside isolated transactions and rolled back. Organization row digest, singleton guard state, audit count, mark count and operation count matched their pretrial state. This is new evidence of the membership defect, not a claim that the original max-three concurrency repair failed. Root accepted the finding and assigned a separate corrected snapshot. Preserve the count serialization and enforce authoritative stable membership; do not guess identity from an arbitrary current boolean or editable display name.

## Independently executed evidence

| Check | Result |
|---|---:|
| Original cooperation PostgreSQL/HTTP suite, unchanged assertions with port-only adapter | 23 passed |
| Cooperation React tests | 19 passed |
| Admin account/organization React tests | 32 passed |
| Additional canonical membership controls | 1 passed, 2 failed |
| Contracts build | exit 0 |

Total: **77 test cases, 75 passed and 2 causal failures**, with no skipped or pending cases in these three test results. The supplemental file is `apps/api/test/astra-cooperation-identity.test.ts` (SHA-256 `122b5463978471ec3a8bb3f3f41f18c9094c7f11c7642f5b500a2d4d99f413c9`). `identity-observations.json` records both successful prohibited promotions and rollback preservation. Native and UI result files retain the actual failures and process exit statuses.

The reproduced original suite covers current actor/policy scope, immutable operations and receipts, lost acknowledgements, request/decision CAS, maximum-three migration refusal, direct/bulk/concurrent mutations, read-committed and repeatable-read controls, and raw-count/filter consistency. The React target includes fixed request/verdict retry intent after unknown responses, suspended-destination discard fencing, terminal private refusal, and signal-aware StrictMode loading. These bounded results close the earlier count masking concern and support the cooperation workflow controls. They do not close fixed membership.

## Source and proof preservation

Verified after execution:

- Owner source 1,306 files, owned manifest 49 files and acceptance artifacts 42 files: zero drift.
- Original Visits source 1,274 files: zero drift. The 1,257 base files outside the 17 modified paths still match; 32 additional paths complete the 49-file change. Old SQL 0–36, policy and shared session/shell preservation remains recorded in the exact base/source manifests.
- Own copied 1,306 inputs match the source, allowing only the two documented `55438` → `55439` test/helper adapters. A byte comparison verifies that replacement is their entire delta.
- Both sets of owner browser summaries and all 33 referenced browser artifacts match their hashes. These are reviewed owner evidence: prior 79 network/51 API responses and final 44 network/32 API responses. No independent browser execution or new screenshot validation is claimed.

Authoritative pins: SOURCE1306 `1ae37bddb39d552d57aa575ed0465f35973479ef02b5f3bfa155176574c04af5`; OWNED49 `fce7d11eb9d6eacc51378bc1605e09b57abfbdbf306693bbbbbe57112e007f1b`; SQL0037 `37edd62a336b401b1791cd0a47750e535c9dec90b9f21e6804745091416e0df9`; acceptance `29b8edd80897517c580f7d4b05ff8e2f94d60ef8fd4c566d17b78f2f3403833d`. `POST.json` contains the complete verification result.

## Resource and acceptance boundary

The only new native resource was a synthetic PostgreSQL 18 container, captured ID `76eb0747cc7f6b5a643c9805fbc3dcc87ba119a89f75209fb5deb35596cc8909`, bound to loopback 55439. Cleanup verified zero other clients and zero owned test roles, removed that exact captured container, then verified absence. No shared database, provider, mail, Azure, Main or Git changes were made. Owner absolute-output runners were not executed.

Owner full-web 1,022, contracts 518, types/lint/build and browser results remain distinct recorded evidence; they were not relabelled as independent reruns. This report withholds acceptance of Cooperation49 pending the canonical identity correction. It does not approve combined Root integration, hosted CI, real OIDC/storage, Stage6 completion or production deployment.
