# IMBC identity screens

React screens for IMBC sign-in, password recovery and required account actions, in the approved portal design (the prototype's sign-in screens, `design-reference/imbc-portal/js/auth.js`). Password forms submit directly to the signed action URLs supplied by the identity service. The BFF continues to use Authorization Code + PKCE; this package does not introduce a password API or store credentials.

The isolated npm package is outside the pnpm workspace. Its own `package-lock.json` makes the theme build independent of changes in the web app (`apps/web`, React + Vite) and the API.

```sh
npm ci
npm run typecheck
npm run build        # tsc + vite build, no Java needed
npm test             # pages on Keycloakify fixtures (Vitest + jsdom)
npm run dev          # preview: http://127.0.0.1:5174/?page=login.ftl&locale=ru
npm run build:theme
```

The theme build requires Java 17+ and Maven. It produces `dist_keycloak/imbc-theme.jar` for Keycloak 26+. The Dockerfile includes the required build tools:

```sh
docker build -t imbc/keycloak:dev infrastructure/keycloak/identity
```

The native migration invitation tests use the same image so they can exercise the IMBC login and email templates in a disposable realm. To run only this phase from the repository root, with Node 26 and a local Docker daemon:

```sh
docker pull postgres:18-alpine
docker pull axllent/mailpit:latest
docker build -t imbc/keycloak:migration-test-26.8.2 infrastructure/keycloak/identity
node scripts/run-api-native.mjs --phase migration_invites
```

Keycloak 26.8 requires its built-in `kc-admin-api` scope as well as the existing realm management roles for Admin REST calls. The fresh realm import assigns it only to `imbc-admin-api`. On Azure, the regular deployment runs `infrastructure/azure/sync-realm.py` before readiness and adds the missing scope to the same client in existing realms. `imbc-bff` still uses PKCE and does not receive this scope.

Set both the realm `loginTheme` and any client-level `attributes.login_theme` to `imbc`. The `imbc-bff` client's former `keycloak.v2` override must be updated. The same JAR carries the email theme `imbc` (next section); the realm `emailTheme` is `imbc` too (`KEYCLOAK_EMAIL_THEME`: `compose.azure.yaml` sets `imbc`, `compose.yaml` defaults to the stock `keycloak` for an image without this JAR; `infrastructure/azure/sync-realm.py --email-theme`, default `imbc`, sets it on an existing realm at every rollout).

## Email theme `imbc`

The email NOT-01 (the password link for registration, invitation and reset: AUTH-01) is sent by Keycloak, not by the platform. The theme `src/email` makes it arrive in the recipient's language (NOT-19: the user's `locale` attribute, Kazakh by default) and say how long the link lasts (NOT-20): `theme.properties` (`parent=base`, `locales=kk,ru,en`) and `messages/messages_{en,ru,kk}.properties`. English is the source file (LANG-02); the three files have the same keys.

- **What is in the JAR.** Keycloakify treats `src/email` as a native email theme when `src/email/theme.properties` exists (`getIsNative` in `keycloakify/src/bin/shared/buildContext.ts`). `generateResources` copies it to `theme/imbc/email/` of the same JAR as the login theme (the theme name is the `themeName` in `vite.config.ts`), and the `messages/` files are merged and re-encoded to `theme/imbc/email/messages/`. The templates (`.ftl`) are not overridden: `parent=base` uses the templates in the configured Keycloak runtime image. `npx keycloakify initialize-email-theme` is not used: it adds `@keycloakify/email-native`, a copy of the Keycloak 26.0.7 templates and messages, which would shadow those shipped with the runtime image.
- **Why a theme.** The original Keycloak 26.4 Kazakh email bundle (`resources-community/theme/base/email/messages/messages_kk.properties`) writes line breaks as `\\n\\n`, so the email shows the characters `\n\n`. A value of the IMBC theme overrides the base value of the same key; a key missing from the IMBC theme still comes from the base theme. The theme therefore covers every email the platform triggers: `executeActions` (set the password), `passwordReset` (forgotten password) and `emailVerification`. Realm-level "Realm overrides" (Localization) would win over the theme: keep them empty for these keys.
- **Texts.** A line break is `\n` in the value (one backslash; the test `apps/api/test/keycloak-email-theme.test.ts` refuses two). Keycloak formats a value with `java.text.MessageFormat`: an apostrophe is `''`; `{0}` is the link, `{3}` (`{4}` in `executeActions`) the lifetime already formatted by Keycloak ("3 days", "3 дня", "3 күн"): do not write the number of hours in a text, and do not use `{1}` (it prints minutes as a plain number). Russian units are `choice` formats because the form depends on the number. The platform name is written out in each language (`common.appName` of the web app) instead of the realm display name `{2}`, which is "IMBC Platform" in every language.
- **Check.** `pnpm --filter @imbc/api exec vitest run test/keycloak-email-theme.test.ts` (files, keys, placeholders, line breaks, realm and Compose wiring). On a running Keycloak: invite a user (the `locale` attribute decides the language) and read the email in Mailpit; the link lifetime is `actionTokenGeneratedByUserLifespan` (forgotten password) and the `lifespan` of the invitation request (72 hours).

Supported configured screens: username/password login, separate username/password steps, forgot password, password update, email verification, required-action confirmation, information/errors, expired links, logout confirmation, profile/email update, authenticator selection and OTP. Unconfigured authentication methods show an IMBC recovery screen instead of a vendor UI. The realm's user profile makes first and last name optional, so setting the password no longer stops at a profile step: the profile page is reached only through `kc_action=UPDATE_PROFILE` or when Keycloak requires it for another reason, and the theme keeps rendering it. On that page an attribute the user may not edit (the login email and username: only an IMBC administrator changes them, MAN-05) is shown as text in a record above the form and is not submitted, if Keycloak passes it at all (Keycloak 26.4 does not); editable attributes stay inputs. Native action URLs, credential identifiers and required form names are preserved.

In development only (`npm run dev`), `src/preview.ts` builds the page from Keycloakify fixtures; no preview fixtures enter the production bundle:

- `?page=<page>.ftl&locale=kk|ru|en` — the screen and the language: `login.ftl`, `login-username.ftl`, `login-password.ftl`, `login-reset-password.ftl`, `login-update-password.ftl`, `login-verify-email.ftl`, `info.ftl`, `error.ftl`, `login-page-expired.ftl`, `logout-confirm.ftl`, `login-update-profile.ftl`, `idp-review-user-profile.ftl`, `update-email.ftl`, `login-otp.ftl`, `select-authenticator.ftl`, `login-idp-link-confirm.ftl`, `login-idp-link-email.ftl`, `terms.ftl`; any other page (for example `register.ftl`) shows the IMBC recovery screen;
- `&message=error|success|warning|info` — a server message in the card;
- `&field=<key>[,<key>…]` — field errors (`username`, `password`, `password-confirm`, `totp`, `email`, `firstName`…); together with `&message=error` the fields carry the same text as the message, which is how a live Keycloak answers a wrong password: `?page=login.ftl&message=error&field=username,password`; on the profile pages (`login-update-profile.ftl`, `idp-review-user-profile.ftl`, `update-email.ftl`) `&message` without `&field` is a global message (`messagesPerField.exists('global')`), as the server reports it.

`npm test` (`test/pages.test.tsx`, Vitest with jsdom; `vitest.config.ts` leaves out the Keycloakify plugin) renders every configured page from the same fixtures in Kazakh, Russian and English and pins the contract with the identity service: one `h1` in the page's language; each form is `method="post"` to the action URL of the context (`kc.url.loginAction`, `kc.url.logoutConfirmAction`) with exactly the expected field names and the values of hidden inputs and named buttons (the table in the test); the new-password fields have `minLength` 12 and `autocomplete="new-password"`, the sign-in fields `username` / `current-password`; the page message follows the `displayMessage` rule of the stock Keycloak 26 template of each page (for example, on `login.ftl` it is not shown when `username`/`password` carry the error, and the shared error is printed once, under the e-mail field, with both inputs `aria-invalid`), an error appears once with `role="alert"` (through `kcSanitize`), another message with `role="status"`, and no `role="alert"`/`role="status"` element is ever empty; a page the theme does not configure shows the recovery card. CI runs `npm ci`, `npm run typecheck` and `npm test` in this directory.

Kazakh server messages come from the native Keycloak 26.4.0 community bundle (Apache-2.0): https://github.com/keycloak/keycloak/blob/26.4.0/themes/src/main/resources-community/theme/base/login/messages/messages_kk.properties. Keycloakify supplies compatible message keys under MIT. The IMBC interface has dedicated Kazakh, Russian and English copy.

## Same look as the web app

- **Screens.** The pages are the prototype's sign-in screens (`js/auth.js`: `show`, `languageControl`, `header`, `field`, `primary`, `footerLink`, `back`, `details`, `strength`, the handlers of `bindScreen`) in React, as the web app ported them (`apps/web/src/portal/auth/*`). The theme is a separate package with its own Docker build context, so it repeats those parts instead of importing them: `src/login/frame.tsx` (frame and language menu), `src/login/parts.tsx` (card, field, buttons, links, messages), `src/login/password.tsx` (password field with the show button and the strength indicator), `src/login/pages-forms.tsx`, `src/login/pages-profile.tsx` and `src/login/pages-notices.tsx` (the screens), `src/login/KcPage.tsx` (one `case` per page of the identity service).
  - `login.ftl` / `login-username.ftl` / `login-password.ftl` — the prototype's `login`: e-mail, password with the show button and «Forgot password?», the button, then `.auth-entry-links` with the manufacturer registration link. The prototype's invitation link and role cards are not used (invitations arrive by e-mail).
  - `login-reset-password.ftl` — `reset`; `login-update-password.ftl` — the form of `invite` (password with `.auth-strength`, confirmation) with the IMBC password rule (at least 12 characters, realm policy `length(12)`), not the prototype's 8; `login-verify-email.ftl` and a successful `info.ftl` — the `reset` state after sending (`.auth-success-icon`); the profile pages show read-only attributes as the `details` record of `invite` and editable ones as fields (a list of options is a native `select.form-input`); every other page — the same card.
  - The language menu has the prototype's markup, but each language is a link `a.shell-menu-option` to the identity service's own address for that language (`kc.locale.supported[].url`), the current one marked `aria-current="page"`; the page still writes the `NEXT_LOCALE` cookie of the web app.
- **Frame.** `AuthFrame` in `src/login/frame.tsx` renders the same DOM as the web app's `AuthFrame` (`apps/web/src/portal/auth/auth-frame.tsx`): `main#main-content > section#auth-screen > .auth-bar` with the brand mark and «IMBC», the language menu, and `.auth-content`; it sets `body[data-auth]`. Change the markup in both places: `apps/web/test/auth-frame-parity.test.ts` compares the two frames and the shared texts.
- **Styles.** `src/portal/` holds byte-for-byte copies of the web app's `apps/web/src/portal/` files (`styles/{utilities,tokens,components,mobile,auth}.css`, every file of `fonts/`, `assets/brand.svg`); `src/portal/portal.css` imports them in the prototype's order, `src/main.tsx` imports `portal.css`. There is no Tailwind, shadcn/ui, lucide or Inter package here: the only utility classes are the prototype's precompiled `utilities.css`, so every class in `src/login/*.tsx` must exist in the copied CSS, and icons are Phosphor (`<i class="ph ph-<name>">`). Refresh the copies from the repository root after the web app's copies change:

  ```sh
  for f in utilities tokens components mobile auth; do cp -p apps/web/src/portal/styles/$f.css infrastructure/keycloak/identity/src/portal/styles/; done; cp -p apps/web/src/portal/fonts/* infrastructure/keycloak/identity/src/portal/fonts/; cp -p apps/web/src/portal/assets/brand.svg infrastructure/keycloak/identity/src/portal/assets/
  ```

  `node --test scripts/identity-theme-styles.test.mjs` checks the copies, the import order, the removed dependencies, that every `className` literal in `src/login/*.tsx` names a class of the copied CSS and every `<Icon name>` an existing Phosphor icon, and that server HTML goes only through `kcSanitize`. Overrides of the web app (`apps/web/src/portal/overrides.css`) are not copied.
- **Texts.** `src/login/translations.ts` holds the theme's strings in Kazakh, Russian and English. Where a screen coincides with the prototype's, the string is the prototype's (`portal.auth.*` of `apps/web/messages/{kk,ru,en}.json`); the password rule and the other screens are the theme's own. Change shared strings in both places.
- **Tab icon.** The theme's pages are served from the web app's origin, so they use the web app's icon `/favicon.png` (`apps/web/public/favicon.png`). The link is added at runtime in `src/main.tsx`: the Keycloakify build rewrites root-absolute links of `index.html` to the theme's resource path, where the file does not exist. The icon is temporary until IMBC supplies a square mark: the whole logo, scaled to 240 px wide and centred on a 256×256 square in the plate colour (`#051531`). Regenerate it from the repository root with ImageMagick 7:

  ```sh
  magick apps/web/src/assets/imbc-logo.png -resize 240x -background '#051531' -gravity center -extent 256x256 -alpha remove -alpha off -strip apps/web/public/favicon.png
  ```
