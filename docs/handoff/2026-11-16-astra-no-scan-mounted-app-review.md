# Independent Astra review — mounted no-scan application, 2026-11-16

**Decision: approved within the local mounted file-workflow boundary below. No new actionable runtime finding.** This does not accept the whole API regression suite, browser composition, deployment or production. The separate earlier withheld report `2026-11-16-astra-no-scan-backend-review.md` (SHA-256 `3e5e3ce78c6bdb65e0f56175aaf7724be0dcd34fd2d17dab1d901458e323b776`) and Root13/SDK recheck `2026-11-16-astra-no-scan-backend-recheck.md` (`933c2accaa7fb1f78389c754d8619d7ddc0bedb7ff7a63f3eb23e4e658347850`) remain unchanged.

## Frozen source and evidence

Source: `/tmp/imbc-file-cutover-root-composition-v2-draft-20261116-01`. Root13 manifest is `2a7c536a842d30b2dc86ed7e35b71ccd992ca85ca2d755a9beedc95f46ea08e8`; full 1,011-input manifest is `de07b11f60b400c972a0fab6bd0268a7d57944b4fadbff48ad7a3ad93e21bab9`. It includes final SDK cancellation correction, MAN36 capability policy, SQL32/33, Root reconciliation and the previously reviewed UI source. Source baseline remains analyst commit `073fe16c097293c17474002438a35b0e6116c1f1`.

Independent copy: `/tmp/imbc-astra-file-appmodule-review-20261116`. Its 1,014-input `REVIEW-INPUTS.json` SHA-256 is `d2243b0972525ac519fcfcc129f59c8e6a526cd20cbdddc1ee6d7213cb5d3308`; aggregate is `6f4d02a40ccfc4c861cd539d393964b77d6ed4b8424356009105d89ddb54c23f` (sorted UTF-8 path, NUL, file SHA-256, LF). Five inherited test adaptations change only exclusive PG/Docker guards and separate output paths. Two new test files and one private-credential runner are added. Production source, SQL and contract bytes are unchanged. Original Root inputs and all review inputs have zero final drift.

`REVIEW-RESULT.json` SHA-256: `1df9c80f7759376260c01696dfc76b2796d3b4d189154e81a79b031ad59ef4d0`. It pins logs, byte-response traces, corpus preservation and public-state evidence. Legacy seed uses a separate 393-input copy at `/tmp/imbc-astra-mounted-legacy-seed-20261116`, with zero drift. Original c517 artifacts, seed, dump `beabaa…` and upgrade result `7c85…` were not overwritten.

## Actual checks

**98 tests passed:** 31 independent full-factory/mounted checks, 47 inherited current native/content/drain checks, 18 SDK loopback cancellation checks, one exact old-runtime seed and one staged migration/replay. Also **406 contract tests**, complete included API typecheck and API build passed under Node 26. HTTP evidence comprises 132 responses, including expected refusals and verified byte hashes.

- Actual AppModule and WorkerModule construct their complete provider graphs. Real business controllers/services, shared migrator/grants, policy, audit, PostgreSQL and pg-boss execute. Both full modules refuse true prepared SQL32; no worker consumers register on this failure.
- A fresh old-runtime SQL31 corpus has 138 tables, 59 nonempty tables and 338 rows. Actual shared migration performs 32 → explicit drain/queue retirement → checked missing-byte outcomes → 33, then replay. Original row/receipt/journal/queue hashes survive. The actual mounted AppModule then reconciles this same corpus before ready200: stale tier2 becomes tier1, Survey becomes false at generation1, while immutable records, audit, notification and job rows remain unchanged.
- Worker startup demonstrably waits on the real profile lock, observed in `pg_stat_activity`. Only after reconciliation completes are 24 consumers and 15 schedules registered. No queued notification is consumed and no SMTP call occurs.
- Real multipart producer upload returns201 with exact version and current policy-derived capability. MAN36 own unbound GET/HEAD succeeds; deny-read policy leaves authorized upload available but returns `canDownload=false` and denies bytes without storage IO. Missing/corrupt bytes produce409 and storage failures503; unsupported files415 and oversized upload413 do not create file rows.
- Mounted Save → Send → take/open → seven-section SME decisions → result publishes a verified profile. Later version2 registration preserves frozen version1; the manufacturer can select both and SME access remains pinned to captured history.
- DD/Survey upload candidates are unreadable until saved. Actual replacements preserve exact historical report metadata/pins/bytes; stale CAS returns409. Survey idempotent replay retains original facts while current availability changes only capability fields. All six roles, fresh policy, blocked actor and changed role/org are exercised. Operators/observers see only the current company Survey report; staff retain history. DD red yields company404/public-report403 while the valid hidden Survey notice remains pending.

Exploratory fixture failures are retained in logs: wrong migration tag, DTO envelope/tier expectations, duplicate synthetic BIN, observer organization type, expected refusal spelling and typed JSON parsing. Corrections touched only independent fixtures; no production requirement or guard was weakened.

## Limits

Sessions/MFA acceptance are synthetic; actual current actor/policy checks remain real. S3 and Valkey clients are explicit local fixtures; SDK transport cancellation additionally uses loopback sockets. SMTP rejects every recipient, including seeded `.invalid` addresses. Worker consumer attachment is captured without executing provider jobs. This proves registration ordering, not scheduler delivery or external service integration.

No browser, real OIDC, S3, Azure, paid-provider or mail delivery acceptance is implied. Root's separate broad existing-API fixture corrections remain outstanding. AGAR34, operator notes35, LPS, full Stage5/Stage6 and production remain separate scopes. Test servers/pools closed; no review roles or other sessions remained on exclusive55435.
