# Makefile v1 — bounded independent review

Approved: the complete byte diff removes only `clamav` from `INFRA`. All other Makefile targets and command bodies are unchanged.

- Before SHA: `9e30a0250d08b561a11da1a122b67291d0a008670bd0a7f00f87596e5f2c989a`.
- After SHA: `5f2fa678b281840da54ff29a4eb6dc910e3b06c77c901b4f0331e7bf4c40bd15`.
- Independent `make -n -f Makefile infra` exits0 and emits exactly the seven requested services: postgres, valkey, rustfs, buckets, keycloak, mailpit, migrate.
- All seven are declared in v12 Compose/dev and belong to Root's reported actual default `config --services` result. Additional profile-only administrative services remain unselected. This review did not rerun Docker Compose.
- Main Makefile still equals the pinned before bytes. The independent dry run created no `.env`; it did not execute env/up/reset, create containers, alter Git or touch the new managed worktree.

This approves the narrow Makefile correction for the proposed delivery manifest. It does not prove real startup, migration, managed-worktree integration, K3s or Azure deployment.
