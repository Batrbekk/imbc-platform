# Independent Astra review: self-contained API CI

Decision: **APPROVED within the frozen local implementation scope.** No actionable P1/P2 findings remain in the reviewed 49 paths. This does not approve an assembled hosted workflow, a deployment, or production.

Reviewed owner snapshot: `/tmp/imbc-api-ci-selfcontained-implementation-draft-20261117-01`. Independent copy and all new outputs: `/tmp/imbc-astra-api-ci-review-20261117`. Final `HANDOFF.md` was used; the earlier incomplete draft remains historical evidence.

## Exact inputs and preservation

| Input | SHA-256 |
|---|---|
| OWNED49 | `26cef27360b6188eba952936983d9074175497b9bd8a22b35fc8d62159278dad` |
| SOURCE1256 | `6ccf95783d227710a7d794ea7bf2387ca15bd692fa7ba400ebcac3bfc284e3ed` |
| ARTIFACTS129 | `9961a22b9451eabc57833c33efb9a14f2c58d1c9c4fe35f5f161b95c4492783f` |
| Acceptance | `25aafd135dbcade8f655e513fc8dfc03a7cad0477020efcb46ba700791829e19` |
| Final handoff | `0636bc17112155a98502e538125ba2a9330dd727f328059416c3dbe4838e24f2` |

Every manifest member was independently hashed. Owner source1256, owned49, artifact129 and the independent copied source1256 have zero final drift. Against the preserved parent1238, 33 existing files change and 16 owned files are added; no parent file disappears. Two additional declared build dependencies, `.nvmrc` and `.github/workflows/deploy-dev.yml`, exactly match Git `41aed`; they are not new promoted CI changes. All 376 parent members under API runtime, contracts source and migrations remain identical, including the 71 migration inputs through0035 and metadata. Existing archived scanner imports remain unchanged.

## Verification performed

I executed **13 ordinary local checks** with Node26.13.1 in the independent copy: four unchanged Node runner tests, five unchanged native-context unit tests, and four new child-process receipt controls. All passed. The added controls cover exit0 without JSON, malformed JSON, exit7 after writing a nominally successful JSON, and SIGTERM without JSON; each checks exact phase/command/code/signal and report availability. These controls create only private local files and short-lived Node children. No new Docker, PostgreSQL, SMTP, browser or external-provider run was performed.

Separately, I inspected all recorded owner phase JSON reports, assertion statuses, selected filenames, process lifecycle receipts and unhandled-error receipts. They form an exact disjoint union of 136 current API files: 135 inherited and one new context unit file. No title-based deduplication was used.

| Recorded phase | Files | Passed |
|---|---:|---:|
| e-ondiris | 4 | 76 |
| Local SMTP | 1 | 32 |
| Paired old31→current33, no reset | 1 | 1 |
| Historical33 restore | 2 | 13 |
| Captured process drain | 1 | 1 |
| Current native | 71 | 1455 |
| Unit-only | 56 | 742 |
| **Total** | **136** | **2320** |

Each final phase has actual child exit0, null signal, exact selected files and zero failed, pending, todo or unhandled assertions. The separate archived original-source seed passed one test and is not added to2320. The final result SHA is `f32d15cb891cb7885d7e9d45a11a14ae837a0ddf81f5f206547f531f4492f8f6`. The default no-service job's 759 passes and1561 gated assertions are a distinct importability check, not additional native coverage.

The owner's recorded synthetic lifecycle probe shows actual child termination, parent exit1, no success marker and removal of the captured container. Its recorded runner hash matches the candidate. Final/lifecycle cleanup evidence records all nine captured resources absent; I did not independently reopen Docker inventory. Earlier failed attempts remain available: SMTP passed32; the subsequent historical seed failed at decorator compilation with zero executed seed tests. Missing lifecycle metadata from the earliest attempt is explicitly unknown, not reconstructed. Detailed706 source witnesses are labelled during/post-run; the runner's internal pre/post comparison is separate.

## Historical source and business assertions

I independently inspected the tar without extracting it: exactly175 regular, safe relative members, with every content hash equal to its immutable owner385 member. The closure is141 transitive source files,32 original SQL files, the original journal and one compiler configuration. This is not a claim that all385 files are packaged. The known earlier390-manifest `verified-fixture.ts` difference remains explicit. Archive SHA: `8ecd2f472274b5d288f252137b5e8eb7cbb70c2c9bbf92deab871feac873d3e4`.

The repository copies of the synthetic dump/proofs match protected original beabaa/7c85/b5b47 bytes, including sizes. Active tests read these verified local repository vectors lazily. They do not load original owner output paths at import or write back to them. The disposable old-source execution copy receives explicit environment/cohort/output adapters and separately generated ESM/Vitest/SWC metadata; none is misrepresented as original historical source.

The current paired proof (`da30e47ca204cdcce89ed9d6f8b9b2251ad9a8662e33d6d2db8651154ae36a1e`) preserves138 old tables,59 nonempty tables and338 rows. The only changed hash is `public.policy_rule`: the exact previous76 plus administrator LPS read/edit/dashboard and director LPS edit equal the full approved80 release rules. All other hashes stay exact. Prepare32, premature33 refusal, actual drain/explicit missing-content outcomes, final33 and replay assertions remain present. The missing-report public state still explicitly requires Root reconciliation before serving.

Review of all existing test diffs found no weakening of business or archive checks. The accepted bounded0033 migration expectation and0034 AGAR helper preserve historical cutoffs. The current AGAR read rule adds all-six-role unbound report403 and audit assertions. Source requirement-description changes remove obsolete [DATA-07](../analyst/2026-11-13/specification-v1.4.md#data-07) references without removing assertions.

## Runner and integration boundaries

Before resource creation/reset, the runner verifies the exact suite partition and synthetic bundle pins. Each native phase owns a fresh local PG18 cohort bound to captured container/image/lifetime/label, loopback port, database nonce and PostgreSQL system identifier. Private context/output permissions and repository identity are checked; no-reset31 refuses reset before SQL. Cleanup targets captured IDs and labels. SMTP is confined to captured loopback Mailpit without relay and the existing `.local` recipient barrier; unsent historical `.invalid` rows remain data.

Phase output directories are unique, logs/receipts retain actual child status, and successful publication requires every phase plus source comparison and cleanup. Current installed dependencies are used via the repository's locked dependency graph; local package-manager symlink paths in recorded commands are tooling locations, not external business-source imports.

Root must merge the listed49 minimal changes into its newer delivery/Visits tree, retain the separately approved checker correction and deployment/guard changes, and extend the exact test partition for new Visits or later files before new combined native acceptance. The workflow requires full Git history and original provenance objects. This standalone owner snapshot does not include the complete newer Root checker composition, so this review is not a successful hosted workflow claim. No Main/Git, Azure/K3s, provider or production state was changed.

Evidence is in `EVIDENCE-AUDIT.json`, `POST.json`, `RESULT.json`, the three independent test logs and the additional receipt-control source/results. Read-only audit-script setup assumptions about a relative provenance path and Node's reporter format were corrected by explicit paths and observed fields; no owner artifact or test source was changed, and no failed audit-script step is counted as a passing test.
