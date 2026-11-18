# Root v12 seven-path correction review

**Read-only correction review: no blocking finding in these seven deltas.** They address the identified v9 failures without relaxing canonical membership, SQL guards, private-field assertions or historical data preservation. Native v12 results are not part of this review and remain a separate gate.

Reviewed source: `/tmp/imbc-stage6-root-composition-v12-snapshot-20261118-01`, SOURCE1325 SHA-256 `e9fdab48e0dbeed4f5c73375e7d63fbc4cdf7086b1f29602fb5fc40538717d2b`. Parent: accepted narrow v10 SOURCE1325 `7a994f023c9b3e083418262f300ef735693a35aab99890ff348ee470ec38789c`. Actual full manifests agree on every path except the seven declared corrections; both original sources verify with zero hash drift. The delta receipt is SHA `6e450e3d02213954e204e315af7ee2ed8d840a9ca98226e82488961306815abd`.

## Scope and assertion preservation

A reviewer-owned TypeScript AST analysis compares literal values and syntax structure while ignoring formatting/comments and redundant parentheses. It does not execute application code or tests. The six test files contain49 prior test declarations (parameterized `it.each` counts as one declaration);43 prior callback bodies are structurally identical, six are deliberately changed and two new declarations are added. Every old assertion remains structurally present except three expectations that encoded the superseded “all operators can be major” behavior. Those three are replaced by stronger canonical/ordinary distinctions below. Full results are in `AST-AUDIT.json`; scripts and exact before/after source copies are included.

| Path | Verified change |
|---|---|
| `src/database/seed.ts` | Sole runtime change: new demo organization uses `isMajorOperator:false`. Whole-file AST matches after this single expression replacement. |
| `test/accounts.integration.test.ts` | Replaces `every operator major=true` with ordinary demo=false and exact equality of returned major IDs to the three registry IDs. The existing names/order/account/field-containment assertions remain. Two other callbacks are identical. |
| `test/admin-organizations.integration.test.ts` | Ordinary creation=false; noncanonical true→409 with no organization or created-audit row; real registry NCOC prepared false for positive flag/audit/no-op transitions and ADM06 response checks. Eight other callbacks are identical. |
| `test/agar-cdp-tier3.integration.test.ts` | Current catalogue composition migrates current schema. Omission test explicitly establishes DD green, report_issued and exact `[product]` membership before illegal deletion. No assertion removed. |
| `test/migration-stage1.integration.test.ts` | Three historical0008 scenarios explicitly stop at0008; all their prior assertions remain. Adds independent repeated0037 refusal with organization and journal equality. Eight other old callbacks are identical. |
| `test/operator-notes.integration.test.ts` | Only helper import/initial migration changes semantically; all13 callback bodies are identical. Whole-file AST reconciles with exactly those setup replacements. |
| `test/seed.integration.test.ts` | All eight original callback bodies are identical. Adds repeated-seed preservation of a renamed, unflagged canonical identity and the ordinary demo operator. |

The large AGAR/Notes text diffs are formatting, not removed cases. Whole-file AST comparison succeeds after only the declared import/setup changes and, for AGAR, the explicit qualifying precondition. This includes the nine-status parameterized body and its null/0/100 percentage/file-independence assertions.

## Behavioral assessment

The seed change fixes the real runtime incompatibility identified in v9: a freshly created fictional demo operator no longer attempts to enter the fixed NCOC/TCO/KPO set. Existing organization lookup behavior is preserved; the seed does not rewrite registry membership, canonical names or existing flags. The new repeat test checks this preservation after a legitimate canonical rename and demotion. It does not authorize repairing an already-invalid legacy major cohort; the0037 preflight remains the required refusal boundary.

Accounts now checks exact stable IDs rather than assuming every operator is major. Admin positive major toggles use the actual registry ID, not an invented name/ID or inserted registry row. Preparing that canonical fixture false is legitimate setup for false→true/no-op→false audit checks. The original exact audit diffs, duplicate-name/concurrent-create checks, denied observer/IMBC/not-found paths and the ADM06 no-BIN/no-profile-key loop remain. The correction does not turn a previously denied operation into a permitted one.

AGAR and Notes use current `migrateThrough` for tests that instantiate the current catalogue service, so its0037 count function can exist. The old0034 and0035 helpers and their separate nonempty-upgrade tests are unchanged. There is no fallback function, mocked count, removed publication dependency or weakened visibility assertion. AGAR's own qualifying precondition ensures DELETE targets a real projected row, closing the prior cascading DELETE0 ambiguity while retaining expected23514.

The historical0008 test continues to require retention of the demo major, all exact identities, four majors and idempotent replay of original0008 SQL. It no longer accidentally advances those historical expectations into0037. The new separate case constructs that cohort, advances to0036, captures complete organization JSON rows and the migration journal, and twice expects0037 `major_operator_limit` with both captures unchanged and no canonical registry created. It does not demote/delete the fixture, falsify journal hashes or widen canonical membership.

All migration source through0037, policy/grants, the accepted v10 readiness gate/original Worker controls, shared helpers, native runner and suite partition remain unchanged. Existing safe fixture resets have not been loosened or redirected by this correction.

## Preserved failure evidence and limits

The actual v11 failed focus remains readable at `/private/var/folders/m7/4c2_1w4s3_x3btj7st2w2zqm0000gn/T/imbc-api-native-zqVIyo`:77 passed,2 failed,0 pending. Its exact failed cases are the accounts all-major expectation and ADM06's noncanonical positive promotion. Raw JSON/log/lifecycle/failure/cleanup were copied read-only and pinned separately. They are historical failure evidence, not current success. Original broad v9 and v10 proofs were not rewritten.

This review ran only local parser/hash analysis. It started no PostgreSQL, Docker, application, browser or network resource, and changed no Root/Main/source/proof file. The corrections are suitable to proceed to the planned actual v12 focus and full regression. Passing runtime, full backend integration, hosted CI, Azure and production are not claimed here.
