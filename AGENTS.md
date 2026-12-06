# IMBC development

- Build product interfaces with shadcn/ui components on Base UI, preset `base-nova`. Use the official shadcn MCP registry tools to inspect components and examples before adding new UI. Preserve existing components rather than overwriting them blindly.
- The look of the portal screens is set by the prototype's CSS in `apps/web/src/portal/`; markup is ported from `design-reference/` (the design approved on 28.11.2026, kept outside Git), and shadcn/ui through the MCP registry supplies the behaviour of interactive parts. Where the shadcn style differs from the prototype, the prototype wins. Departures of the design from spec v1.4 are in `docs/analyst/2026-11-28/delta-v1.4.md`.
- All visible authentication screens belong to IMBC and use the same approved portal design on the prototype's styles (the identity service's pages in `infrastructure/keycloak/identity` carry copies of `apps/web/src/portal/` styles). Do not expose the stock identity-provider interface. Keep password verification and the OIDC Authorization Code + PKCE flow in the identity service and BFF.
- Read `apps/web/AGENTS.md` before changing web code.
- Preserve Kazakh, Russian and English translations for every user-facing state.
- Azure deployment uses both `compose.yaml` and `compose.azure.yaml`. Do not use `compose.dev.yaml` on the server.
- Keep all credentials out of Git and tool output. Server `.env*` files are generated and preserved separately.
- Use `.local` recipients for automated email tests. They are captured in Mailpit; real recipients are relayed externally and require explicit user authorization. The temporary Azure-managed sender has a small shared sending quota.
- Continue implementation by the acceptance steps in `docs/development-roadmap.md`.
