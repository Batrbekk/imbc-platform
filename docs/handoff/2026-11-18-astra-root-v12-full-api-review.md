# Independent Root v12 full API evidence review — 18 November 2026

Approved within the exact local backend/CI evidence boundary below. No new blocker found. This is a read-only independent audit of the completed Root run, combined with the previously accepted independent v10 readiness controls and v12 seven-path AST review. It is not a new execution of2396 tests and is not production acceptance.

## Exact source and proof

- Frozen source: `/tmp/imbc-stage6-root-composition-v12-snapshot-20261118-01`,1325 files, manifest `e9fdab48e0dbeed4f5c73375e7d63fbc4cdf7086b1f29602fb5fc40538717d2b`.
- Root proof: `/tmp/imbc-stage6-root-v12-full-acceptance-20261118-01`,377 files, manifest `08b8954d5cc4720ce22eb631de534f618a579aff9237b648163dcd8104f74f29`; acceptance `c1397044279f0d650f9551a31aa006c5bf482bf12372bc5c698202b4d8d5f22b`; actual RESULT `96ffe1398db66716755225693743bd85b3c372d3e37b0039c611fee4054081f8`.
- Every source/proof hash matched before and after this audit. Relative to acceptedv10, exactly the seven previously reviewed paths differ: ordinary demo seed behavior and six relevant test fixtures. All other source, SQL0–37, lifecycle guard and historical helper bytes remain identical.

## Actual complete partition

| Phase | Files | Passed assertion rows |
|---|---:|---:|
| current_native |74|1531|
| unit_only |56|742|
| eondiris |4|76|
| local_smtp |1|32|
| legacy31_no_reset |1|1|
| historical33_restore |2|13|
| captured_process |1|1|
| Total |139|2396|

All seven raw JSON reports are successful. Every assertion row passed; failure/pending/todo/unhandled counts are zero. Their file lists exactly equal both the current native-suite manifest and the139 top-level discovered API test files, with no duplicate file or omitted file. The34 repeated parameterized titles also occur in the prior v8 seven raw reports; they are distinct assertion rows, not34 extra reruns. Focused79/89 and prior independent checks are not added to2396. The separate archived old31 seed setup passed one assertion and is excluded from the current total.

Each actual child lifecycle records exit0 and no signal. Root's acceptance records outer handle33609 exit0; this reviewer did not observe that live handle. The successful final RESULT, child records and complete reports agree. Eight captured-resource cleanup entries report removed/alreadyRemoved, and Root's separately recorded inspections report all eight IDs absent. This audit created no Docker/PG/SMTP/browser resources and did not repeat native execution.

## Former failures and preserved semantics

The raw current run now includes successful accounts3, admin organizations11, AGAR tier3 thirteen, migration-stage1 ten, Notes thirteen, seed nine, and Cooperation27 assertion rows. The mounted full AppModule57 and unchanged original Worker5 also passed. These results close the prior fixture/runtime-seam failures within the reviewed correction: demo organizations are ordinary rather than fabricated members of the canonical major-operator registry; historical0008 assertions remain bounded; current AGAR/Notes use the current migration closure; canonical membership and audit assertions remain enforced. The separate v12 AST review preserved original business assertions except the explicitly approved semantic replacements.

Historical failures remain evidence: v9 full23 failures/27 pending, v9 singleton readiness failure, v11 focus77/2, and the first v12 selector run. That first selector correctly ran79 current assertions, then refused an unintended classifier phase with zero assertions/outer1. It is not used as a whole successful run. The corrected full run is independently identifiable. The first shallow old-title scan and its corrected receipt are both preserved; neither changed actual current raw results.

## Nonempty/fixture and lifecycle bounds

The paired actual old31 source→prepare32→drain/reconciliation→final33/replay record contains138 prior table hashes,59 nonempty tables and338 rows. Every normalized non-policy before/after hash matches. Policy76→80 differs only by administrator LPS read/edit/dashboard and director LPS edit; no old rule was removed. The archive-aware comparison deliberately reconstructs retired queue/file facts and ignores only declared new representation columns; it is not a claim that all post-cutover live rows have identical raw shape.

The no-reset test explicitly preserves the old projection until Root publication reconciliation, and its receipt says readiness still requires that separate step. Thus its passing result is not misrepresented as readiness. Current mounted/capability tests, historic restoration and actual process-drain tests are distinct phases. Historical synthetic fixture/source pins are included in the exact unchanged source/proof closure; no external dumps, owner paths or original outputs were rewritten by this audit.

## Limits

Root API typecheck/build logs are clean, with terminal0 recorded by Root. This audit does not repeat web/contracts/UI/browser gates or reclassify prior evidence as new. Source0038 Stage7, Requests0039, full catalogue/export/pull, import, Release2, hostedCI, Azure/K3s and production remain outside this acceptance. Main promotion must still use an explicit allowlist and preserve user Docker/docs/raw-input changes; this report does not itself perform or authorize a platform deployment.
