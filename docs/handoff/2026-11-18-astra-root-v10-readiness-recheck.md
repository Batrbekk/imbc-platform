# Independent Root v10 cooperation-readiness recheck

**Approved within the startup-readiness scope.** The v9 missing-singleton P2 is closed on this exact v10 source. Independent native execution passed **9/9** cases, including the unchanged original five WorkerModule controls. No new finding remains in the inspected correction. Broad v9 seed/fixture failures and deployment acceptance remain separate and open.

## Exact inputs and changes

- Frozen source: `/tmp/imbc-stage6-root-composition-v10-snapshot-20261118-01`; SOURCE1325 `7a994f023c9b3e083418262f300ef735693a35aab99890ff348ee470ec38789c`.
- Root proof17: `0e0579e222ba175b6d84cac078e954e0f893f87ca61390704f715f867468e536`; acceptance `f2c7601ea2dd389a513f20ee55fe7707ad20376287ff63b8bf5d2298630a3ba8`. All17 proof entries and all1,325 source entries match after review.
- Relative to frozen v9, exactly three paths differ: `cooperation-schema.service.ts`, the adopted original Worker test, and the test-suite inventory. The sole runtime file is SHA `d1c58765f1ee86594feb2fd84eb0badbf6644502782047194fcc3608ae5ab7ad`. SQL, role grants, contracts, policy and business services are unchanged.
- Original Worker test remains byte-exact `ae3152962d23dbe7f1aeae68058917d566661a7f244a29907bbe07624020c5f0`; neither its assertions nor its infrastructure boundaries were modified.

The independent copy is `/tmp/imbc-astra-root-v10-readiness-recheck-20261118/stand`. Setup completed and hashes were verified before execution. Dependencies resolve through explicitly recorded local links; `@imbc/contracts` resolves to this copy's separately built contracts. Only the execution partition and one new reviewer test were added in the copy. All other inventoried source matches. The full test inventory remains an exact partition of140 files, selecting only the two relevant files; other138 were not run.

## Implementation assessment

The gate checks the exact canonical binding and all ten mandatory0037 trigger names in their actual relation with enabled state `O`. Both previously omitted no-truncate guards are now included. A static comparison against all `CREATE [CONSTRAINT] TRIGGER` statements in the immutable migration found no missing trigger name.

After those checks, the existing narrowly granted `public.lock_major_operator_set()` executes in a separate transaction with local lock_timeout10s and statement_timeout15s. Startup does not gain SELECT or UPDATE privileges on the private guard table. At top-level trigger depth0, the existing native function takes `SELECT … FOR UPDATE` and rejects a missing singleton; its revision-increment branch is for nested organization triggers. The startup path therefore verifies usable serialization without incrementing the revision or writing cooperation history. Commit/rollback and connection disposal are explicit. Refusal throws before readiness publication.

## Independent actual results

The original five controls exercise the **real WorkerModule**, actual current migrations, actual restricted PostgreSQL and publication reconciler:

| Control | Observed result |
|---|---|
| Normal0037 | gate and reconciliation complete before24 work handlers and15 schedules; ready=true |
| Disabled native seal | error; ready=false;0 handlers/0 schedules |
| Restored seal | fresh startup succeeds with24/15 registrations |
| Missing private singleton, intact tables/triggers | error; ready=false;0 handlers/0 schedules — original causal failure now passes |
| Actual pre0037 schema | error; ready=false;0 handlers/0 schedules |

Four additional actual native controls passed:

1. Disabling `works_with_no_truncate` refuses the gate; restoring it succeeds with unchanged business state.
2. Disabling `major_operator_guard_no_truncate` has the same refusal/recovery behavior.
3. The restricted role has private-table SELECT=false, UPDATE=false, function EXECUTE=true; an actual table read fails42501. Repeated gate checks preserve the complete row values in six inspected tables, including guard revision, canonical registry, organizations, marks, changes and audit. This is equality on the migrated test fixture, not a claim of a separate nonempty historical-import test.
4. A separate transaction holds the singleton row. PostgreSQL reports the gate query waiting on a Lock; the gate has not finished. Releasing the holder lets it succeed without changing revision or the inspected business rows. No arbitrary sleep is used as evidence of successful serialization; the database wait state is observed directly.

The original Worker test retains explicitly bounded Redis/SMTP/S3 startup infrastructure. All business providers and reconciliation are real. Registration is observed without running background payloads. SMTP calls=0. The supplemental controls invoke the same actual gate under the restricted database role; they do not replace its query or the native lock function. This validates handler-registration/readiness ordering, not absence of every earlier infrastructure action such as queue-schema initialization.

## Execution, preservation and limits

Own native run: `/private/tmp/imbc-astra-root-v10-readiness-recheck-20261118/runtime/imbc-api-native-fLXL9o`. Node26, dynamic port49239, captured container `63532519c909111e09f251e6729873a5835cee6d104323437357b70cce2e0168`. Raw9 passed/0failed/0pending/0todo; unhandled0, runner sourceDrift0. Child lifecycle exit0 and outer handle23136 exit0 were both observed. Own contracts build also exited0. Root's separately recorded89/native and type/build proofs were read and hash-verified; they are not additional independent cases and were not rerun.

The runner removed its captured container. Independent `docker inspect` of that exact ID returned exit1/No such object. Test cleanup closes pools, role and local HTTP server; there are no remaining own command handles or resources. No shared database, original proof or Main file was changed. Private generated connection contexts stay outside the shareable artifact manifest.

The original v9 report `ed99b6de3c98b32615126284beb955495252d78806ffbc7b003c831e7e24719f` and its84PASS plus4PASS/1FAIL causal evidence remain unchanged. This recheck closes that narrow readiness defect; it does not approve broad API regression, worker payload delivery, hosted CI, Azure, live OIDC/storage/mail, or production.
