# Портал по утверждённому дизайну — фаза 0а «Основа»: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Подключить стили, шрифты и иконки прототипа в `apps/web`, перевести оболочку приложения на разметку прототипа и собрать общий набор React-компонентов из `js/ui.js`, на котором строятся все экраны следующих фаз.

**Architecture:** Разметка прототипа переносится напрямую: функция прототипа, возвращающая HTML-строку, становится React-компонентом с теми же элементами и классами. CSS прототипа копируется без правок и подключается после текущего `index.css`; Tailwind 4 живёт в своих слоях, а CSS прототипа вне слоёв, поэтому он побеждает. Интерактивные части (меню, диалог, поповер, уведомления-тосты) берут поведение из компонентов shadcn/ui на Base UI, найденных через MCP; вид задают классы прототипа.

**Tech Stack:** React 19, Vite, React Router 8, TanStack Query, use-intl, Tailwind 4, Base UI / shadcn (`base-nova`), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-28-portal-design-replacement-design.md`

**Прототип:** `design-reference/imbc-portal/` в корне рабочей копии (появляется в задаче 1, в Git не входит). Все пути вида `js/…`, `styles/…`, `assets/…` ниже — относительно этой папки.

## Global Constraints

- Разметку не «улучшаем»: элементы, порядок, имена классов, `aria-*` и `id` — как в исходной функции прототипа. Отступление допускается только там, где HTML-строка невозможна в React (обработчики, `hidden` → условный рендер), и перечисляется в сообщении коммита.
- Файлы CSS и шрифтов прототипа копируются побайтно. Править их нельзя; нужное переопределение кладётся в отдельный файл `apps/web/src/portal/overrides.css` с комментарием-причиной.
- Перед каждым интерактивным компонентом — запрос к реестру shadcn через MCP (`search_items_in_registries`, `view_items_in_registries`, `get_item_examples_from_registries`); в сообщении коммита назвать взятый компонент. Если стиль shadcn расходится с прототипом, прав прототип.
- Архив, распакованный прототип и любые его данные (`js/data.js`, `js/lps-management.js`, `js/role-demo-data.js`, `assets/docs/`) в Git не попадают: в них реальные контакты, репозиторий публичный.
- Тексты интерфейса — на kk, ru и en; наборы ключей совпадают (LANG-02). Источник строк — `js/i18n.js` и `js/locales/*`.
- Коды ролей в коде и API — `manufacturer`, `expert`, `administrator`, `director`, `operator`, `observer`. В интерфейсе `expert` — «Специалист IMBC (SME)».
- Права проверяет сервер; пункт меню показывается только если `can(role, …)` из `@imbc/contracts` разрешает (GEN-08).
- Существующие тесты `apps/web/test/*` остаются зелёными, кроме тех, что проверяют разметку старой оболочки: они переписываются в задаче 4 под новую разметку, а не удаляются.
- Запрещено: `git stash`, `git add -A`, `git checkout .`, `git push`. Коммит добавляет только файлы своей задачи. Трейлер каждого коммита: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Проверка перед коммитом задачи: `pnpm --filter @imbc/web typecheck && pnpm --filter @imbc/web lint && pnpm --filter @imbc/web test`.

## Review Focus

1. **Старые экраны после подключения CSS прототипа.** Глобальные правила прототипа (`table`, `button`, `h1–h3`, preflight Tailwind 3 в `utilities.css`) применятся и к ещё не перенесённым страницам. Ожидание: страницы остаются рабочими (формы отправляются, таблицы читаются), пусть и с изменившимся видом. Тест — задача 2, шаг 5.
2. **Роль без единого доступного пункта меню** (например, производитель до публикации на узком наборе маршрутов). Ожидание: оболочка рисуется, навигация пустая, выход доступен. Тест — задача 4.
3. **Длинные подписи на казахском в горизонтальном меню ролей.** Ожидание: меню не ломает шапку, работает как в прототипе (`installHeaderBehavior`, компактный режим). Тест — задача 4.
4. **Таблица без строк и таблица с фильтром без результатов** — два разных пустых состояния (`F.empty` и `F.emptyFiltered`). Тест — задача 6.
5. **Закрытие панели с несохранёнными изменениями** (`F.markPanelDirty`, `F.closePanel`). Ожидание: запрос подтверждения, как в прототипе. Тест — задача 8.

---

### Task 1: Материалы дизайна, снимок документов, правила

**Files:**
- Create (вне Git): `design-reference/imbc-portal/**`, строка `design-reference/` в `.git/info/exclude` общего каталога Git
- Create: `docs/analyst/2026-11-28/{specification-3.md,roles-matrix.md,imbc-platform-2.dbml,flow-shared.md,flow-operator.md,pattern-registry.md,ux-patterns.md,HANDOFF.md,HANDOFF-OPERATOR.md}` — копии из архива без правок
- Create: `docs/analyst/2026-11-28/SOURCE.json`, `docs/analyst/2026-11-28/mapping.md`, `docs/analyst/2026-11-28/delta-v1.4.md`
- Modify: `AGENTS.md`, `apps/web/AGENTS.md`, `CLAUDE.md`, `docs/analyst/README.md`
- Test: `scripts/portal-design-source.test.mjs`

**Interfaces:**
- Produces: папка `design-reference/imbc-portal/` (её читают все следующие задачи); `SOURCE.json` формата `{"archive":"imbc-portal-frontend.zip","sha256":"c4155743d376b2e3660a483ebf510399c817a9d03beee650f177c7020e2b8f15","receivedAt":"2026-11-28","files":{"<имя>":"<sha256>"}}`.

- [ ] **Step 1: Распаковать архив.** `unzip -q ~/Downloads/imbc-portal-frontend.zip -d design-reference/`; добавить `design-reference/` в `$(git rev-parse --git-common-dir)/info/exclude`. Проверка: `shasum -a 256 ~/Downloads/imbc-portal-frontend.zip` даёт хеш из `SOURCE.json`; `git status --short` не показывает `design-reference`.
- [ ] **Step 2: Написать падающий тест** `scripts/portal-design-source.test.mjs` (стиль — как `scripts/requirements-history.test.mjs`, `node --test`):
  - каждый файл из `SOURCE.json.files` существует в `docs/analyst/2026-11-28/` и его SHA-256 совпадает;
  - ни в одном файле папки нет адресов почты (`/[\w.+-]+@[\w-]+\.[a-z]{2,}/i`) и телефонов (`/\+7[\s\d()-]{9,}/`);
  - `git ls-files design-reference` пуст.
- [ ] **Step 3: Запустить** `node --test scripts/portal-design-source.test.mjs` — FAIL (папки нет).
- [ ] **Step 4: Скопировать девять документов и создать `SOURCE.json`.**
- [ ] **Step 5: Создать `mapping.md`** — таблица «сущность `imbc-platform-2.dbml` → таблица в коде → примечание». В этой задаче заполняются только строки с однозначным соответствием, найденным в `apps/api/src/database/schema/`; остальные 68 сущностей перечисляются со статусом «уточняется в фазе N».
- [ ] **Step 6: Создать `delta-v1.4.md`** — таблица «ID требования v1.4 → было → стало по дизайну → решение». Начальные строки: сотрудничество и визиты Оператора без решения IMBC; полный журнал аудита у Администратора; режим чтения сложных форм на телефоне; одноразовый код при входе сохранён (отличие от прототипа); три сохранённых экрана вне дизайна; три убранных. ID требований взять из `docs/analyst/2026-11-16/specification-v1.4.ru.md`.
- [ ] **Step 7: Поправить правила.** В `AGENTS.md` и `apps/web/AGENTS.md` — абзац: вид экранов портала задаёт CSS прототипа из `apps/web/src/portal/`, разметка переносится из `design-reference/`, shadcn/ui через MCP даёт поведение интерактивных частей. В `CLAUDE.md` в «Источники истины» первой строкой — `docs/analyst/2026-11-28/specification-3.md` для экранов, ролей и процессов, со ссылкой на `delta-v1.4.md`. В `docs/analyst/README.md` — строка о новой папке.
- [ ] **Step 8: Запустить тест** — PASS.
- [ ] **Step 9: Commit** — `docs: снимок утверждённого дизайна портала 28.11.2026 и правила переноса`.

### Task 2: Стили, шрифты и иконки прототипа в `apps/web`

**Files:**
- Create: `apps/web/src/portal/styles/*.css` (16 файлов из `styles/`), `apps/web/src/portal/fonts/*` (всё из `assets/fonts/`, кроме `profile-pdf-font.js`), `apps/web/src/portal/assets/brand.svg`
- Create: `apps/web/src/portal/portal.css`, `apps/web/src/portal/overrides.css`, `apps/web/src/portal/SOURCE.json`
- Modify: `apps/web/src/main.tsx` (импорт `./portal/portal.css` сразу после `./index.css`)
- Test: `apps/web/test/portal-styles.test.ts`

**Interfaces:**
- Produces: глобальные классы и CSS-переменные прототипа во всём приложении; `apps/web/src/portal/SOURCE.json` — `{"<относительный путь>":"<sha256>"}` для каждого скопированного файла.

- [ ] **Step 1: Написать падающий тест** `portal-styles.test.ts`:
  - для каждого пути из `SOURCE.json` SHA-256 файла в `apps/web/src/portal/` равен записанному (файлы не правлены);
  - `portal.css` состоит только из `@import` и их порядок — ровно такой: `fonts/fonts.css`, `fonts/phosphor-regular.css`, `styles/utilities.css`, `styles/tokens.css`, `styles/components.css`, `styles/mobile.css`, `styles/mobile-dashboard.css`, `styles/mobile-cards.css`, `styles/manufacturer-development.css`, `styles/forecast.css`, `styles/manufacturer-profile.css`, `styles/auth.css`, `styles/admin.css`, `styles/sme.css`, `styles/sme-field-review.css`, `styles/admin-access.css`, `styles/admin-publications.css`, `styles/editorial.css`, затем `overrides.css`;
  - в `main.tsx` строка импорта `./portal/portal.css` стоит после `./index.css`.
- [ ] **Step 2: Запустить** `pnpm --filter @imbc/web test -- portal-styles` — FAIL.
- [ ] **Step 3: Скопировать файлы** (`cp -p`), сгенерировать `SOURCE.json`, написать `portal.css`, создать пустой `overrides.css` с заголовком-комментарием, поправить `main.tsx`.
- [ ] **Step 4: Запустить тест** — PASS. `pnpm --filter @imbc/web build` — без ошибок разрешения `url(...)` шрифтов.
- [ ] **Step 5: Проверить старые экраны** (Review Focus 1): `pnpm --filter @imbc/web test` — все существующие тесты зелёные. Если тест падает из-за вида, а не поведения, причина записывается в сообщение коммита; тест поведения не ослабляется.
- [ ] **Step 6: Commit** — `feat(web): стили, шрифты и иконки утверждённого дизайна`.

### Task 3: Словарь оболочки и общих компонентов

**Files:**
- Modify: `apps/web/messages/en.json`, `ru.json`, `kk.json` — новый корневой ключ `portal`
- Test: `apps/web/test/portal-messages.test.ts`

**Interfaces:**
- Produces: ключи `portal.shell.*` (все ключи, которые `js/app.js` читает через `I18N.t('shell.' + key)`; в `js/i18n.js` их находят по ключу `switchRole`; кроме `switchRole` и `loginScreen` — это демо-функции) и `portal.ui.*` (строки, которые использует `js/ui.js`: подписи пагинации, поиска, фильтров, пустых состояний, «Действия», «Сбросить», подтверждение закрытия панели). Имена ключей — как в прототипе.

- [ ] **Step 1: Написать падающий тест:** наборы ключей `portal.*` в трёх файлах совпадают; значения непустые; `portal.shell.logout`, `portal.shell.language`, `portal.shell.navigation`, `portal.shell.help` существуют; значения `ru` совпадают со значениями прототипа для выборки из пяти ключей, вписанных в тест дословно из `js/i18n.js`.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Перенести строки** из `js/i18n.js` в три файла.
- [ ] **Step 4: Запустить** — PASS; `pnpm --filter @imbc/web typecheck` — PASS (тип `Messages` выводится из `en.json`).
- [ ] **Step 5: Commit** — `feat(web): тексты оболочки и общих компонентов портала на трёх языках`.

### Task 4: Оболочка портала

**Files:**
- Create: `apps/web/src/portal/shell/portal-shell.tsx`, `portal-nav.ts`, `role-nav.tsx`, `account-menu.tsx`, `language-menu.tsx`, `mobile-nav-sheet.tsx`
- Create: `apps/web/src/portal/ui/icon.tsx`
- Modify: `apps/web/src/components/app/app-shell.tsx` — проверка сеанса и переходы остаются, разметка заменяется на `<PortalShell>`
- Test: `apps/web/test/portal-shell.test.tsx`, `apps/web/test/portal-nav.test.ts`; правка тестов, читающих разметку старой оболочки

**Interfaces:**
- Consumes: ключи `portal.shell.*` (задача 3); `useMe`, `useLogout` из `@/lib/session`; `useLocaleSwitch` из `@/i18n/provider`; `can` из `@imbc/contracts`.
- Produces:
  - `Icon({ name, className? }: { name: string; className?: string })` → `<i class="ph ph-{name}" aria-hidden="true">`;
  - `portalNav(role: Role, ctx: { profilePublished: boolean }): PortalNavItem[]`, где `PortalNavItem = { id: string; labelKey: string; icon: string; to: string; active?: string[] }`;
  - `PortalShell({ children }: { children: ReactNode })`.

Источник разметки — `index.html` (от `<header id="portal-header">` до `#sonner-toast`) и функции `navItems`, `syncActiveNavigation`, `renderNavigation`, `renderShell`, `languageOptions`, `openMobileNav`, `closeMobileNav`, `setCompact`, `installHeaderBehavior` в `js/app.js`.

Не переносятся (демо-функции, записать в `delta-v1.4.md`): переключатель ролей (`#role-switch-btn`, `#mobile-role-switch`), кнопка «экран входа». Колокольчик (`#notifications-anchor`) и «?» (`#shell-help-btn`, `#mobile-help-btn`) появляются в фазах 6 и 5 вместе с модулями — в этой задаче их нет в разметке.

Состав меню — из `js/rbac.js`, пункт включается только при доступном маршруте:

| Роль | Пункты (id → маршрут сейчас) |
| --- | --- |
| operator | overview → `/dashboard`; manufacturers → `/catalog` (активен и на `/companies`); localization → `/lps/operator`; requests → `/operator/requests`; subscriptions → `/catalog/subscriptions` |
| observer | overview → `/dashboard`; manufacturers → `/catalog` |
| director | overview → `/dashboard`; manufacturers → `/catalog`; localization → `/lps`; audit → `/admin/audit` |
| manufacturer | profile → `/profile`; при `profilePublished`: forecast → `/manufacturer/forecast`, standards → `/technical-requirements`; requests → `/manufacturer/requests` |
| expert | tasks → `/reviews`; manufacturers → `/catalog`; localization → `/lps`; forecast → `/imbc/forecast`; requests → `/imbc/requests` |
| administrator | users → `/admin/accounts`; content → `/admin/forecast`; system → `/references`; audit → `/admin/audit` |

Пункты прототипа, для которых маршрута ещё нет (новости, обзоры производителя/SME/администратора, развитие, Due Diligence, каталог администратора), добавляются в своих фазах. Иконки и ключи подписей — из `js/rbac.js`.

- [ ] **Step 1: Написать падающий тест `portal-nav.test.ts`:** для каждой из шести ролей `portalNav` возвращает id в порядке таблицы; для `manufacturer` при `profilePublished: false` — только `profile`, `requests`; пункт исключается, если `can(role, …)` запрещает его маршрут (проверить на роли без права).
- [ ] **Step 2: Написать падающий тест `portal-shell.test.tsx`:**
  - рендер под оператором: есть `header#portal-header .shell-topbar`, `.shell-brand .brand-wordmark` с текстом `IMBC`, `#current-role-badge` с названием роли, `nav#desktop-role-nav.shell-nav-inner` с пятью ссылками, `main#main-content.shell-content`;
  - активный пункт имеет класс `active` и `aria-current="page"`, остальные — нет (как `syncActiveNavigation`); на `/companies/…` активен пункт `manufacturers`;
  - клик по `#lang-trigger-btn` открывает `#lang-menu` с тремя языками; выбор вызывает `useLocaleSwitch`;
  - клик по `#shell-account-btn` открывает меню; «Выйти» вызывает `useLogout`;
  - клик по `#mobile-nav-trigger` открывает `dialog#mobile-nav-sheet` с теми же пунктами;
  - роль без доступных пунктов: оболочка рисуется, `#desktop-role-nav` пуст, выход доступен (Review Focus 2);
  - длинные подписи (kk) не убирают пункты из DOM (Review Focus 3).
- [ ] **Step 3: Запустить** `pnpm --filter @imbc/web test -- portal-shell portal-nav` — FAIL.
- [ ] **Step 4: Реализовать `Icon`, `portalNav`, `PortalShell` и части.** Меню языка и аккаунта — на компоненте меню Base UI, найденном через shadcn MCP, с классами `.shell-menu` прототипа; мобильный лист — на `dialog`, как в прототипе.
- [ ] **Step 5: Подключить в `app-shell.tsx`.** Логика сеанса (строки до вычисления `items`) не меняется; удалить старую разметку сайдбара и импорт `@/components/ui/sidebar` из этого файла.
- [ ] **Step 6: Обновить тесты, которые искали старый сайдбар** (`grep -rl "app-shell\|AppShell" apps/web/test`): заменить селекторы на новые, поведение проверок сохранить.
- [ ] **Step 7: Запустить весь набор** `pnpm --filter @imbc/web test` — PASS.
- [ ] **Step 8: Commit** — `feat(web): оболочка портала по утверждённому дизайну`.

### Task 5: Базовые элементы и форматирование

**Files:**
- Create: `apps/web/src/portal/ui/{button.tsx,badge.tsx,page-title.tsx,property.tsx,field.tsx,tabs.tsx,logo.tsx,format.ts,validate.ts}`
- Test: `apps/web/test/portal-ui-basics.test.tsx`, `apps/web/test/portal-format.test.ts`

**Interfaces:**
- Consumes: `Icon` (задача 4).
- Produces (каждый — перенос одноимённой функции `F.*` из `js/ui.js`): `Button` (`F.btn`), `GhostButton` (`F.ghost`), `Badge` (`F.badge`), `PortalPageTitle` (`F.title`), `Property` (`F.property`), `Field` (`F.field`, `F.input`), `Tabs` (`F.tabs`), `CompanyLogo` (`F.logo`, `F.initials`); `formatNumber(value, locale)` (`F.num`), `formatDate(value, locale)` (`F.date`), `initials(name)`; `formatPhone(value)`, `isValidPhone(value)`, `isValidEmail(value)` (функции в конце `js/ui.js`).

- [ ] **Step 1: Написать падающие тесты.** Для каждого компонента — рендер с теми же аргументами, что в прототипе, и проверка тега, набора классов и вложенности по исходной функции. Для функций — значения: `formatPhone("87011234567") === "+7 (701) 123-45-67"`, `formatPhone("+7701") === "+7 (701)"`, `formatPhone("") === ""`, `isValidPhone("+7 (701) 123-45-67") === true`, `isValidPhone("87011234567") === false`, `isValidEmail("тест@mail.kz") === false`, `isValidEmail("a@b.kz") === true`, `initials("Ахметов Олжас") === "АО"`, `initials("ТОО «AMPO»") === "A"`, `formatDate("2026-11-28", "ru") === "28.11.2026"`, `formatNumber(1234567, "ru")` равно `new Intl.NumberFormat("ru-RU").format(1234567)`.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Реализовать.**
- [ ] **Step 4: Запустить** — PASS.
- [ ] **Step 5: Commit** — `feat(web): базовые элементы портала из ui.js`.

### Task 6: Таблица реестра, поиск, пагинация, пустые состояния

**Files:**
- Create: `apps/web/src/portal/ui/{data-table.tsx,pagination.tsx,search-input.tsx,empty-state.tsx,skeleton.tsx,error-state.tsx}`
- Test: `apps/web/test/portal-data-table.test.tsx`

**Interfaces:**
- Consumes: `Icon`, `Button`, ключи `portal.ui.*`.
- Produces:
  - `DataTable<Row>({ columns, rows, rowKey, sort?, onSort?, rowActions?, onRowClick?, empty })`, где `columns: { id: string; header: ReactNode; cell: (row: Row) => ReactNode; sortable?: boolean; className?: string }[]`, `sort?: { id: string; dir: "asc" | "desc" }`, `rowActions?: (row: Row) => ReactNode` — перенос `F.table`, `F.tr`, `F.td`, `F.rowActionsHeader`, `F.rowMenuButton`, `F.sortSvg`;
  - `Pagination({ page, pageSize, total, onPage, onPageSize })` — `F.pageRows`, `F.pagination`;
  - `SearchInput({ value, onChange, placeholder })` — `F.search`;
  - `EmptyState` (`F.empty`), `EmptyFiltered({ onReset })` (`F.emptyFiltered`, `F.resetButton`), `SkeletonTable` (`F.skeletonTable`), `SkeletonCards` (`F.skeletonCards`), `ErrorState({ onRetry })` (`F.errorState`).

- [ ] **Step 1: Написать падающие тесты:** заголовки колонок выровнены влево, последняя колонка «Действия» имеет класс ячейки действий прототипа и кнопку `•••`; клик по сортируемому заголовку вызывает `onSort` с переключением направления; пустой `rows` без фильтра → `EmptyState`, с фильтром → `EmptyFiltered` и кнопка сброса вызывает `onReset` (Review Focus 4); пагинация: первая/последняя страница блокируют соответствующие кнопки, смена размера страницы вызывает `onPageSize`.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Реализовать.**
- [ ] **Step 4: Запустить** — PASS.
- [ ] **Step 5: Commit** — `feat(web): таблица реестра, поиск и пагинация портала`.

### Task 7: Фильтры

**Files:**
- Create: `apps/web/src/portal/ui/{filter.tsx,filter-choice.tsx,filter-chips.tsx,period-filter.tsx,choice.tsx}`
- Test: `apps/web/test/portal-filters.test.tsx`

**Interfaces:**
- Consumes: `Icon`, `Button`, ключи `portal.ui.*`.
- Produces: `Filter` (`F.filter`, `F.filterControl`, `F.filterSummary`), `FilterChoice({ options, value, onChange, multiple?, searchable? })` (`F.filterChoice`, `drawFacet`), `FilterChips({ items, onRemove, onReset })` (`F.chips`, `F.inlineReset`), `PeriodFilter({ value, onChange })` (`F.period`, `F.periodActive`), `Choice` (`F.choice`, `choiceItems`, `positionFieldChoice`); `hasFilters(state): boolean` (`F.hasFilters`).

- [ ] **Step 1: Написать падающие тесты:** выбор значения показывает его в сводке фильтра и добавляет чип; удаление чипа снимает значение; «Сбросить» очищает все; поиск внутри списка значений фильтрует варианты без учёта регистра; `Choice` закрывается по Escape и клику вне; варианты отсортированы как `F.sortedOptions`.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Реализовать.** Выпадающая часть — поповер Base UI из реестра shadcn (через MCP) с классами прототипа.
- [ ] **Step 4: Запустить** — PASS.
- [ ] **Step 5: Commit** — `feat(web): фильтры портала`.

### Task 8: Меню строки, панель, уведомления-тосты

**Files:**
- Create: `apps/web/src/portal/ui/{row-menu.tsx,panel.tsx,toast.tsx}`
- Modify: `apps/web/src/portal/shell/portal-shell.tsx` — контейнер `#sonner-toast.toast-stack`
- Test: `apps/web/test/portal-overlays.test.tsx`

**Interfaces:**
- Consumes: `Icon`, `Button`, ключи `portal.ui.*`.
- Produces:
  - `RowMenu({ items }: { items: { id: string; label: string; icon?: string; danger?: boolean; onSelect: () => void }[] })` — `F.menu`, `popAt`, `F.closeMenu`;
  - `Panel({ open, title, onClose, dirty?, footer?, children })` — `F.panel`, `F.markPanelDirty`, `F.closePanel`: по центру на компьютере, нижняя панель до 768 px;
  - `toast(message: string, options?: { tone?: "success" | "error" | "info"; action?: { label: string; onClick: () => void } }): void` и `ToastStack` — `F.toast` (включая паузу по наведению).

- [ ] **Step 1: Написать падающие тесты:** меню открывается по кнопке `•••`, закрывается по Escape, выбору и клику вне; пункт `danger` имеет класс прототипа; панель с `dirty` при закрытии спрашивает подтверждение и не вызывает `onClose` при отказе (Review Focus 5); без `dirty` закрывается сразу; фокус возвращается на открывший элемент; `toast()` добавляет сообщение в `#sonner-toast`, оно исчезает по таймеру и не исчезает, пока на него наведён указатель.
- [ ] **Step 2: Запустить** — FAIL.
- [ ] **Step 3: Реализовать.** Меню и панель — на компонентах Base UI из реестра shadcn (через MCP); разметка содержимого и классы — прототипа.
- [ ] **Step 4: Запустить весь набор** `pnpm --filter @imbc/web typecheck && pnpm --filter @imbc/web lint && pnpm --filter @imbc/web test && pnpm --filter @imbc/web build` — PASS.
- [ ] **Step 5: Commit** — `feat(web): меню строки, панель и уведомления портала`.

---

## Приёмка фазы 0а

1. Все проверки из «Global Constraints» зелёные на ветке.
2. Локальный стенд (`pnpm dev`) и прототип (`python3 -m http.server --directory design-reference/imbc-portal 8080`) открыты рядом: шапка, меню ролей, меню языка и аккаунта, мобильное меню совпадают под каждой из шести ролей на трёх языках, на 1440 и 390 px.
3. Итоговое ревью ветки одним проверяющим: каждая функция `F.*`, названная в задачах 5–8, имеет компонент с той же разметкой.

Следующий план — фаза 0б: экраны входа (вход, код, ответственность, NDA, регистрация по БИН, приглашение, сброс) в `apps/web/src/routes/auth` и теме `infrastructure/keycloak/identity` на стилях `styles/auth.css`.
