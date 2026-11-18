# Independent Stage7 v2 backend review — 18 November 2026

**P2 remains open: NOT-12 omits a required warning in English, Russian and Kazakh.** The corrected NOT-06 current-recipient predicate and the exercised backend lifecycle are accepted within the exact local scope below. Full Stage7 backend acceptance is withheld until the message correction is independently checked. Root has accepted the finding for a separate correction; the frozen v2 remains untouched.

## Actionable finding

`docs/analyst/2026-11-16/specification-v1.4.ru.md:700` (NOT-31) explicitly requires NOT-12 to explain that no confirmation within seven days makes data “устаревшие” / outdated. In `apps/api/src/mail/messages/{en,ru,kk}.json`, `templates.NOT-12.lines[0]` only requests confirmation and says the Verified profile remains visible. All three omit the consequence. NOT-15 and NOT-16 correctly describe their respective consequences.

The independent actual `renderNotification` control fails in all three locales, while the23 existing pure checks pass. Causal file: `source/apps/api/test/astra-not12-consequence.test.ts`, SHA `0843bb10970513aaa0006798196c914656c456ee997840363a81c0938de9d36d`. Raw `pure26.json`, SHA `c44bcabd32917a582cf31c5baaa1562f19ac65563c15951f9fa10b5424eb8b27`, actual outer34995 exit1. The four actual NOT-12 messages captured from Mailpit contain both text and HTML and use the same incomplete templates. Add the explicit consequence to all three locales, preserving visibility, then rerun this exact actual-render control and a bounded actual delivery check. No lifecycle or SQL change is required by this finding.

## Exact inputs and preservation

Reviewed source: `/tmp/imbc-stage7-quarterly-corrected-v2-draft-20261118-01`; SOURCE1737 `a3d460223661b3675482a7a7fb43d0ea2d6659d57b36ca3bf24505eefaea503a`; OWNED316 `e9b499192ae2b0ef0966415e09b17270d5bc7db69d090ba5e8cb6f769160c3aa`; DELTA4 `9a8b4cc87c5df6d1526f0bc6d092aedaf597fee66c0863f861513b0a06bc756d`. SQL0038 `604e86cd60936e19ca990a8c495df136e47078f7d6827dc27c2b5646fcaa3bf7`. Owner225 artifact manifest `fb888f94fd257f32c7630defec00ad8103f260e8d856307586fa73194f71053b` verified.

All1737 current inputs,316 owned paths,225 owner proofs and original1737 predecessor inputs matched before and after. Ownership is43 current files plus273 immutable public historical inputs. The two changed test bodies preserve the entire original describe-body prefix byte-for-byte and append the new cases. Native/draft SQL only repeat the role exclusion after existing recipient locks. SQL0–37, policy80, compiled TS/schema/contracts/templates remain unchanged from the predecessor. Reviewer copy, offline dependencies and outputs are separate; only the physical test selection and new reviewer test differ. No original source, old proof or external dump was overwritten.

## Independent execution

| Scope | Result |
|---|---:|
| Current native lifecycle/certificate/review/upgrade/full AppModule |36 passed /4 files|
| Actual local SMTP through real MailService/FreshnessWorker |7 passed /1 file|
| Existing calendar/notification-worker pure checks |23 passed|
| New NOT-12 consequence controls |3 failed|
| API typecheck/build and contracts build |exit0|

There are66 distinct passing checks and3 distinct failures. Owner prior33/4 and affected12/7 are not added. Both actual native phases have no skips/todo/unhandled and report sourceDrift0. The full native36 was run on the current corrected SQL, including the24 owner tests previously bridged from the older pin.

Native run `runtime/imbc-api-native-qwuEt9` / outer9741 exit0 covers current six-role/policy HTTP, generation/version CAS and immutable replay, full required fanout and actual accepted-day deadline, quota50, unknown ACK held across days without starving later eligible profiles, clock/profile-lock day change, sequential distinct section restoration, retained accepted review decisions once-only, deferred rollback, expiry-only recovery and all60/30/7/0 current file/date generations. The actual mounted artifact records31 HTTP traces plus one Worker registration trace. Business modules/PG/grants/policies are real; SessionService, Redis and external startup are bounded fixtures, jobs are captured to avoid provider execution. There were zero external SMTP or S3 requests in that mounted fixture.

The actual37→38 historical fixture preserves all139 old public-table hashes and80 policy rows. A legacy deadline lacking immutable delivery evidence makes the real migrator refuse with23514 and leaves the complete prior hashes/date/journal38 entries unchanged. This proves refusal/preservation for the synthetic fixture, not reconciliation of production legacy deadlines.

SMTP run `runtime/imbc-api-native-dRp44W` / outer36775 exit0 captured14 actual `.local` messages: NOT06×6, NOT12×4, NOT15×2, NOT16×2. Current operator and observer collisions after native start both cancel before SMTP and produce no new message/journal; the current IMBC staff positive control sends once. Exact batches and certificates remain unchanged. MIME capture is read-only from this exact own context and includes text/HTML; its polling recorded connection-close errors during runner cleanup after all14 messages had been captured. That is not a failed delivery assertion.

Three captured IDs (native PG, SMTP PG, Mailpit) have cleanup receipts and independent `docker inspect` absence results in `OWN-CLEANUP-VERIFIED.json`. No own resources, pools or commands remain running. The first native launch failed before resource creation because the reviewer TMPDIR was initially created one directory too deep; the original zero-test log and explicit setup correction are preserved. The corrected launch used the verified own directory. No shared databases or fixed owner runners were used.

## Acceptance limits

NOT06 P2 is closed for the tested native and actual SMTP race, including the permitted staff recipient. The current lifecycle/receipt/audit tests passed, but mandatory NOT12 content remains open. Quarterly UI, Root's eventual combined Stage7 assembly/readiness and historical-source registry integration, production old-deadline mapping, provider proof-import/UAT, operational audit maintenance, hostedCI and Azure/production are separate gates. Unknown SMTP outcomes remain honestly unresolved without accepted proof; this review does not assert exactly-once delivery across an ambiguous SMTP/COMMIT boundary.
