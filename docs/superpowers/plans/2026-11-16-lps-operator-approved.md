# LPS-09 approved operator projection

Source: Abay `AZhunis/imbc-prototype@073fe16c097293c17474002438a35b0e6116c1f1`, specification LPS-01–09, OPR-39–43, section 4. Human agreement is recorded in Main `docs/handoff/2026-11-16-lps-operator-design-agreement.md`: “Утвердить 7 полей”. Immutable proposalV2 remains historical evidence, not a new permission request.

This isolated proposal starts from exact frozen Source14/960 (`OWNED-MANIFEST.json` SHA b1be175f6cfed110762dd6bcf5758dfed80bc67b185f78cfeea89bfee1091613). It does not replace Root's independently corrected staff authority pages. Root merges only named deltas.

## Boundary and fields

Operator-only `GET /v1/lps/operator/entries`, `GET /entries/:id`, `GET /dashboard`; UI `/lps/operator` and operator navigation href. The staff `/lps` page and full server endpoints remain staff-only. All three staff roles retain the existing complete CRUD; manufacturer/observer have no LPS access. No manufacturer profile, visibility, assignment, NDA or verification gate applies to G.

The public row contains a stable entry ID and exactly seven business fields: company `{id,name}`, scopeDescription, status `{id,code,names}`, deduplicated commodityGroups, deduplicated known regions, original plannedLaunch, business lastUpdatedOn. Company/reference IDs are allowed technical identities, not extra business columns. OPR-42 counts unique company entities; same-name companies remain distinct. No company lookup endpoint exposes staff detail.

Omit countries, commodity types, cities, contacts/methods, source programme/type, comments, finance, jobs, rowNumber, author, audit and technical times. Strict DTOs and queries reject extra keys. No editing/export/import/notes/change-request actions exist.

## Matching and counts

Search only company.name and scope_description, with escaped substring syntax. Status/group/region alternatives use OR; dimensions and inclusive business-date bounds use AND. Unknown groups/regions mean no resolved group/known region. A city-only row cannot create an Unknown region alongside known regions. Group and region sets are deduplicated independently of hidden child IDs/order/cities/type detail.

SQL filters and pages entry IDs before batched projection. Dictionary shared lock precedes LPS shared lock, after persisted actor/org locking. Every route checks current active role=operator, org type=operator, exact session org/role/type and persisted G policy in the transaction. No generic UUID lookup or cached role proof authorizes reads.

List and dashboard use the same matched entry set. Filtered breakdowns include only matching selected values within their own dimension (unfiltered controls retain all allowed values), so replacing the clicked dimension and retaining others yields exactly its bucket count, including B-only/R2-only rows. Status totals reconcile; a matching entry counts once per known group/region bucket. Company totals count distinct company IDs, not names or summed buckets. Defined dictionary sort_order, locale fallback label, code and stable reference ID drive order internally and consistently; sort_order is not returned. This is permitted reference ordering under DBML/OPR-41, not a hidden LPS business fact. No hidden city/contact/type or child ordering is used. Seven typed sorts break ties by entry ID. Planned timing uses known year/quarter/range bounds; TBD/null follow known timing in both directions.

Invariance fixes all seven allowed values and their allowed entity/reference identities. Hidden-only changes cannot alter response JSON, ordering, total, facet counts or ETag. Reassigning an entry to a different company ID is a permitted company-field change even when names are equal.

## UI and authority

Separate operator components consume only compact DTOs. URL filters, typed sort/paging and dashboard drilldowns retain other dimensions. An always-visible removable active-filter summary remains outside the collapsed panel. Filters use the compact dashboard's allowed facets, without dictionary/company/profile APIs. A compact table shows seven business columns plus Details; company/scope stay identifiable on horizontal scroll. Details show full allowed values only, with Base UI keyboard dismissal/focus return.

Identity scope includes UID/org/type/role and a unique page lifetime; G query caches have gcTime0 so re-entry cannot reuse a prior lifetime after a403. Any observed Me success uses a new proof epoch and fresh server G read before cached data reappears, including a late MeA after MeB. During Me fetch/error and terminal data401/403/404, private G values are hidden. The page has no mutation/preflight/Me cache-write code. Me200 alone cannot restore an old G response after authority loss. Reload obtains current identity and G scope. This read-only page retains no dirty business draft and writes no browser storage.

All new visible states are EN/RU/KK and use existing Base UI base-nova primitives. Dates/counts use useFormat. Official Base UI registry URLs for table/dialog/select and examples were inspected. Staff authority v3, other modules, files, SQL/journal/grants and Main remain unchanged.

## Acceptance boundaries

Native new tests require exclusively 127.0.0.1:55434/imbc_auth_test and refuse reset with existing connected pools. Current 38 actual PostgreSQL/HTTP controls cover all six roles, policy/role/org/type revocation, real actor lock wait, hidden-only invariance, typed timing/paging and shared-company counts. Preserve first33/1 failure: changing the fixture operator organization to a second IMBC organization violated the unique-IMBC constraint; it was corrected to observer type without weakening the runtime check.

The new UI controls include the actual StrictMode application root cold-load with AbortSignal-aware auth transport, URL filter changes during a pending G request, mounted router, fresh-scope/503, leave/re-entry after403, visible closed-panel active filters and actual-fetch late-Me ordering. All four operator read query functions pass TanStack AbortSignal through the typed API reader; cancelled old-filter requests cannot replace a new response or become an authority-error latch. The first abort control is preserved as 1PASS/1FAIL: StrictMode loaded correctly, while the pending-filter request lacked an AbortSignal. The narrow fix added signal plumbing, with no blanket AbortError handler. Shared Source2 is an explicit frozen dependency (20globalMe/726wholeweb); the unchanged-reader global-me-before.json failure is preserved. Final operator composition must pass its own gates. Original first13/4 UI result is retained; failures were multiline matcher and auth retry namespace in tests. Browser acceptance is an isolated real Nest/PG/app-role stand with bounded local auth fixture. It does not prove production OIDC/MFA, the future Root no-scan/Notes/AGAR composition, external systems, imports or deployment.

## Corrected operator v2 (isolated from original28)

The original28 and its native38/browser35 artifacts remain immutable. Corrections use the exact accepted sharedMev2 (runtime8982), one retained-refusal memory, and dictionary-native ordering. Reference cell sets and dashboard buckets now use an internal SQL row_number within each referenced dictionary, ordered by the identical native PostgreSQL sort_order / locale-fallback label / code / ID key used by SQL list sorting. The internal rank is never public. Full partitions make batching1000 consistent; unrelated hidden LPS edits cannot affect relative order or public DTOs. The en_US.utf8 causal a/B tie was reproduced as0PASS/3FAIL, corrected native41 includes all original38 and these3.

Actual terminal cache events are retained across background403/404→503 or ordinary success. Explicit Reload requires a genuine fresh Me from the installed shared reader plus successful relevant list/dashboard, unfiltered facets and any retained failed detail. Probes are not cached, and identity/counters/epoch/lifetime/intent/refusal-generation checks run before clearing. Me200/list200 alone cannot clear a failed detail. New query keys are empty after successful recovery. Ordinary503 without observed refusal stays an ordinary retry flow. Late newactor/URLchange/probe completion cannot release the barrier; signal cancellation is scoped, not a blanket AbortError handler.

On390px full horizontal scroll, the original Details button center was obscured by sticky scope. The corrected existing Button is right-aligned with a32px Eye onmobile, full accessible aria-label and unchanged desktoptext. Keyboard dismissal/focus return and all seven fields remain. The prior failed pointer geometry/screenshot is preserved; actual corrected pointer/browser evidence follows the code freeze.

Original terminal tests were1PASS/2FAIL. New111 targeted includes the exact reviewer3,5 additional batching/retained-detail/facets/actor/URL recovery controls, Source22, shared45 and shell36. Two previous tests assumed permanent detail403 could be bypassed byMe/list200; they now require that same detail's actual200 while retaining their privacy/fresh-reload assertions. No new field or approval workflow is introduced.
