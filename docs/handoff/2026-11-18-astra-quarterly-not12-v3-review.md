# Independent Stage7 NOT12 v3 correction review — 18 November 2026

**Approved within the local Stage7 backend scope below. NOT12 P2 is closed.** The exact previously failing independent renderer controls now pass in all three languages, and real local SMTP delivers the corrected English, Russian and Kazakh text and HTML. No further actionable finding was found in this five-path correction. The prior v2 report and its failures remain unchanged.

## Exact correction and source fidelity

Frozen source: `/tmp/imbc-stage7-not12-corrected-v3-draft-20261118-01`.

- SOURCE1737: `32e6345f374fd6759cf486665f2051e4d99d4847f06cee216bade0763ee01e49`.
- OWNED316: `bb9b805111099523a7e55c0bff918fbeda370acbaef2e56738652cab43842ca8` (43 current paths and 273 immutable public historical inputs).
- DELTA5: `9ff25818707614f4671b7e2314d58b2a4dd9ff289e5e762c566119a8a0e68dcb`.
- Owner ARTIFACT26: `efd0e1a956d1ffaa97aad0ae13e397803469e6c42f6aa5b31c61ad3a9fae9519`; owner acceptance `abe1d77ccbe1321f96511129da4c73e56d02737f7d36aeda779eb358c48a7b8f`.

Independent full comparison with v2 confirms exactly three NOT12 first-line literals and two test files changed. In each locale, replacing `/templates/NOT-12/lines/0` with its old value makes the entire JSON object equal to v2. Calendar retains the complete old file as a prefix. SMTP retains the entire original describe-body prefix and closing bytes; only three locale cases are appended. SQL0038 remains `604e86cd60936e19ca990a8c495df136e47078f7d6827dc27c2b5646fcaa3bf7`; all worker, lifecycle, grants, policy, other messages and historical-source inputs are unchanged.

NOT31 at `docs/analyst/2026-11-16/specification-v1.4.ru.md:700` requires NOT12 to explain that no confirmation within seven days makes data outdated. The three corrected first lines say exactly this and retain the Verified visibility statement. This closes the omission; it does not change the accepted-day deadline or lifecycle transitions.

## Independent execution and actual messages

Setup, offline dependency installation and contracts build occurred in a separate owned copy. Installation and build exited 0. Only the physical execution manifest and the exact independent causal test were added/adapted: 144 discovered files are classified, SMTP selects one file, and the other 141 nonselected files were not run. No owner runner or fixed/shared database was used.

| Current v3 execution | Result |
|---|---:|
| Original independent actual-render test, unchanged SHA `0843bb10970513aaa0006798196c914656c456ee997840363a81c0938de9d36d` | 3 passed; previously 3 failed |
| Current calendar/message checks | 23 passed |
| Actual captured PostgreSQL + MailService/FreshnessWorker + Mailpit SMTP | 10 passed / 1 file |

The pure run exited 0 (session38152); the SMTP outer command and actual child both exited 0 (session75228). SMTP raw result has zero failures, skips, todo, unhandled errors and source drift. These are 36 current test rows. Owner repetitions are not added.

Own SMTP run: `runtime/imbc-api-native-HXENfa`. Its three `not12-*-actual-messages.json` artifacts retain six delivered account/focal messages. Independent inspection confirms both Text and HTML contain the seven-day consequence and continued Verified visibility, correct language, profile link and only `.local` addresses. Each locale case verifies two distinct recipients, sent state, profile freshness still `active`, `missedQuarters:0`, exact `responseDueOn:2030-05-07`, and manufacturer profile still `verified`.

The original seven actual SMTP tests also pass unchanged: complete NOT12→NOT15→NOT16 fanout and deadlines; NOT06 batching/thresholds; Almaty midnight; late operator and observer mailbox exclusion; and the permitted current IMBC staff mailbox. Thus the NOT06 correction remains closed in the current delivery run. The six saved new MIME bodies are the explicit current multilingual content proof; this report does not invent a separate complete-inbox capture.

## Bridge to the independently exercised backend

Prior report: `/tmp/imbc-astra-stage7-v2-native-review-20261118/REPORT.md`, SHA `738d287c70585cecb2f134ea55218199ccc5dbb68ae2f3d3d6017c12d4ee636c`.

Its actual current native36 remains applicable because every associated business source, SQL, dependency and callback is byte-identical. Those tests were not rerun for this text-only correction. They cover real restricted PostgreSQL, current six-role/policy HTTP, full AppModule/Worker registration under bounded infrastructure, immutable CAS/replay, calendar deadlines and fanout, quota50 and unknown ACK handling, midnight/profile-lock controls, section restoration, accepted-review reset, certificate/file/date generations, audit and rollback, and nonempty migration/preservation/refusal. The earlier three `notification-worker.test.ts` checks also remain an unchanged-source bridge. The previous SMTP7 and calendar20 are superseded by the current SMTP10/calendar23, not added again.

Accordingly the earlier backend withholding caused by NOT12 is lifted for this exact Stage7 backend slice. NOT06 and NOT12 findings are both closed. This is a source-preservation bridge to actual completed tests, not a claim that every old native file was freshly executed under v3.

## Preservation, cleanup and limits

Post-run verification matched all 1737 v3 source paths, 316 owned paths and 26 owner proofs; the independent copy matches with its explicitly pinned execution-only adapter. All 1737 v2 source paths, 316 owned paths, 225 owner artifacts and 58 prior reviewer artifacts also still match. The original failure test is unchanged. `POST-VERIFICATION.json` records the exact comparisons and MIME pins.

Both owned captured resources have runner cleanup receipts and independent `docker inspect` absence results in `OWN-CLEANUP-VERIFIED.json`. No own commands, database pools or containers remain running. Root's simultaneous resources were not touched. Private native context/environment is excluded from the public proof manifest. No Main, Root, Git, original output, provider or Azure write occurred.

Root's eventual combined Stage7 assembly/readiness and registry adoption, quarterly UI, production legacy-deadline mapping, real OIDC/storage/provider proof-import/UAT, operational audit maintenance, hosted CI and Azure/production remain separate gates. No ambiguous SMTP/COMMIT outcome is claimed to be exactly-once. The independently tested local backend is accepted within these explicit limits.
