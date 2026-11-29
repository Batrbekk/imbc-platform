# Observer invitation and session revocation

Run with the normal demo administrator and the seeded observer organisation
`Наблюдатель (демо)`. The organisation must contain the known seeded observer.
The test invites one new `qa-observer-<uuid>@auth-qa.local` account through the
administrator UI, opens its Mailpit message, verifies the immutable identity
in a read-only query against the scoped database, sets a generated password
on Keycloak, signs in through OIDC / PKCE and Mailpit OTP, then accepts the
responsibility screen. In the catalog it reads only the known synthetic
company card and verifies the restricted observer projection. It uses the
administrator's normal **Block** action and checks that both the existing
observer session and a protected catalog request now return 401.

Use an existing private demo env file and the normal local verification
Compose project, which must expose only loopback HTTP on port 8786 and
Mailpit on 8787:

```sh
PORTAL_WRITE_CASE=observer-invitation \
PORTAL_ENV_FILE=/path/to/private-demo.env \
PORTAL_RECEIPT=/private/new-observer-result.json \
node scripts/portal-qa/observer-invitation.mjs
```

Set `PORTAL_CHROME` and `PORTAL_PLAYWRIGHT_MODULE` if needed on the host.
The local catalog fixture `Portal QA synthetic North` must already be published.

For isolated staging, use only the approved loopback tunnel to web port
18080 and Mailpit port 18025. Set `PORTAL_QA_SCOPE=isolated-staging`,
`PORTAL_STAGE_PROJECT=imbc-staging-e8f1692`, and the exact
`PORTAL_STAGE_REVISION` and private `PORTAL_STAGE_RELEASE_PROOF` supplied by
the release owner. The browser defaults to `http://127.0.0.1:18080` and uses
Mailpit's `http://127.0.0.1:18025/dev-mail` base. The pre-existing
`Portal QA SYNTHETIC Alpha` staging catalog fixture must be published. The
test identifies it by its exact synthetic BIN and profile ID. It downloads
the pinned synthetic registration PDF, checks the bytes against the fixture
checksum, and verifies 401 for anonymous and blocked sessions. Text search
by company name is covered by the separate staging catalog scenario.
Coordinate a sole demo administrator login window before starting to avoid
concurrent OTP attempts. Point `PORTAL_STAGE_SSH_CONTROL` to the private
socket of the existing approved SSH tunnel. The scenario uses this
connection to verify the active release before invitation and read only
the exact invitation match before activation. No reset or resend is part
of the scenario.

The final account is kept blocked; that is also the safe, repeatable cleanup
if a later check fails. The normal audit trail remains. Failed cleanup is
reported explicitly. No action touches the original seeded observer or any
other account. The receipt contains pass flags/statuses and the synthetic
fixture UUID; passwords, tokens, email links and OTP are not recorded.
