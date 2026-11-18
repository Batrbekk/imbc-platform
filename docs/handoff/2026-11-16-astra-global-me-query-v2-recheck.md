# Astra: shared Me query v2 recheck

16 November 2026. **Approved for the bounded shared-query ordering correction.** The prior commit/error-gap P2 is closed on this exact source. Original Source2/operator28 and the withheld report remain unchanged; operator-specific findings remain open.

`session.ts` now checks completion identity, query lifetime, generation, signal and data/error counters in public `structuralSharing`, synchronously before Query success/error dispatch. The private transport-failure value is rejected before caching. Current errors remain the original `ApiError`; obsolete completion cannot restore old identity, gates, status or timestamps. Review included the installed Query implementation and its cancellation path; no library patch or post-hoc state restoration was used. `useLogout` bytes remain identical.

Independent copied stand `/tmp/imbc-astra-global-me-v2-recheck-20261116`: **82 targeted PASS** (owner45, exact prior Astra26, new Astra11), plus **75 adjacent auth/AppShell/query-client PASS**. Types, lint, web build and own contracts dependency build exit0. Original965 inputs and16 owner artifacts verified with zero drift. No PG, CUA or providers were opened; all test output stayed in the own namespace.

The exact prior6 success-gap,9 error-gap and11 lifecycle controls pass. New cases cover cold401/403/503, both `refetch` error modes, genuine successful recovery, MFA/responsibility changes at the commit gap, synchronous A→B→A counters/timestamps/event stream and `fetchQuery` public outcomes. No private carrier reaches cache or caller. If an error has already committed before a newer Me publication, returning that original error is valid; cancellation is required for a superseded unfinished outcome. Both paths preserve the newer cache.

Two reviewer test corrections are retained as evidence: first79/80 counted a legitimate intermediate B event after the final A boundary; second81/82 demanded cancellation even when the original error had already committed before B. The final tests observe the correct ordering boundaries and retain exact cache/error/counter assertions. No production source changed to satisfy them.

This approves the shared primitive, not all page-level authority protocols. Staff LPS lifecycle, operator terminal-memory/sorting/mobile corrections and final combined application/browser/provider acceptance remain separate. Owner777 whole-web evidence is preserved, not independently rerun here. No Main promotion, deployment or production claim.

Pins:

- Owner3 `23e691365e15ad8ba4d5f0c1d0eb85b06a1ab625f0e1e78fd8b95345e607e875`; runtime `8982feaada790f3a3a6603042975cf5e0766fd2967ddd64efc1b59607ca540e2`.
- Own `REVIEW-INPUTS.json`: `b3aea65192621d31c663b7c8c733c23c0918f0a4ad13802df5d4dd4209a45b90`.
- Own `REVIEW-RESULT.json`: `bd6b517294d8c3e711af7b99615ee6302b7b1775c504bb3808860afefe08d7e2`.
- New11 test: `bdb88703d88b95fc3f33e048c35bfcc7c8310769c6ef9b276a6e421b552408e3`.
