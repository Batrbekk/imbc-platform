# Astra: staff LPS v4 lifecycle recheck

16 November 2026. **Approved within the staff LPS React authority/recovery boundary.** The previously reported StrictMode loading P2 is closed on this exact source; no new actionable finding. Prior withheld v1/v2/v3 snapshots and reports remain historical evidence.

Only runtime delta is `apps/web/src/features/lps/authority-boundary.tsx`: lifetime/cache subscription moves from passive `useEffect` to `useLayoutEffect`. StrictMode restores the visit before descendant query passive effects restart. Cleanup still retires the revision, aborts recovery, cancels queries and unsubscribes. Current identity, terminal refusal, raw-Me preflight, pre-cache counters and late-response guards are otherwise unchanged. No role, policy, backend, contract, AppShell or shared-session changes occur here.

Independent own snapshot `/tmp/imbc-astra-lps-authority-v4-recheck-20261116` reproduced **89/89 PASS** across the nine scoped files. The exact prior causal10 file `fe2f8961…` now passes: both entry/company pages load under root StrictMode with real AbortSignal-aware transport and immediate abort-ignoring transport; the first Retry restores the hidden dirty editor. URL-query cancellation, legitimate changed actor and late rejected recovery remain correct. Four additional owner controls cover same-actor new visits and synchronous A→B→A under StrictMode. Original authority, nested details, dirty503, terminal refusal and mutation/recovery checks pass together.

Web types/lint/build and own contracts dependency build exit0. All968 own/source inputs, original parent966 inputs and14 owner artifacts reverified with zero drift. No new PG, CUA, HTTP stand, providers or old absolute-output harness was used. Whole752 remains verified owner evidence, not a claimed independent rerun.

This closes the staff UI lifecycle correction only. Human-approved operator7 sorting, terminal-memory and mobile fixes remain separate. Shared Me v2 was independently reviewed in its own stand; it is not part of this source. Final assembled application/browser, real identity/provider and production acceptance are still separate gates. No Main runtime/SQL/Git promotion was performed.

Pins:

- Incremental owner3: `8ab2c145f0d03dadf37570eb4c013d7b4c99edc0088b53991d2d899cc359e730`.
- Source968: `10e7d518a1227e42658db0f427144c82f9b1fa25452ab14b6a9b219a561ccae7`.
- Runtime: `2780257cfdd81d92f246385b091b22a567ab4f7d92607bfcec47dcb2156b3837`.
- Own `REVIEW-INPUTS.json`: `34aea7c26d3b304283a361c9f44f04a5b1d48ec871893de311636c532d1fd196`.
- Own `REVIEW-RESULT.json`: `7b7da4d354f39207f9abd9b776450b9b99eb68fb7a717493f65583e5cf9a3f0b`.
