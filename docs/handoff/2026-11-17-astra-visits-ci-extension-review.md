# Astra review — portable Visits CI extension

**APPROVED within the three-file portable CI scope.** No actionable findings. This supplements the approved CI49 and gives51 unique combined paths; it does not claim a newly executed full137 suite or hosted/deployment acceptance.

Reviewed immutable source: `/tmp/imbc-api-ci-operator-visits-extension-draft-20261117-01`. Independent copy: `/tmp/imbc-astra-visits-ci-extension-review-20261117`.

| Input | SHA-256 |
|---|---|
| OWNED3 | `65bdeb0e47bb3e1fdf5fa4564be1c3a6a1ec34a6b801b30b44972ea0c5278ae5` |
| SOURCE1298 | `c769928c4bfbffc64ed76a92ee2e2f20f54004b09e78cf6f6de9af370bbbd455` |
| ARTIFACTS23 | `c2dccf7671b2a62559503feab8bb0500321996265497d0f92580cf7b4a61490e` |
| Acceptance | `06f378fd8c27db42b41e45dc89d0a9942bb6e3c97a9ed4fc3f79fe098bf5528f` |
| Handoff | `5c3582cb505175b9da553cd6e33146c51b432277f17b23dfb77c2993b5780b7b` |

All1298 source,3 owned and23 artifact hashes were independently verified. The independent copy has zero drift. All389 parent members under API runtime, contracts source and migration paths match prepared Root1281 exactly; no runtime or historical SQL change is introduced.

The Visits test change is exactly one native-context import and its beforeAll authorization adapter. Reversing those two literal changes reconstructs the original file byte-for-byte at SHA `009bf883abeafb4dcd7098ff12954842ddaba0fc9be7d64dcb6a860d89af24c2`. All21 test bodies and their assertions are preserved. Both preparation and migration helpers now check the exact private current cohort and actual captured identity before any SQL. A numeric loopback port alone cannot authorize a reset or migration, and the no-reset31 scope is refused.

I ran **10 targeted controls**, all passing:4 actual helper refusals with no SQL,2 exact-union/omission/duplicate controls and4 inherited runner tests. Current contracts build also exited0. The helper checks cover an uncaptured URL, wrong no-reset mode, changed context bytes and a nonexistent captured identity. The last makes only a read-only Docker inspection; no resource was created or changed. No PostgreSQL/SMTP/native suite was rerun.

The full manifest is exactly prior136 plus `operator-visits.integration.test.ts` once, total137. The recorded focused execution is explicitly different: Visits is its only selected current-native file, and71 others are put in an unselected group. I checked the physically preserved execution snapshot against all1298 base hashes: only that declared manifest differs, with SHA `c15eefbe22e58b51877fc594acc890ef70124d3ed5243ef054b1ac0199ca3ffe`. The base snapshot manifest plus this explicit delta is the provenance chain; the base manifest is not falsely presented as the post-adapter source.

Recorded focused result SHA `70011e61d491b1d61c958eabd447226a313eecc0e9e6dab63fc87965329e5ac5` has21 passed,1 selected file, zero failed/skipped/todo/unhandled and zero source drift. Its child lifecycle records exit0 and null signal. The cleanup receipt records captured ID `13b457159a6e696e7d70a3c64cc8bae87bed467e06953226945d1d57a603ef86` removed; I did not start a container or reuse that port. The separately gated no-service import is not native acceptance.

Root must apply these three paths after the accepted CI49, preserve its newer mounted-AppModule Visits checks and current journal37 expectation when merging earlier CI hunks, and run the new combined137 gate. Later cooperation tests will require an explicit manifest extension. Existing owner/source proofs, dumps, SQL and Main remain unchanged. New evidence is limited to this review directory. Ordinary read-only metadata audit assumptions were corrected to follow the declared base-plus-execution-delta chain; no failed audit-script attempt is counted as a passing test.
