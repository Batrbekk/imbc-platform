# IMBC web (`apps/web`, package `@imbc/web`)

## Stack

- React 19 + TypeScript single-page application built with Vite (specification 11.1). There is no server rendering: sessions, OIDC and rights live in the NestJS BFF (`apps/api`), and the browser talks only to `/api` and `/kc` on its own origin.
- The BFF client `src/lib/api.ts` sends every request with `cache: "no-store"`, and the API answers every request with `Cache-Control: no-store`, so the browser never draws application data from its HTTP cache, also after sign-out and Back (NFR-11).
- React Router 8 data router; nuqs (React Router v8 adapter) for state in the address; use-intl for translations; TanStack Query for server data; Tailwind CSS 4.
- shadcn/ui on Base UI (`@base-ui/react`), preset `base-nova`. IMBC colours are CSS variables in `src/index.css` on top of the preset.
- Vitest + jsdom + Testing Library. Run `pnpm --filter @imbc/web test`; `pnpm --filter @imbc/web dev` serves on `:3000`.
- In Docker the static `dist/` is served by nginx (`infrastructure/docker/web.Dockerfile`, `infrastructure/nginx/web.conf`) as `web:3000`, without root.

## Portal screens

- The look of the portal screens is set by the prototype's CSS in `src/portal/`; markup is ported from `design-reference/` at the worktree root (approved design, 28.11.2026, never committed), keeping elements, order, class names, `aria-*` and `id` as in the prototype's function. shadcn/ui through the MCP registry supplies the behaviour and accessibility of interactive parts (dialog, menu, select, tabs, popover, tooltip, sheet, date field); where its default style differs from the prototype, the prototype wins. Do not edit the prototype's CSS and fonts: put overrides in `src/portal/overrides.css` with a reason.

- **Owner decision 06.12.2026:** flow, logic and wording of every cabinet screen follow the prototype one to one (screens, blocks and order, steps and outcomes of actions, texts in three languages). shadcn/ui stays; adapt its look to the prototype. Do not invent blocks, steps or texts the prototype does not have; do not drop ones it has. Compare with the same prototype screen before and after the change.

## UI consistency contract (designer packs 1–2, 06.12.2026) — read before any UI change

The designer judges every screen against one set of patterns. Reuse the shared piece listed here; do not build a local variant, a new spacing or a new colour. If the shared piece cannot do what a card asks, change the shared piece (and every screen that uses it), never fork it. Sources: the designer's `pattern-registry.md`, `roles-matrix.md`, the prototype `AGENTS.md` (copies in `~/IMBC-handoff/qa-2026-12-02/zip/reference/`), and the form layout rules below. The Operator cabinet is the visual reference for all roles.

**Shared pieces (`src/portal/ui/`)**

| Need | Use | Rule |
| --- | --- | --- |
| Filter / facet / value list in a popup | `PopoverPanel` (`popover.tsx`) via `Filter`, `FacetPanel`, `Choice`/`ChoicePanel`, `SearchCombobox` | One positioning engine for all popups (SYS-01): measure the trigger against the viewport **and** the scrolling container; the pinned dialog footer (ActionFooter) is a boundary; flip up when there is no room below; shift inside horizontally; cap height to the free space with an inner scroll; re-measure on resize, scroll and content change; close when the trigger leaves the view. Only one popup is open at a time: pressing another trigger closes the open one **and** opens the pressed one in the same click (a popup must never swallow the click aimed at a neighbouring trigger it covers). Escape returns focus to the trigger. The footer of a popup («Сбросить / Готово», «Назад / Далее») never scrolls with the options; the last option is always reachable; changing a page resets the list scroll to 0. |
| Value choice in a form | 2–4 visible options → RadioGroup; 5–15 → `Choice` (Select in a popover); long dictionaries (regions 20+, KPVED, countries, companies) → `SearchCombobox` with search | Multiple choice → checkboxes. An empty result removes the listbox entirely (no 8 px strip) and shows one localized «Ничего не найдено» (SYS-02); loading, error and no-match are distinct states. |
| Row actions | `RowMenu` / `row-menu-button.tsx` | Last column «Действия / Әрекеттер / Actions», right-aligned, 16 px inner padding, Ghost button with Phosphor DotsThree and an accessible name — even for a single action. One way to open details per row (no duplicate link + button). |
| Tables | `DataTable` | Headers left-aligned; sortable header toggles direction on repeated press; tabular digits for values, dates and IDs; status badge on one line. ≤768 px → `mobile-cards.tsx`, no visible table and no page-level horizontal scroll at 390/360 px; tap targets ≥ 44×44 px. |
| Pagination | `Pagination` | Hidden when total = 0 (show the empty state instead); no false «next» with one result; compact «На странице: 20» with 10/20/50/100 where the list supports it; the chosen size survives F5 and navigation; any change of conditions returns to page 1 (SYS-05). Owner clarification for «Компании LPS» (DES-20.2, 10.12.2026): changing only the page size keeps the displayed page number, or the last available page if there are now fewer pages. A new search still starts on page 1. |
| List toolbar | search + filters + one global «Сбросить» + sort + view toggle | Reserve room for «Сбросить» before it appears; at 1280 px a whole control wraps, controls never overlap (check with `elementFromPoint`); one global reset, a cross only on an individual chip. |
| Empty / error states | `EmptyState`, `EmptyFiltered`, `ErrorState` | A semantic Phosphor icon of the section, title, one sentence, one action. Never the generic «mountain/photo» icon. |
| Toasts | `ToastStack` (`toast.tsx`) | Bottom-right, pause on hover; the container is `pointer-events: none`, only the toast itself takes clicks; it must not cover active pagination (SYS-03). |
| Dialogs and side panels | `Panel` (`panel.tsx`) | Simple dialogs use the standard Dialog width and one footer (secondary «Отмена» left of the primary action); confirmation of loss of a draft is a real button, not a text link. Forms that change data are desktop-only where the roles matrix says so; phones get read-only views. |
| Forms | `FormGrid`, `FormGridFull`, `NumberInput`, `Field` | Layout rules below. Visible label on every control, one required marker `*`, the exact error under the field (`aria-invalid` + `aria-describedby`), focus moves to the first invalid field on submit; valid values in other fields are never cleared by an error. Empty entities (contact, site, product, equipment, help article, news) cannot be saved — block on the client **and** reject on the server. A rejected attempt creates nothing (no server draft). Re-check every form after save + F5 (SYS-06). |
| File viewing and picking | the shared file viewer and upload control | One localized «Выбрать файл» trigger and one selected-file state (never the native «Файл не выбран» next to a chosen file); separate uploading / ready / error states. PDF/PNG open in the viewer after F5 in Chromium and Safari; a temporary 503 shows the reason and «Повторить» inside the viewer; STR/KTRE and forecast PDFs are view-only (no download, no print); the page bar of a multi-page PDF sits inside the viewer above any pinned footer (SYS-04). |

**Form layout (designer, 02.12.2026).** Field width follows the expected content; related short fields share a row — three columns (`repeat(3, 1fr)`) for three short numbers (area / workshops / load %; managers / engineers / workers), two columns for pairs (phone + email, name + position, TN VED + KPVED, start + end date, stage + potential, valid-until + certificate number); full width for multiselects, addresses, long names, textareas and upload zones. A section with only a few narrow fields gets a sensible `max-width` instead of 600 px stretched inputs. Number inputs hide spinners, ignore the mouse wheel and show the unit as a suffix. Two-line labels must not shift neighbours (align the control row). ≤768 px: every row collapses to one column.

**Data on screen (SYS-07).** Every KPI, table, legend and chip names its scope (period, filter, denominator, rounding) and they agree with each other; when they differ, the screen says why. After a confirmed write the affected counters and lists refresh. Stable reference keys, their translations and editor hints are separate things: never show a key (`tier_3`, `in_implementation`) or an editor hint («Другой (укажите название)») as data. One meaning → one label everywhere (e.g. one AGAR status wording across subscriptions, AGAR/CDP and filters); different meanings keep different labels. Audit views use the role's allowed projection and human-readable field names and objects.

**Background refresh.** A hidden or unfocused window does not refetch or re-render the main content (`refetchOnWindowFocus`/interval off for page data); only the notification counter may refresh quietly.

**Focus.** Keep a visible keyboard focus ring (`:focus-visible`); no outline after a mouse click (`:focus:not(:focus-visible) { outline: none }`), including the SVG map.

**Widths and grids (owner, 06.12.2026: «переиспользуй компоненты правильно по ширине, гриды правильно используй, чтобы по мелочам не обращаться»).** Before a screen is handed in, every one of these holds at 1440, 1280, 390 and 360 px:
- Forms use `FormGrid` with the column count from the Form layout rule. No hand-made `grid`, `flex` or fixed `w-[…px]` for field rows, and no input stretched across a wide card when its content is short (code, date, phone, number, percent).
- Cards, KPI rows and dashboards use the same grid as the matching prototype screen: equal columns, the same gap, collapsing to fewer columns at smaller widths. No lone card on a second row, and no uneven heights in one row.
- A popover or list is the width of its trigger (anchor width) unless the prototype shows it wider. It never leaves the viewport or the dialog.
- Filter buttons and choices are as wide as their label. A toolbar wraps by whole controls (`ListToolbar`).
- Dialogs use the prototype's size for that kind of window. Content never scrolls sideways, and the footer stays on one line.
- Tables keep column widths from the content: identifiers, dates and numbers are narrow, names are wide. «Действия» sits on the right, and text wraps instead of being cut.
- Nothing overflows: no horizontal scroll of the page, and no text or control cut by its container. Check with `document.documentElement.scrollWidth <= innerWidth` and an `elementFromPoint` probe on each control, not by eye only.
- A fix to a width or grid goes into the shared piece (`FormGrid`, `ListToolbar`, the popover, the dialog size), never into one screen.

**Verification for every UI card.** 1440×900, 1280×800, 390×844 and 360×800 where widths apply; RU, KK and EN; mouse and keyboard; F5 after writes; screenshots from a real browser, not only tests. Look at the shadcn MCP registry examples before adding markup.

<a id="visual-parity"></a>

**Как сверять вёрстку с эталоном Руси (все кабинеты, 10.12.2026).**

- Для правки использовать существующие компоненты проекта: карточку, строку файла, сетку, поле выбора, плашку. Новое поведение сначала подключать к ним, не рисовать их копии.
- В карточке задачи указать источник: пункт Excel и соответствующий HTML/экран. Согласованная правка меняет только указанную часть старого прототипа. Скрин из QA-отчёта с описанием дефекта — пример ошибки, а не образец результата.
- Открыть эталон и сборку в браузере с одной ролью, языком, шириной окна, масштабом и сопоставимыми данными. Снять одну и ту же область, включая низ секции и открытый элемент, если он затронут. Для демо обязательна также ширина **1152 CSS px**. При изменении общего компонента проверить места его использования, где отличается компоновка, и затронутые режимы: редактирование, только просмотр, сохранённое решение.
- Сверить границы и порядок карточек, колонки и переносы, отступы и выравнивание, шрифт, размеры полей, размещение действий. Одинаковый компонент использует одни стили; различия между ролями и ширинами допустимы только там, где их предусматривает соответствующий эталон. Пара скринов одной вкладки не подтверждает остальные.
- Пример DES-16, проверка СМЭ: решение по разделу находится в шапке; решение по документу, сертификату или вложению — у соответствующего объекта, в той же карточке или строке. В «Персонале» оргструктура и резюме остаются различимы даже при одинаковых именах PDF; в «Документах» решение по уставу видно у устава. Список полей «Выберите решение» после всех карточек на фоне страницы — дефект вёрстки.

## Routes

- All routes are in `src/router.tsx`. Keep the existing addresses: `/`, `/login`, `/register`, `/auth/verify`, `/auth/responsibility`, `/catalog`, `/companies/:profileId`, `/dashboard`, `/reviews`, `/admin/accounts`, `/references`, `/account`, `/profile`. BFF redirects point at them.
- Application pages and the `AppShell` layout are `lazy` routes (one chunk each); the root route has `ErrorBoundary` (`src/routes/route-error.tsx`, one guarded reload on a failed chunk) and `HydrateFallback`. `"*"` stays last.
- Each page renders one `PageTitle` (`src/components/app/page-title.tsx`). It sets `document.title` in a layout effect, which updates the single `<title>` of `index.html`, and resets it to the platform name on unmount; do not render `<title>` elements, React 19 would hoist a second one into `<head>`.
- The root route (`src/routes/root.tsx`) has a visually hidden `aria-live="polite"` region (`RouteAnnouncer`) that reads the new `document.title` to screen readers after the path changes; it is silent on the first render and on query-string changes. Give every page a meaningful `PageTitle`: that is what gets announced.
- A tab restored from the back/forward cache reloads (`src/lib/bfcache.ts`, registered in `src/main.tsx`), so the session is checked again after sign-out and Back (NFR-11).
- Links to `/api/*` and `/kc/*` are plain `<a href>` or `leaveApp()` from `src/lib/leave-app.ts` — never React Router `Link` or `navigate`: the BFF and Keycloak serve them, not the SPA.

## Base UI rules (differences from Radix)

1. `asChild` becomes `render`: `<PopoverTrigger render={<Button variant="outline" />}>…</PopoverTrigger>`; the same for `DropdownMenuTrigger`, `TooltipTrigger`, `SheetTrigger`, `DialogClose`, `SidebarMenuButton`, `Badge`.
2. A link styled as a button stays a link: `<a className={cn(buttonVariants({ variant, size }))} href={url}>` or `<Link className={cn(buttonVariants({ variant, size }))} to="/…">`; `buttonVariants` is a bare `cva` without class merging, so without `cn` an `outline` link keeps both `border-transparent` and `border-border` and shows no border (`Button` runs its classes through `cn`). Do not use `Button render={<a />}` for links: Base UI gives it `role="button"` and button keyboard behaviour. In tests find such elements with `getByRole("link")`. `Button render` is for real buttons and triggers.
3. `Select` needs `items` (an array of `{ value, label }`) on the root, otherwise `SelectValue` shows the raw value; the placeholder is an item with `value: null`; position with `alignItemWithTrigger`; `onValueChange(value, eventDetails)` may pass `null`.
4. `Checkbox.onCheckedChange(checked: boolean, eventDetails)`; `DropdownMenuRadioGroup.onValueChange(value, eventDetails)` gives `unknown` — check it before use.
5. `TooltipProvider` is not built into `Tooltip` or `Sidebar`: the app is wrapped in it once (`src/components/app/providers.tsx`).

## Components

- Add shadcn/ui components only with the CLI, from this directory: `pnpm dlx shadcn@4.23.0 add <name>`. That is the version locked in `pnpm-lock.yaml` (`package.json` has the range `^4.23.0`); the style `base-nova` comes from `components.json`. Do not write components from memory.
- You can inspect components first with the shadcn MCP tools (`.mcp.json` points here). The MCP server is started with `shadcn@latest` because it only reads the registry; files are added with the pinned CLI so that generated code stays reproducible.
- If the generated sidebar is ever restored, expose its mobile Sheet title and description as translated props (formerly `mobileTitle` and `mobileDescription`). The current portal shell supplies its own navigation.

## Translations and language

- Texts live in `messages/{en,kk,ru}.json`. English is the source file; the three files have the same keys (a test checks this). Every new text is added in all three languages at once.
- Dates and numbers go through `useFormat` from `src/i18n/format.ts` (`date`, `dateTime`, `number`), never `useFormatter`, `Intl` or `toLocale*String` directly (ESLint enforces it). Chrome has no ICU data for `kk` and silently falls back to the root pattern (`2026 M10 15`, `1,234,567.5`), so Kazakh is formatted there without locale data: `dd.MM.yyyy`, `dd.MM.yyyy, HH:mm`, a no-break space between digit groups and a comma before decimals. Russian and English go through use-intl. The time zone is `TIME_ZONE` (`Asia/Almaty`), also set on `IntlProvider` (`src/i18n/provider.tsx`).
- Messages do not format numbers or dates themselves: no `#`, `{x, number}`, `{x, date}` or `{x, time}` (a test checks this). Pass the plural count and a ready string, e.g. `t("found", { count, total: format.number(count) })` with `{count, plural, other {{total} …}}`. A simple numeric argument also goes through the formatter: `t("page", { page: format.number(page), pages: format.number(pages) })`, `t("resendIn", { seconds: format.number(seconds) })` — a raw number would skip digit grouping.
- Invalid or missing dates are formatted as `—` in every language; do not guard `format.date` / `format.dateTime` calls yourself.
- The ESLint rule in `eslint.config.js` forbids `useFormatter` / `createFormatter` from `use-intl`, `use-intl/react` and `use-intl/core`, any value use of `Intl` (`Intl.*`, `globalThis.Intl`, `window.Intl`) and `toLocale*String` outside `src/i18n/format.ts`. Type references such as `Intl.DateTimeFormatOptions` are allowed.
- The language is the cookie `NEXT_LOCALE` (no locale prefix in the address). Do not rename it: the IMBC Keycloak theme (`infrastructure/keycloak/identity`) writes the same cookie. An unknown value or no cookie means Kazakh (`DEFAULT_LOCALE` from `@imbc/contracts`).

## Catalog filters

- Catalog filters in the address are defined in `src/lib/catalog-params.ts` in the format of `catalogFilterSchema` from `@imbc/contracts` (comma-separated lists, `true`/`false`). The request to `GET /api/v1/catalog/search` is rebuilt from these parsers: every key the interface knows is passed in the format `catalogFilterSchema` parses, so a copied link reproduces the search; any other key in the address is dropped. `test/catalog.test.tsx` lists the schema keys that have no control yet (`KEYS_WITHOUT_CONTROL`); when you add a control, move its key into `catalogParsers` and the test samples.

## Content-Security-Policy

- The image sends `script-src 'self'` (see `infrastructure/nginx/web.conf`). Do not add inline scripts or inline event handlers to `index.html` or anywhere else; `test/index-html.test.ts` checks the template. Fonts, images and scripts are bundled from this origin; there are no third-party hosts.
- `Cache-Control` from `web.conf`: every address that falls back to `index.html` is `no-store`, so the browser keeps no copy of a page after sign-out (NFR-11); hashed files under `/assets/` are `public, max-age=31536000, immutable`; a missing file under `/assets/` is 404, not `index.html`. `test/web-conf.test.ts` pins these rules.
- Do not mount the `ThemeProvider` of the bundled `next-themes` package (the generated `sonner.tsx` only calls its `useTheme`): its inline script would be blocked by this Content-Security-Policy.
- The `web` container sets only `Content-Security-Policy` and `Cache-Control` (`infrastructure/nginx/web.conf`). The other security headers come from the edge proxies: `X-Content-Type-Options: nosniff`, `Referrer-Policy` and `X-Frame-Options` from both the local nginx (`infrastructure/nginx/nginx.conf`) and Caddy on the Azure stand (`infrastructure/azure/Caddyfile`); `Strict-Transport-Security` (HSTS) and `Permissions-Policy` only from Caddy on the Azure stand. Do not repeat them in `web.conf`.

## Browser storage

- `sessionStorage` holds only: the reload flags `imbc:startup-reload` and `imbc:lazy-reload` and the trial key `imbc:storage-probe` (`src/lib/reload-guard.ts`), and the scroll positions of React Router's `ScrollRestoration` (`react-router-scroll-positions`). The application stores nothing else there and nothing in `localStorage`: data of a signed-in user must not outlive the session in the browser. The language is the `NEXT_LOCALE` cookie.

## Local development

- `cp .env.example .env.local`, then `pnpm dev`: Vite proxies `/api` to `API_PROXY_URL` and `/kc` to `KEYCLOAK_PROXY_URL` (`dev-proxy.ts`), so the browser keeps one origin, `http://localhost:3000`.
