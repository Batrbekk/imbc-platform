# Astra: Root broad API regression evidence

**Accepted within the recorded local regression scope.** No blocker was found in the final evidence formalization or the three previously reviewed test corrections. This was an independent read-only audit; Astra did not rerun these native suites or modify the source stand, outputs, SQL or historical evidence.

Frozen stand: `/tmp/imbc-stage5-root-full-api-regression-v5-draft-20261116-01`. Final acceptance SHA256 `79fe30789bac09291172007ef1282fc7fb337c89fffd292bbbfa79632a9a2029`; source1233 manifest `6dcb514787879fef45360b8b9f8c20dc344d5e3b73160ac5fc52c83852b3566e`; proof50 manifest `5a12380e5765dcf0bd567ce1b21b74d4d5f912e91dd7c4afe16821a88bcd7e74`.

Raw Vitest reports independently reconcile to **2205 general cases +76 e-Ondiris cases +32 local SMTP cases =2313 passing cases**, plus **one separate Docker-drain case**. The first general run remains2202 PASS/3 FAIL. Latest results replace its three affected files: corrected28 contains25 already-passing cases and three closed failures. There is no claim of a second all-green128-file run. Parameterized cases with identical titles remain distinct; the calculation uses complete latest file results. Current execution covers134 of135 discovered test files, with no pending cases in those executed groups.

All1233 source hashes and50 proof hashes match. Relative to the first source snapshot, the four declared receipt chains account for21 changed paths: three accepted operator API files and18 test/support files. No undeclared runtime, SQL, contract or grant change was found. The404 API/SQL/contracts paths also match Root's latest operator-v4 composition. Final API typecheck is clean; the earlier successful build remains applicable because subsequent corrections changed tests and local SMTP ports only.

The corrected fresh migration test retains count34 and explicitly stops at0033. The file test uses the actual AGAR mapper and asserts unbound403 plus denial audit for all six roles. The original post33 cohort retains141 tables/322 rows, exact hashes for all140 non-policy tables, and the precise old76→current80 policy semantic change: administrator LPS read/edit/dashboard and director LPS edit. Complete release80 and full replay hashes are asserted. Business, archive, history, file and outbox assertions were not weakened.

Original and copied `beabaa…` dump, `7c85…` result and `b5b47…` old31 seed proof are unchanged. **`file-cutover-nonempty-upgrade.integration.test.ts` was not executed on current code.** Its old31 seed has76 policy rows; a future paired run must explicitly verify the approved GEN10 delta to80 while preserving other business hashes. Older passing evidence does not close this exception.

The final cleanup receipt reports released PostgreSQL cohorts, removed own Mailpit, unchanged earlier inbox and `.local` recipients only. Repository CI self-containment, the excluded paired seed run, deployment guard correction, Azure/K3s rollout, external providers, load/UAT and all288 requirements remain separate work. The stand is an explicit1233-file export, not a complete Git/CI checkout.

Independent machine evidence: `/tmp/imbc-astra-root-broad-regression-review-20261117/REVIEW-RESULT.json`, SHA256 `3b03c0f4199c9a566cef48ad48bd919378e2956a1418f17143fe234790bfa14f`.
