# Портал по утверждённому дизайну — фаза 0б «Экраны входа»: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Перевести все экраны входа — в приложении (`apps/web/src/routes/auth`) и в теме сервиса идентификации (`infrastructure/keycloak/identity`) — на разметку и стили экранов входа прототипа (`js/auth.js`, `styles/auth.css`).

**Architecture:** Рамка экрана (`#auth-screen`: верхняя строка с брендом и языком, карточка по центру) и её части переносятся из функций `js/auth.js` в React. Поток входа не меняется: пароль проверяет сервис идентификации, BFF ведёт OIDC, одноразовый код, ответственность и NDA остаются шагами после пароля. Экран «вход» прототипа (почта и пароль) — это страница `login.ftl` темы идентификации; `/login` приложения остаётся промежуточным экраном ошибок и выхода в том же виде. В пакете темы Tailwind и компоненты shadcn заменяются стилями прототипа.

**Tech Stack:** React 19, Vite, use-intl, Vitest (apps/web); Keycloakify 11, React 19, Vite, npm (тема идентификации).

**Spec:** `docs/superpowers/specs/2026-11-28-portal-design-replacement-design.md`; состояние после фазы 0а — `docs/handoff/2026-11-28-portal-design-phase0a.md`.

**Прототип:** `design-reference/imbc-portal/` (вне Git). Источники: `js/auth.js` (функции `languageControl` 221, `header` 251, `field` 260, `primary` 316, `login` 362, `details` 390, `resultMarkup` 399, `register` 417, `invite` 451, `reset` 476, `show` 500, `strength`/`renderStrength` 561–572, `validate` 586, `bindScreen` 675, `closeLanguages` 718), `js/locales/auth.js` (словарь `auth`), `styles/auth.css`.

## Global Constraints

- Разметку не «улучшаем»: элементы, порядок, имена классов, `id`, `aria-*` — как в исходной функции прототипа. Отступление — только где HTML-строка невозможна в React или где экран прототипа не совпадает с нашим потоком; каждое перечисляется в сообщении коммита.
- Поток входа не меняется (ADR-04, AUTH-01): пароль вводится и проверяется только на страницах сервиса идентификации; формы приложения пароль не принимают. Адреса `/login`, `/register`, `/auth/verify`, `/auth/responsibility`, `/auth/nda` не меняются — на них ведут редиректы BFF.
- Одноразовый код при входе сохраняется (решение владельца 28.11.2026).
- Демо-части прототипа не переносятся: карточки ролей (`roleCards`, `.auth-roles`, `.auth-login-layout`), вход по выбору роли, локальная проверка пароля.
- Файлы в `apps/web/src/portal/{styles,fonts,assets}` не правим; переопределения — в `apps/web/src/portal/overrides.css` с причиной.
- Атрибут `data-fa` сохраняем со значением там, где он есть в переносимой разметке.
- Даты и числа — только через `useFormat()` / `usePortalFormat()`; `Intl` вне `apps/web/src/i18n/format.ts` запрещён.
- Перед интерактивным компонентом — запрос к реестру shadcn через MCP; готовый компонент берём, только если он рисует точную разметку прототипа; решение называется в сообщении коммита.
- Тексты — на kk, ru и en; наборы ключей совпадают. Источник — словарь `auth` прототипа.
- Архив, распакованный прототип и его данные в Git не попадают.
- Существующие тесты экранов входа остаются по смыслу: проверки переходов, шлюзов, ошибок, повторной отправки и согласий не удаляются; меняются только селекторы разметки.
- Запрещено: `git stash`, `git add -A`, `git checkout .`, `git push`. Коммит добавляет только файлы своей задачи. Трейлер: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Проверка перед коммитом задачи в `apps/web` (по отдельности): `pnpm --filter @imbc/web typecheck`, `pnpm --filter @imbc/web lint`, `pnpm --filter @imbc/web exec vitest run --maxWorkers=4`, `pnpm --filter @imbc/web build`, `node --test scripts/portal-css-isolation.test.mjs`.

## Review Focus

1. **Адрес `/login` с ошибкой или после выхода** показывает экран (а не уходит в BFF) и на нём работают «Войти», «Забыли пароль» и ссылка на регистрацию. Тест — задача 3.
2. **Смена языка на экране входа** сохраняется в cookie `NEXT_LOCALE` и не теряет введённые в форму значения. Тест — задача 2.
3. **Узкий экран (375 px)**: карточка не выходит за ширину окна, кнопка отправки и поля доступны без горизонтальной прокрутки. Проверка в браузере — приёмка; тест разметки — задача 2.
4. **Ошибки сервера на страницах идентификации** (неверный пароль, истёкшая ссылка) видны в карточке и объявляются программам чтения. Проверка — задача 5 (превью с фикстурами).
5. **Повторная отправка кода и ограничение по времени** на экране кода работают как раньше. Тест — задача 3.

---

### Task 1: Тексты экранов входа

**Files:**
- Modify: `apps/web/messages/en.json`, `ru.json`, `kk.json` — ключи `portal.auth.*`
- Test: `apps/web/test/portal-messages.test.ts` (дополнить)

**Interfaces:**
- Produces: `portal.auth.*` — все ключи словаря `auth` прототипа (`js/locales/auth.js`), кроме демо-ключей (карточки ролей, «демо», описания доступа ролей, локальные сообщения о неверном пароле демо-входа). Имена ключей — как в прототипе.

- [ ] **Step 1: Дополнить тест:** наборы ключей `portal.auth.*` в трёх файлах совпадают, значения непустые, плейсхолдеры совпадают; пять значений `ru` (`login`, `signIn`, `forgot`, `register`, `resetSend`) закреплены дословно по прототипу; демо-ключей нет.
- [ ] **Step 2: Запустить** `pnpm --filter @imbc/web exec vitest run portal-messages` — FAIL.
- [ ] **Step 3: Перенести строки.**
- [ ] **Step 4: Запустить** — PASS; `pnpm --filter @imbc/web typecheck` — PASS.
- [ ] **Step 5: Commit** — `feat(web): тексты экранов входа портала на трёх языках`.

### Task 2: Рамка и общие части экранов входа в приложении

**Files:**
- Create: `apps/web/src/portal/auth/{auth-frame.tsx,auth-language.tsx,auth-card.tsx,auth-field.tsx,auth-parts.tsx}`
- Modify: `apps/web/src/routes/auth/layout.tsx` (рамка), удалить `apps/web/src/routes/auth/auth-screen.tsx` после переноса последнего экрана (в задаче 3)
- Test: `apps/web/test/portal-auth-frame.test.tsx`; правка `apps/web/test/auth-frame-parity.test.ts` (см. шаг 5)

**Interfaces:**
- Consumes: `portal.auth.*` (задача 1), `Icon`, `useLocaleSwitch`.
- Produces:
  - `AuthFrame({ view, children })` — `main#main-content > section#auth-screen[data-i18n-ignore]` c `.auth-bar > .auth-bar-inner` (бренд `.shell-brand.auth-brand` + `AuthLanguage`) и `.auth-content[data-auth-view]`; на время показа ставит `document.body.dataset.auth = view` и убирает при размонтировании (перенос `show`/`hide`);
  - `AuthLanguage()` — перенос `languageControl` и `closeLanguages` (`.auth-language`, `#auth-languages.shell-menu`, `aria-pressed`);
  - `AuthCard({ title, hint?, wide?, back?, children })` — `.auth-single[.auth-wide]`, ссылка `.auth-back`, `section.imbc-card.auth-card`, `header.auth-heading`;
  - `AuthField({ name, label, type?, star?, autoComplete?, readOnly?, value?, onChange?, error?, inputProps? })` — перенос `field` без пароля (поля пароля есть только в теме идентификации);
  - `AuthSubmit({ label, icon?, pending? })` (`primary`), `AuthLink({ to | href, label })` (`footerLink`), `AuthDetails({ entries })` (`details`), `AuthRecord({ title, entries })` (`resultMarkup`), `AuthError({ id, children })`, `AuthAgree({ name, checked, onChange, error?, children })`.

- [ ] **Step 1: Написать падающий тест** `portal-auth-frame.test.tsx`: разметка рамки и каждой части (тег, классы, `id`, `aria-*`) по исходным функциям; `body[data-auth]` ставится и снимается; смена языка вызывает `useLocaleSwitch` и не размонтирует детей рамки (значение в поле сохраняется — Review Focus 2); меню языка закрывается по Escape и клику вне.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Реализовать.**
- [ ] **Step 4: Перевести `layout.tsx`** на `AuthFrame` (`view` — по маршруту: `login`, `register`, `verify`, `responsibility`, `nda`). Правая панель реестра убирается: в дизайне её нет.
- [ ] **Step 5: `auth-frame-parity.test.ts`** сравнивает рамку приложения с рамкой темы идентификации. Перевести его на сравнение новой разметки рамки; часть про тему идентификации включается в задаче 5 (до неё — пометка `todo` с номером задачи, без удаления проверки).
- [ ] **Step 6: Запустить проверки из Global Constraints** — PASS.
- [ ] **Step 7: Commit** — `feat(web): рамка экранов входа по утверждённому дизайну`.

### Task 3: Экраны приложения: вход, код, ответственность, NDA

**Files:**
- Modify: `apps/web/src/routes/auth/{login.tsx,verify.tsx,verify-form.tsx,responsibility.tsx,accept-button.tsx,initial-nda.tsx,legal-dialog.tsx}`
- Delete: `apps/web/src/routes/auth/auth-screen.tsx`, если не остаётся потребителей (регистрация — задача 4)
- Test: существующие `auth-routes.test.tsx`, `initial-nda.test.tsx`, `login-state.test.ts`, `auth-navigation.test.ts` — правка селекторов; новые проверки в `apps/web/test/portal-auth-screens.test.tsx`

**Interfaces:**
- Consumes: всё из задачи 2; `Panel` из `@/portal/ui/panel`.
- Produces: экраны на `AuthCard`. `/login` — заголовок и пояснение по состоянию (ошибка, выход), сообщение об ошибке в `.auth-error`, кнопка-ссылка `a.button.button--primary.auth-submit` в BFF, блок `.auth-entry-links` со ссылкой на регистрацию и ссылкой «Забыли пароль». Экран кода, ответственность и NDA — по образцу карточек `invite`/`reset` прототипа (в прототипе этих экранов нет). Юридический текст открывается в `Panel`.

- [ ] **Step 1: Написать падающие тесты** `portal-auth-screens.test.tsx`: для каждого экрана — карточка `.auth-card` с заголовком `h1`, нужные поля и кнопки; `/login?error=…` и `/login?signed_out=…` показывают экран с тремя действиями (Review Focus 1); экран кода — поле, отправка, повторная отправка с отсчётом (Review Focus 5); юридический текст открывается и закрывается, фокус возвращается.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Перевести экраны.** Логику (запросы, состояния, переходы) не менять.
- [ ] **Step 4: Обновить селекторы существующих тестов**, сохранив проверки поведения.
- [ ] **Step 5: Запустить проверки из Global Constraints** — PASS.
- [ ] **Step 6: Commit** — `feat(web): экраны входа, кода, ответственности и NDA по утверждённому дизайну`.

### Task 4: Регистрация производителя

**Files:**
- Modify: `apps/web/src/routes/auth/{register.tsx,register-form.tsx}`
- Test: существующие тесты регистрации в `auth-routes.test.tsx` — правка селекторов; новые проверки в `portal-auth-screens.test.tsx`

**Interfaces:**
- Consumes: всё из задачи 2.
- Produces: форма регистрации на `AuthCard wide` с разделами `section.auth-form-section` и кнопкой `AuthSubmit`.

Состав полей и поток — **решение владельца от 28.11.2026: «в таком же стиле, как в новом дизайне, но с полями старыми — они утверждены с техпланом, с Adata и остальными сервисами»**. Разметка, классы и порядок разделов — прототипа; поля, согласия и поток — существующие: название компании, БИН, почта, «откуда узнали», три отдельных согласия; пароль в форме не вводится, поиска в Adata до создания аккаунта нет. Отличие от экрана `register` прототипа записывается в `docs/analyst/2026-11-28/delta-v1.4.md`.

- [ ] **Step 1: Написать падающие тесты:** форма в карточке `.auth-card` внутри `.auth-single.auth-wide`; разделы `.auth-form-section`; каждое существующее поле и согласие на месте и отправляется как раньше; экран «письмо отправлено» с повторной отправкой и отсчётом — в карточке с `.auth-success-icon`.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Перевести форму.**
- [ ] **Step 4: Обновить селекторы существующих тестов.**
- [ ] **Step 5: Запустить проверки из Global Constraints** — PASS.
- [ ] **Step 6: Commit** — `feat(web): регистрация производителя в виде утверждённого дизайна`.

### Task 5: Страницы сервиса идентификации

**Files:**
- Create: `infrastructure/keycloak/identity/src/portal/{styles,fonts,assets}/…` — копии из `apps/web/src/portal/` (`styles/tokens.css`, `styles/components.css`, `styles/utilities.css`, `styles/auth.css`, `styles/mobile.css`, все `fonts/*`, `assets/brand.svg`), `src/portal/portal.css`
- Modify: `infrastructure/keycloak/identity/src/{login/KcPage.tsx,login/translations.ts,login/messages_kk.ts,main.tsx,styles.css,preview.ts}`, `package.json`, `package-lock.json`, `README.md`, `components.json` (удалить, если не нужен)
- Delete: `infrastructure/keycloak/identity/src/components/ui/*`, `src/lib/utils.ts`, если не остаётся потребителей
- Modify: `AGENTS.md` (строка про экраны идентификации), `apps/web/test/auth-frame-parity.test.ts`
- Test: `scripts/identity-theme-styles.test.mjs`

**Interfaces:**
- Consumes: разметка рамки и частей из задачи 2 (тема — отдельный пакет: компоненты не импортируются, а повторяются в `KcPage.tsx`).
- Produces: все страницы `KcPage` в рамке `#auth-screen`. `login.ftl` — экран `login` прототипа: почта, пароль с кнопкой показа и ссылкой «Забыли пароль», `AuthSubmit`, блок `.auth-entry-links` со ссылкой на регистрацию. `login-reset-password.ftl` — экран `reset`; сообщение об отправке письма — его вариант с `.auth-success-icon`. `login-update-password.ftl` — форма экрана `invite` (пароль с индикатором `.auth-strength` и подтверждение). Остальные страницы (`info`, `error`, `login-page-expired`, `logout-confirm`, `login-verify-email`, `login-update-profile`, `login-otp`, `select-authenticator`, `terms`, запасная) — карточка `.auth-single` по образцу.

- [ ] **Step 1: Написать падающий тест** `scripts/identity-theme-styles.test.mjs` (`node --test`): каждый файл в `infrastructure/keycloak/identity/src/portal/{styles,fonts,assets}` побайтно равен одноимённому в `apps/web/src/portal/`; в `package.json` темы нет `tailwindcss`, `@tailwindcss/vite`, `lucide-react`, `class-variance-authority`, `@fontsource-variable/inter`; в `src` темы нет импортов из `@/components/ui`.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Скопировать стили и шрифты, написать `src/portal/portal.css`** (порядок: `fonts/fonts.css`, `fonts/phosphor-regular.css`, `styles/utilities.css`, `styles/tokens.css`, `styles/components.css`, `styles/mobile.css`, `styles/auth.css`), убрать Tailwind из `styles.css` и сборки.
- [ ] **Step 4: Переписать `KcPage.tsx`** на разметку прототипа. Формы по-прежнему отправляются на подписанные адреса сервиса (`kc.url.loginAction` и др.), имена полей (`username`, `password`, `password-new`, `password-confirm`, `credentialId` …) не меняются. Сообщение сервера — в карточке, ошибки — с `role="alert"` (Review Focus 4). Индикатор надёжности пароля — перенос `strength`/`renderStrength`; требования к паролю не ослабляются (минимум 12 символов остаётся).
- [ ] **Step 5: Перенести строки** в `translations.ts`/`messages_kk.ts` из словаря `auth` прототипа там, где экран совпадает с прототипом.
- [ ] **Step 6: Включить часть про тему в `auth-frame-parity.test.ts`**: рамка темы совпадает с рамкой приложения.
- [ ] **Step 7: Проверки:** `npm ci`, `npm run typecheck`, `npm run build` в пакете темы; `node --test scripts/identity-theme-styles.test.mjs`; `pnpm --filter @imbc/api exec vitest run test/keycloak-email-theme.test.ts`; проверки `apps/web` из Global Constraints.
- [ ] **Step 8: Обновить `README.md` темы и строку в `AGENTS.md`**: экраны идентификации — в виде утверждённого дизайна портала на стилях прототипа.
- [ ] **Step 9: Commit** — `feat(identity): страницы входа в виде утверждённого дизайна`.

---

## Приёмка фазы 0б

1. Проверки из Global Constraints зелёные; `npm run typecheck && npm run build` в пакете темы проходят.
2. Браузер, рядом с прототипом (`#auth/login`, `#auth/register`, `#auth/invite`, `#auth/reset`): экраны приложения (`/login?error=…`, `/register`, `/auth/verify`, `/auth/responsibility`, `/auth/nda`) и превью темы (`npm run dev`, `?page=<страница>&locale=<язык>`) на 1440 и 375 px, три языка.
3. Итоговое ревью ветки одним проверяющим.
4. Сборка JAR темы (`npm run build:theme`, нужны Java 17 и Maven) и вход на живом сервисе идентификации в эту фазу не входят: проверяются при выкладке на стенд.
