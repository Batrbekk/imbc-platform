# Bounded historical Survey writer

These 107 exact transitive TypeScript inputs come from Main commit 41aed5176a997d2a9c017ff1f4d29eb52f10ce30. original-source.tar preserves every original byte; MANIFEST.json pins originals and executable copies. The sole executable transformation rebinds the bare @imbc/contracts import to the copied strict old contract index. All business logic and relative dependencies are unchanged.

Only site-survey-notice-migration.integration.test.ts imports this closure, to create actual canonical v1 Survey records under migration29 and prove additive migration30/replay compatibility. No current route, writer, DTO, storage gate or deployment imports it. It deliberately retains historical scan fields. It is not a current storage-readiness or SMTP test.
