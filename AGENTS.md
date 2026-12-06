# IMBC development

- Owner decision 06.12.2026: every cabinet screen and flow follows the designer's approved prototype (approved 28.11.2026; copy outside Git at `~/Downloads/imbc-portal/`, its own HTML/CSS/JS component set: `js/ui.js`, `styles/components.css`, rules in `ux-patterns.md`). Reuse its components, already ported to `apps/web/src/portal/ui/*` and `apps/web/src/portal/styles/*`; do not draw new ones. The prototype does not use shadcn/ui, so new portal UI does not use shadcn/ui either. Existing shadcn/ui pieces on portal screens are replaced by the prototype's component when that screen is touched. Departures of the design from the specification are logged with the requirement ID (`docs/analyst/2026-11-28/delta-v1.4.md`).
- Exception: the authentication screens (sign-in, code, password set and reset, registration, the identity theme) stay as they are; on 06.12.2026 only the registration fields changed.
- All visible authentication screens belong to IMBC and use the same approved portal design on the prototype's styles (the identity service's pages in `infrastructure/keycloak/identity` carry copies of `apps/web/src/portal/` styles). Do not expose the stock identity-provider interface. Keep password verification and the OIDC Authorization Code + PKCE flow in the identity service and BFF.
- Read `apps/web/AGENTS.md` before changing web code.
- Preserve Kazakh, Russian and English translations for every user-facing state.
- Azure deployment uses both `compose.yaml` and `compose.azure.yaml`. Do not use `compose.dev.yaml` on the server.
- Keep all credentials out of Git and tool output. Server `.env*` files are generated and preserved separately.
- Use `.local` recipients for automated email tests. They are captured in Mailpit; real recipients are relayed externally and require explicit user authorization. The temporary Azure-managed sender has a small shared sending quota.
- Continue implementation by the acceptance steps in `docs/development-roadmap.md`.
