# Root v9 broad API failure: read-only forensic review

**Disposition: broad acceptance remains withheld.** The recorded `current_native` phase has 1,474 passed, 23 failed and 27 skipped cases across 73 files. Cooperation itself passed all 27 cases. The 27 skipped cases belong to three account/admin suites whose setup failed in the current demo seed. No test, native resource or application command was executed in this review.

Source: `/tmp/imbc-stage6-root-composition-v9-snapshot-20261118-01`, 1,324 files, manifest SHA-256 `fd789c5ffd272f98b3a35bc6fd7d2e68d2b25e40a73ad31f0299c9158effcebb`. All entries match before and after this review. The raw runner's working source `/tmp/imbc-stage6-root-composition-v9-draft-20261118-01` also currently matches all 1,324 entries. This is a present disk comparison; the failed run did not publish a successful final source-drift receipt.

Raw run: `/private/var/folders/m7/4c2_1w4s3_x3btj7st2w2zqm0000gn/T/imbc-api-native-2zzMsi`. Raw files were copied into this review's `evidence/run/`; originals remain in place. `FAILED-CASE-INVENTORY.json` retains every affected title/status. The report below distinguishes directly recorded exceptions from source-derived causal interpretation.

## Exact failure accounting

| File | Passed | Failed | Skipped | Recorded cause / boundary |
|---|---:|---:|---:|---|
| account-lifecycle.integration.test.ts | 2 | 0 | 13 | beforeAll → seedDemo → noncanonical major |
| accounts.integration.test.ts | 0 | 0 | 3 | beforeAll → seedDemo → noncanonical major |
| admin-organizations.integration.test.ts | 0 | 0 | 11 | beforeAll → seedDemo → noncanonical major |
| agar-cdp-tier3.integration.test.ts | 0 | 13 | 0 | Current catalogue on schema0034; one downstream empty DELETE |
| migration-stage1.integration.test.ts | 8 | 1 | 0 | Historical four-major fixture advanced to0037 |
| operator-notes.integration.test.ts | 12 | 1 | 0 | Company HTTP500; current catalogue on schema0035 |
| seed.integration.test.ts | 0 | 8 | 0 | seedDemo → noncanonical major |

The other 66 files passed. `operator-cooperation.integration.test.ts` is among them, with 27 passed and no skipped cases. No skipped case is treated as evidence of successful authorization, account management or organization management.

## Required changes

### P2: current demo-seed implementation contradicts canonical identity

`apps/api/src/database/seed.ts:194–212` creates `Оператор (демо)` and sets `isMajorOperator: key === 'operator'`. This function is the real implementation of `db:seed` (`apps/api/package.json`), also called by the failing setups. The raw log records `23514`, constraint `major_operator_not_canonical`, raised by `major_operator_statement_check()`, with frames at seed.ts:210 and each caller. Eight seed cases fail directly and 27 account/admin cases never execute.

This requires a source correction to the current **demo seed**, not a migration relaxation or a test-only bypass. Create the ordinary demo operator without the major flag. Preserve stable canonical registry identities and do not silently demote an already-existing noncanonical legacy row: such a pre0037 cohort requires the separately authorized reconciliation that the migration deliberately demands. The seed uses a transaction; these errors do not prove partial seed completion. Existing idempotence, catalogue/NDA/reference/audit/date assertions must remain and run after correction. The CLI is explicitly a demo-data path; this review does not assert that production was seeded or affected.

**Prospective blocked assertions:** the skipped admin suite contains now-invalid positive cases. At `admin-organizations.integration.test.ts:173–202`, a newly generated ordinary name is expected to create with major=true. At :244–268, an arbitrary newly created operator is expected to be promoted. Those are source-confirmed future conflicts, not additional observed failures. Preserve the meaningful assertions by testing ordinary creation with false plus explicit true→409/no-write; use an actual registry-bound canonical ID in a prepared false state for successful true/no-op/false transitions and the same exact audit diffs. Retain duplicate-name/concurrency, observer/not-found, current actor and policy tests. Do not grant canonical membership to new aliases merely to keep the old positive fixture.

### Current-read fixtures must include their real schema dependencies

`test/support/agar-database.ts:5` intentionally stops at0034. `agar-cdp-tier3.integration.test.ts:33` uses it but instantiates today's real `CatalogService`. The company query at `catalog.service.ts:239` unconditionally calls `works_with_major_count(profile_id)`, introduced only by0037. Nine parameterized cases record PostgreSQL `42883: function works_with_major_count(uuid) does not exist`; two later not-found checks show that same query failure instead, and the public HTTP case returns500.

For current catalogue/controller composition, extend the fixture through current0037 using the actual migrator. Keep the independently bounded0033→0034 upgrade helper/tests intact. Prefer an explicit current-composition setup or an explicit last-tag argument over globally changing every historical helper invocation. Do not add a zero-count fallback or stub out the function to accommodate old fixtures: that would invalidate current cooperation-count evidence.

The Notes suite likewise calls `migrateOperatorNotesDraft()` at :53, whose helper explicitly ends at0035, then uses the current `CatalogService` and expects company HTTP200 at :255. The raw failure only contains HTTP500; it does **not** expose a nested SQL error for this case. Its cause is source-derived: the permitted company read necessarily reaches the unconditional0037-only function while its fixture stops at0035. Use current schema for this composition test while retaining the separate actual0034→0035 nonempty/history migration proof. Preserve the full no-note-leak/no-notification/no-publication assertions; they were not reached after500.

### The AGAR DELETE result is a cascading precondition failure

The red→green case first commits DD=red and confirms empty tier3 membership, then fails at its company not-found assertion (:78) with42883. Consequently `w.green(g)` on :79 never runs. The next case attempts DELETE from the now-empty projection; the raw result explicitly has `rowCount: 0` (log:926). Its per-row deferred guard has no deleted row to inspect. This run therefore does not establish that a real illegal omission escaped the SQL guard.

Keep the expected23514 assertion. Establish and assert a current, visible, qualifying product membership independently in that case before attempting deletion, so an earlier case cannot turn the operation into a no-op. Keep the SQL guard unchanged unless a fresh meaningful nonempty control proves a defect.

### Preserve historical0008 behavior without advancing it to0037

`migration-stage1.integration.test.ts:435–452` deliberately starts from0006 with a demo major and unmarked `ncoc`, then calls unbounded `migrateThrough(pool)`. The historical0008 bootstrap adds KPO/TCO and marks NCOC, retaining the original demo row. The test expressly expects four majors and preservation of their IDs. With the new journal, that same call reaches0037, whose **first preflight statement** refuses more than three majors. The raw error is `23514 major_operator_limit`, not the later bootstrap-provenance check. No raw0008 replay assertion was reached.

Bound the historical0008 scenarios explicitly to `0008_reference_organizations`, retaining the exact four-row/idempotent SQL replay assertions. In a separate current-upgrade control, assert that the preserved noncanonical/four-major cohort is refused by0037 without rewriting its business rows. Do not delete/demote the demo fixture, alter0008, skip the preflight, fabricate journal provenance or weaken the fixed-three requirement.

## Lifecycle and scope

All six preceding child commands have actual lifecycle exit0: EO76, local SMTP32, archived source31 seed1, paired no-reset31→33 case1, historical33 restore13, captured process1. The archived seed is a distinct historical execution, not another current passing case. `current_native` has child exit1/signal=null; its failure receipt agrees with raw1524 accounting. Root reported outer handle29910 exit1; this read-only audit independently establishes the child receipt, not a new observation of that retired outer handle. `unit_only` was never started. A top-level success `RESULT.json` is absent, as expected for this failed run.

All seven child unhandled-error reporters contain count0. Existing cleanup receipts record eight unique captured resources removed/already removed. This review started no resources and did not independently query Docker. It does not turn those historical cleanup receipts into a current whole-host inventory.

The correction scope is one real demo-seed incompatibility, current/historical fixture boundaries, meaningful precondition isolation, and two prospective admin-test semantics. None of this closes the separately proven v9 missing-singleton readiness finding; Root's v10 correction remains a separate native gate. Frozen source, SQL0–36, canonical SQL0037, historical dumps and previous proofs were not modified. No new application, CI, Azure, provider or production acceptance is implied.
