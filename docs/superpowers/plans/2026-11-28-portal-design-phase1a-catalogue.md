# Портал по утверждённому дизайну — фаза 1а «Производители»: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Заменить страницы `/catalog` и `/companies/:profileId` на экраны OP-02 «Производители» и OP-03 «Профиль компании» (разделы только для чтения) утверждённого прототипа, вместе с карточками вместо таблиц и шторкой фильтров на телефоне.

**Architecture:** Разметка переносится из функций `js/shared-views.js` прототипа в React-компоненты с теми же элементами, классами, `id`, `aria-*` и `data-fa`. Данные и права остаются прежними: чтение каталога через `readCatalog` с `x-imbc-catalog-context`, контракт адреса `lib/catalog-params.ts`, разбор карточки компании по роли. Бэкенд меняется в одном месте: в строку публичной выдачи добавляется необязательная сводка продукции, прочитанная из проекции `catalog_visible.card`. Телефон (≤768 px) — те же компоненты по `matchMedia`: список `ul.mobile-card-list` вместо таблицы и нижняя шторка фильтров, без `MutationObserver`.

**Tech Stack:** React 19, Vite, React Router 8, nuqs, TanStack Query, use-intl, Vitest + jsdom (apps/web); NestJS, Drizzle, PostgreSQL 18, Vitest (apps/api); zod (packages/contracts).

**Spec:** `docs/superpowers/specs/2026-11-28-portal-design-replacement-design.md` (разделы 5, 6, 8); состояние после фаз 0а и 0б — `docs/handoff/2026-11-28-portal-design-phase0a.md`, `docs/handoff/2026-11-28-portal-design-phase0b.md`.

**Прототип:** `design-reference/imbc-portal/` (вне Git). Источники по задачам указаны в каждой задаче; основные:
- `js/shared-views.js`: модель фильтров 2716–2754, выбор и сортировка 2962–2985, таблица 2986–2990 и 3185–3201, «Ещё фильтры» 3040–3161, вид `F.views.op02` 3214–3253, действия 4559–4710; профиль: `clarifySection` 3262, `profileStatusBadges` 3490, `profileCard`/`profileKv` 3506–3511, `profileOverview` 3551–3700, `profileProduction` 3708–3713, `profileProducts` 3714–3759, `companyDocumentAction`/`contactHref`/`profileContactLink` 3771–3807, `profileDocuments` 3818–3841, `profileContactCard`/`profileContacts` 3842–3875, `profileProductDetails` 3956–3974, навигация и прокрутка 4199–4409, `profileBody` 4410–4427, `F.views.op03` 4465–4484, галерея 4485–4498.
- `js/mobile-cards.js` (весь файл: `renderCard` 83–130, `catalogueCard` 132, `productCard` 154, `skeletonCard` 271, `mount` 308), `js/mobile.js` (`desktopActions` 41–51, `mountDrawer` 199–291, `openDrawer`/`closeDrawer` 314–360, клавиатура 363–404).
- Операторский диалог выгрузки: `js/roles/operator.js` 2209–2249.
- Словари: `js/locales/operator.js` (строки `[ru, kk, en]`), `js/i18n.js` (`readWorkspace` с 730, `rowActions` с 1472, `common`), `js/mobile.js` 17–39 (`mobileOperator`).
- Стили: `styles/components.css`, `styles/mobile-cards.css`, `styles/mobile.css` — уже лежат в `apps/web/src/portal/styles` и не правятся.

## Global Constraints

- Дизайн утверждён полностью и важнее спецификации v1.4 (спека замены, раздел 2). Каждое расхождение с требованием v1.4 записывается строкой в `docs/analyst/2026-11-28/delta-v1.4.md` в той задаче, которая его вызывает (строки помечены в задачах «DELTA»); отличия от прототипа — в раздел «Отличия от прототипа» того же файла.
- Разметку не «улучшаем»: элементы, порядок, классы, `id`, `aria-*`, значения `data-fa`/`data-fv` — как в исходной функции прототипа. Отступление — только там, где его называет задача; каждое перечисляется в сообщении коммита.
- Где дизайн расходится с полями или потоком, которые уже закреплены техпланом и интеграциями, остаются существующие поля и поток, а вид — прототипа.
- Перед каждым интерактивным элементом — запрос к реестру shadcn через MCP; компонент реестра берём, только если он рисует точную разметку прототипа (до сих пор ни один не подошёл). Решение называется в сообщении коммита.
- Одна страница для всех ролей, которые сегодня открывают `/catalog` и `/companies/:profileId`: operator, observer, expert, director (у administrator нет `catalog.search` — см. «Противоречия» в конце). Эталон — Оператор; ничего, что роль может сделать или увидеть сейчас, не теряется. Сотрудники IMBC получают внутреннюю выдачу (`view: "internal"`, поля могут быть `null`).
- Не меняются: `readCatalog`, заголовок `x-imbc-catalog-context`, обработка 409 `catalog_context_changed`, `gcTime: 0`, identity и proof в ключах запросов, имена параметров адреса и `serializeCatalog` (им пользуются ссылки дашборда). Новые параметры можно добавлять, переименовывать нельзя.
- Права проверяет сервер (GEN-08); интерфейс только прячет недоступное. Для каждого скрытого по роли элемента — тест разрешённой и отклонённой роли.
- Каталог, выгрузка и страница компании читают только проекцию видимых профилей (`catalog_visible`, `catalog_projection_section`, `catalog_profile_facet`), не рабочие таблицы.
- Тексты — на kk, ru и en; наборы ключей совпадают (LANG-02). Новые строки — `portal.catalogue.*`, `portal.company.*`, общие — `portal.ui.*`; kk и en берутся из словарей прототипа, если строка там есть, и не придумываются. Строки без пары в прототипе остаются в существующих пространствах (`catalog`, `company`, `catalogCompany`, `catalogDownload`, `profile*`, `siteSurvey`, `agarCdp` …).
- Даты и числа — только через `useFormat()` / `usePortalFormat()`; `Intl` вне `src/i18n/format.ts` запрещён линтером. В сообщениях нет `#`, `{x, number}`, `{x, date}`.
- Файлы в `apps/web/src/portal/{styles,fonts,assets}` не правим; переопределения — в `apps/web/src/portal/overrides.css` с причиной.
- Ссылки на `/api/*` — обычные `<a href>`; ссылка в виде кнопки остаётся ссылкой (`apps/web/AGENTS.md`, правило 2 Base UI).
- Каждая страница рендерит ровно один `PageTitle`.
- Миграций в этой фазе нет. Если исполнитель решит, что она нужна, — expand → migrate → contract (NFR-06) и вопрос владельцу до коммита.
- ID требований (OPR-01…OPR-15, OPR-27, GEN-08, GEN-13, IMBC-22, UPD-04, UPD-06, LANG-02, LANG-04, DATA-08, NFR-14 из `docs/analyst/2026-11-16/specification-v1.4.ru.md`) — в комментариях к коду, тестах и сообщениях коммитов.
- Запрещено: `git stash`, `git add -A`, `git checkout .`, `git push`. Коммит — в локальной ветке `feat/portal-design-v3`, добавляет только файлы своей задачи. Трейлер: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Каталог `design-reference/` и демоданные прототипа (имена, почта, телефоны, БИН из `js/data*.js`) в Git и в тесты не попадают; фикстуры тестов — свои.
- Проверки перед коммитом задачи в `apps/web`: `pnpm --filter @imbc/web typecheck`, `pnpm --filter @imbc/web lint`, `pnpm --filter @imbc/web exec vitest run --maxWorkers=4`, `pnpm --filter @imbc/web build`, `node --test scripts/portal-css-isolation.test.mjs`. Точечный прогон — `pnpm --filter @imbc/web exec vitest run <шаблон>`.

## Review Focus

1. **Ссылка на поиск, открытая на другом устройстве**: адрес с фильтрами, сортировкой и `page` даёт тот же запрос к API, что и у отправителя, а размер страницы, не выбранный явно, не попадает в адрес, но всегда уходит в API (иначе сервер отдал бы 25 строк). Тесты `pageSize по умолчанию уходит в API, но не в адрес` и `выбранный размер страницы попадает в адрес и в ссылку` — задача 4.
2. **Старая ссылка с несколькими значениями в поле-«селекте»** (`cert=ISO 9001,API`, `tier=tier_1,tier_2` из дашборда или прежнего интерфейса): все значения видны и снимаются по одному, выбор в селекте заменяет список одним значением. Тест `несколько сертификатов из адреса — чипы, селект заменяет их одним` — задача 5.
3. **Смена учётной записи или фильтров при открытом диалоге выгрузки**: файл не сохраняется, диалог закрывается, счётчики не показывают выборку прежнего владельца. Тест `диалог выгрузки закрывается и ничего не сохраняет после смены фильтров или учётной записи` — задача 6.
4. **Шторка фильтров на телефоне закрыта крестиком, фоном или Escape**: фильтры и адрес возвращаются к снимку на момент открытия, «Назад» после этого не приводит к промежуточному состоянию. Тест `закрытие шторки без «Применить» возвращает фильтры и адрес` — задача 5.
5. **Профиль с `?tab=docs` и длинными разделами**: страница прокручивается к разделу, активная вкладка якорной навигации следует прокрутке, компактная липкая панель появляется только после ухода шапки и не ловит фокус, пока скрыта. Тесты `?tab= прокручивает к разделу и отмечает вкладку` и `липкая панель inert, пока шапка видна` — задача 7.

---

### Task 1: Тексты каталога и профиля

**Files:**
- Modify: `apps/web/messages/{en,ru,kk}.json` — ключи `portal.catalogue.*`, `portal.company.*`, дополнения `portal.ui.*`
- Test: `apps/web/test/portal-messages.test.ts` (дополнить)

**Interfaces:**
- Produces (имена групп ключей, которыми пользуются задачи 2–8; внутри группы ключи называются по смыслу строки, на английском, camelCase):
  - `portal.ui`: `filters` («Фильтры», `mobileOperator.filters`), `filtersCount` («Фильтры ({count})», `common.filters` прототипа), `copyLabel` («Скопировать {name}»).
  - `portal.catalogue`: `title` («Производители»), `subtitle` (`{count, plural, …}` с `{total}`, строка `{count} компаний в выборке` словаря, `locales/operator.js:1574`), `subscribe`, `export`, `copyLink` (ru/kk/en — значения существующих `catalog.copyLink`), `search` (плейсхолдер «Найти по названию или БИН»), `searchLabel` («Название или БИН»), `region`, `group`, `groupValue` («Группа {group}»), `type`, `certificate`, `certificateAll`, `survey`, `surveyAny`, `surveyYes`, `surveyNo`, `tierLabel` («Уровень»), `tierAll`, `tier.tier_1` («Tier 1»), `tier.tier_2` («Tier 2»), `more` («Ещё фильтры»), `less` («Скрыть фильтры»), `moreSummary` («Ещё фильтры: {summary}»), `advancedGroup` («Дополнительные фильтры»), `tnvedPrefix`, `kpvedPrefix`, `codePlaceholder` («Введите начало кода»), `cooperation` («Сотрудничество с операторами»), `cooperationAny`, `cooperationHas`, `cooperationNo`, `headcountMax` («Численность персонала — до»), `headcountMaxPlaceholder` («Без ограничения»), `headcountError` («Укажите целое неотрицательное число»), `certificateUntil` («Сертификат действует до»), `unifiedRegister`, `unifiedAny`, `unifiedIn`, `unifiedNo`, `verifiedOn` («Дата проверки IMBC»), `resetAdvanced` («Сбросить доп. фильтры»), `inactive` («Показать неактивные»), `fresh` («Актуальность»), `sortPrefix` («Сортировка: {label}»), `columns.{name,region,product,verification,certificates,fresh}`, `verified` («Проверен»), `surveyed` («Обследован IMBC»), `moreRegions` («Ещё регионов: {count}»), `moreProducts` («Ещё позиций: {count}»), `updated` («Обновлено {date}»), `freshActive` («Данные актуальны»), `freshOutdated` («Требуется обновление»), `freshUnresponsive` (значения существующих `catalog.status.unresponsive`), `emptyTitle` («Производители не найдены»), `emptyHint` («Измените запрос или условия фильтрации»), `selectionChip` («{label}: {value}»), `removeChip` («Сбросить: {label}»), `codesLine` («ТН ВЭД {code}»), `export.{title,companies,rows,format,hint,submit,submitting,empty,failed}` («Выгрузить производителей», «Компании», «Строки файла», «Формат файла», «Одна строка файла — одна товарная позиция», «Сформировать файл», «Формирование», «В этой выборке нет продукции для выгрузки», «Не удалось сформировать файл. Повторите попытку»).
  - `portal.company`: `breadcrumbs` («Хлебные крошки»), `root` («Производители»), `sections` («Разделы профиля»), `tab.{about,products,production,docs,contacts}` («Сведения», «Продукция», «Производство», «Документы», «Контакты»), `tabCount` («{label} ({count})»), `requestData` («Запросить данные»), `downloadPdf` (`readWorkspace.downloadPdf`), `notFound` (`readWorkspace.companyNotFound`), `backToCatalogue` (`readWorkspace.backToCatalogue`), `work` («Работа с компанией»), `verifiedImbc` («Проверен IMBC»), `eondirisData` («Данные e-Ondiris»), `surveyNotDone` («Обследование IMBC не проводилось»), карточки `card.{company,category,legal,eondiris,production,documents,contacts}` и подписи строк `kv.*` — дословно из `profileOverview`/`profileProduction`/`profileDocuments`/`profileContacts` (перечень строк — в таблицах соответствий задачи 8), `adataSource` («Источник юридических сведений: Adata»), `staffTotal` («{count} всего»), `productCount`, `documentCount`, `contactCount` (ICU plural, формы из `profileCount` прототипа: позиция/позиции/позиций, документ/документа/документов, контакт/контакта/контактов), `productsEmpty` («Продукция не добавлена»), `documentsEmpty` («Документы пока не загружены»), `contactsEmpty` («Контакты пока не добавлены»), `galleryEmpty` («Фотографии пока не добавлены»), `galleryOpen` («Открыть изображение: {name}»), `galleryPrev`, `galleryNext`, `validUntil` («Действует до {date}»), `validityNone` («Срок действия —»), `fileUnavailable` («Файл недоступен»), `fileUnavailableHint` («Версия документа для этой компании пока недоступна»), `download` («Скачать»), `contactUnavailable` («Контакт недоступен»), `write` («Написать»), `copy` («Копировать»), `focal` (`manufacturer.profile.focal`), `showAllContacts` («Показать все контакты (ещё {count})»), `collapse` («Свернуть»), `productDetails` («Продукция»), `productType` («Товарный вид»), `productRegion` («Регион производства»), `capacity` («Мощность»).
- Решение плана: ru-строка подзаголовка получает формы one/few/many (`компания/компании/компаний`), хотя прототип пишет «компаний» при любом числе; kk и en — из той же строки словаря (`{count} компания іріктелді`, `{count} companies in the selection`, en one — `company`). Иначе по-русски «1 компаний».

- [ ] **Step 1: Дополнить тест `portal-messages.test.ts`:** `it("ключи каталога и профиля на трёх языках")` — наборы `portal.catalogue.*` и `portal.company.*` совпадают в kk/ru/en, значения непустые, плейсхолдеры (`{count}`, `{total}`, `{date}`, `{label}`, `{name}`, `{group}`, `{summary}`, `{value}`, `{code}`) совпадают по набору в трёх языках; `it("строки дословно по прототипу")` — `ru.portal.catalogue.title === "Производители"`, `en.portal.catalogue.emptyTitle === "No Manufacturers Found"`, `kk.portal.catalogue.freshActive === "Деректер өзекті"`, `en.portal.company.requestData === "Request Information"`, `kk.portal.company.sections === "Профиль бөлімдері"`; `it("нет форматирования чисел и дат в сообщениях")` для новых групп (`#`, `, number`, `, date` отсутствуют).
- [ ] **Step 2: Запустить** `pnpm --filter @imbc/web exec vitest run portal-messages` — FAIL.
- [ ] **Step 3: Перенести строки.** Источник kk/en: `js/locales/operator.js` (строки `[ru, kk, en]`), `js/i18n.js` (`readWorkspace`, `rowActions`, `common`), `js/mobile.js` (`mobileOperator`). Где строки нет ни в одном словаре — она не добавляется в `portal.*`, а берётся из существующего пространства (задачи называют ключ).
- [ ] **Step 4: Запустить** тот же тест и `pnpm --filter @imbc/web exec vitest run messages i18n` — PASS; `pnpm --filter @imbc/web typecheck` — PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/web/messages/en.json apps/web/messages/ru.json apps/web/messages/kk.json apps/web/test/portal-messages.test.ts
git commit -m "feat(web): тексты каталога и профиля компании на трёх языках (LANG-02, OPR-06, OPR-10)

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

### Task 2: Общие части: телефон, копирование, доработки набора

**Files:**
- Create: `apps/web/src/portal/ui/use-small-screen.ts`, `apps/web/src/portal/ui/mobile-cards.tsx`, `apps/web/src/portal/ui/mobile-filter-drawer.tsx`, `apps/web/src/portal/ui/copy-value.tsx`
- Modify: `apps/web/src/portal/ui/row-menu.tsx` (проп `fa`, `fv`), `apps/web/src/portal/ui/choice.tsx` (проп `extraClass`), `apps/web/src/portal/ui/facet-panel.tsx` и `filter.tsx` (внешний поиск), `apps/web/src/portal/ui/button.tsx` (экспорт `buttonClass`)
- Create test support: `apps/web/test/support/media.ts`
- Test: `apps/web/test/portal-mobile.test.tsx`; дополнить `apps/web/test/portal-filters.test.tsx`, `apps/web/test/portal-ui-basics.test.tsx`

**Interfaces:**
- Produces:
  - `SMALL_SCREEN_QUERY = "(max-width: 768px)"` и `useSmallScreen(): boolean` (`useSyncExternalStore` поверх `matchMedia`, серверное значение `false`). Порог включительный, как `smallScreen` прототипа (не `useIsMobile`, у него 767 px).
  - Тестовая поддержка `mockSmallScreen(matches: boolean): { set(matches: boolean): void }` — подменяет `window.matchMedia` для `SMALL_SCREEN_QUERY` и шлёт `change`.
  - `MobileCardList({ children, label? }: { children: ReactNode; label?: string })` → `ul.mobile-card-list[role=list]`.
  - `MobileRowCard(props: MobileRowCardProps)` — перенос `renderCard` (`js/mobile-cards.js:83-130`): `li.mobile-row-card.card > header.mobile-card-header > h3.mobile-card-heading > (a|button).mobile-card-open | span.mobile-card-identity` (аватар, `span.mobile-card-title > [span.mobile-card-identifier] + span`, значок `caret-right` только у кнопки/ссылки открытия), затем `div.mobile-card-statuses` (не больше двух плашек + меню строки) и `dl.mobile-card-fields > div.mobile-card-field > dt.mobile-card-label + dd.mobile-card-value > div.mobile-card-value-content`. Пустое значение поля не выводится (как `field`).

    ```ts
    type MobileCardOpen =
      | { to: string; state?: unknown; fa: string; fv: string }          // ссылка React Router
      | { onClick: () => void; fa: string; fv: string };                  // кнопка
    type MobileRowCardProps = {
      title: string; identifier?: string; avatar?: ReactNode; open?: MobileCardOpen;
      badges?: ReactNode[]; menu?: ReactNode;
      fields: { label: string; value: ReactNode }[];
    };
    ```
  - `MobileCardSkeleton({ cards = 3 })` — `MobileCardList` из `li.mobile-row-card.card[aria-hidden=true]` с тремя `span.skeleton.skeleton-line` (перенос `skeletonCard`), обёртка `role="status"` с `aria-label` = `portal.ui.loading`.
  - `MobileCardEmpty({ children })` — `li.mobile-row-card.card` с содержимым пустой ячейки (перенос `emptyCard`).
  - `MobileFilterDrawer(props)` — перенос `mountDrawer`/`openDrawer`/`closeDrawer` и клавиатуры `js/mobile.js`:

    ```ts
    type MobileFilterDrawerProps = {
      scope: string;                       // id шторки: `filter-drawer-${scope}`
      count: number;                       // число в кнопке «Фильтры (n)»
      search: ReactNode;                   // поле поиска; на телефоне переезжает в строку
      extras?: ReactNode;                  // на телефоне — в тело шторки после фильтров (`.catalogue-list-controls`)
      panelProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
      onOpen: () => void;                  // снять снимок состояния
      onApply: () => void;                 // закрыть, оставить изменения
      onCancel: () => void;                // закрыть и вернуть снимок (крестик, фон, Escape)
      onReset: () => void;                 // «Сбросить» в подвале
      children: (search: ReactNode | null) => ReactNode;  // содержимое `.filter-panel`
    };
    ```
    На компьютере: `div.filter-panel {...panelProps}` с `children(search)`, затем `extras`. На телефоне: `div.mobile-filter-row` (обёртка поиска получает класс `mobile-filter-search`; `button.button.button--secondary.mobile-filter-trigger[aria-haspopup=dialog][aria-controls][aria-expanded]` со значком `funnel`, `span.mobile-filter-label`, `span.mobile-filter-count[aria-hidden][hidden при 0]`; `aria-label` = `portal.ui.filtersCount` только при `count > 0`), затем `div.filter-panel.mobile-filter-panel#filter-drawer-{scope}` с `header.mobile-filter-header.mobile-filter-chrome` (`h2#filter-drawer-{scope}-title`, кнопка-крестик `button.button.button--ghost`, `aria-label` = `portal.ui.close`), `div.mobile-filter-body` (`children(null)` + `extras`), `footer.mobile-filter-footer.mobile-filter-chrome` (`button.button.button--secondary.mobile-filter-reset`, `button.button.button--primary.mobile-filter-apply`). Открытая: класс `mobile-filter-drawer`, `data-open="true"`, `role="dialog"`, `aria-modal="true"`, `aria-labelledby`; фон `div.mobile-filter-backdrop[aria-hidden=true][data-open=true]` порталом в `document.body`; на `body` — класс `mobile-filter-open`. Фокус при открытии — на крестик, после закрытия — на кнопку-триггер. Escape закрывает с `onCancel`, если не открыта панель выбора (`#final-popover [data-final-pop]`); Tab циклится внутри шторки (или внутри открытой панели выбора вне её). Переход на компьютерную ширину при открытой шторке — `onCancel`.
  - `useCopyValue(): (text: string) => Promise<void>` — перенос `F.copy`: `navigator.clipboard.writeText`, при отказе — `textarea` + `execCommand('copy')`; тост `portal.ui.valueCopied` / `portal.ui.copyFailed` (тип `error`) через `toast()` из `toast-store`.
  - `CopyValue({ value, label }: { value: string | null; label: string })` — перенос `copy()` (`shared-views.js:2773`): `span.inline-flex.items-center.gap-1.min-w-0 > span.text-xs.text-slate-500.tabular-nums.break-all` + `GhostButton icon="copy" data-fa="copy" data-fv={value} label={t("copyLabel", { name: label })}`; пустое значение — `span.catalogue-missing.text-xs.font-normal.text-slate-400` «—».
  - `buttonClass({ primary?, danger?, small? }): string` — тот же набор классов, что у `Button` (для ссылок-кнопок; `Button` переходит на неё).
  - `RowMenu({ name, items, fa?, fv? })` — `fa`/`fv` ставятся на кнопку `RowMenuButton` как `data-fa`/`data-fv` (перенос `F.rowMenuButton(action, id, name)`).
  - `Choice({ …, extraClass? })` — класс кнопки `filter-btn ${extraClass}` (для `filter-btn sort-control`).
  - `FacetPanel`/`Filter`: необязательные `query?: { value: string; onChange: (q: string) => void }` и `status?: string`. С `query` панель не фильтрует варианты сама (поиск на сервере), поле поиска управляется извне; `status` выводится вместо «Ничего не найдено» и строкой под списком, если задан (загрузка, ошибка, «введите название…»).

- [ ] **Step 1: Написать падающие тесты** `portal-mobile.test.tsx`:
  - `MobileRowCard повторяет разметку renderCard` — классы и вложенность (`li.mobile-row-card.card > header.mobile-card-header > h3.mobile-card-heading > a.mobile-card-open[data-fa][data-fv]`), не больше двух плашек в `.mobile-card-statuses`, меню строки последним, пустое поле не выводится, у ссылки `href` из `to`.
  - `MobileCardSkeleton — три карточки с тремя линиями, role=status`.
  - `useSmallScreen следует matchMedia, включая 768 px` — `mockSmallScreen(true)` → `true`; `set(false)` → перерисовка с `false`.
  - `шторка: Фильтры (n), открытие, фокус, Escape и фон отменяют` — на телефоне кнопка с `aria-label` «Фильтры (2)», клик → `role=dialog`, `aria-modal`, фокус на крестике, `body.mobile-filter-open`; Escape → `onCancel` один раз, фокус на кнопке; клик по `.mobile-filter-backdrop` → `onCancel`; «Применить» → `onApply`; «Сбросить» → `onReset`, шторка открыта.
  - `шторка: Escape при открытой панели выбора закрывает только панель` — смонтированный `FilterChoice` внутри шторки открыт, Escape → `onCancel` не вызван.
  - `шторка на компьютере — обычная .filter-panel с поиском внутри`.
  - В `portal-ui-basics.test.tsx`: `CopyValue копирует и сообщает` (успех — тост «Значение скопировано», отказ clipboard и `execCommand` → тост ошибки), `RowMenu ставит data-fa и data-fv на кнопку`, `Choice с extraClass`.
  - В `portal-filters.test.tsx`: `Filter с внешним поиском не фильтрует варианты и показывает статус`.
- [ ] **Step 2: Запустить** `pnpm --filter @imbc/web exec vitest run portal-mobile portal-ui-basics portal-filters` — FAIL.
- [ ] **Step 3: Реализовать** перечисленное в Interfaces. `MobileFilterDrawer` не хранит состояние фильтров: снимок и откат — у вызывающего (`onOpen`/`onCancel`).
- [ ] **Step 4: Запустить** тот же набор — PASS; затем проверки из Global Constraints — PASS (существующие тесты набора не меняются, кроме добавленных).
- [ ] **Step 5: Commit** — `feat(web): карточки и шторка фильтров для телефона, копирование значения (NFR-14)`; в теле — результат запроса к реестру shadcn (sheet, drawer: обёртки ломают `#main-content .mobile-filter-drawer`, не взяты).

### Task 3: API — сводка продукции в строке публичной выдачи

**Files:**
- Modify: `packages/contracts/src/catalog.ts` (`catalogProductSummarySchema`, поле в `catalogPublicItemSchema`)
- Modify: `apps/api/src/modules/catalog/catalog.service.ts:160-172` (выборка ветки v2)
- Test: `packages/contracts/test/contracts.test.ts` (unit), `apps/api/test/catalog-full.integration.test.ts` (нужен PostgreSQL 18, README раздел 14)

**Interfaces:**
- Produces:

  ```ts
  export const catalogProductSummarySchema = z.strictObject({
    count: z.number().int().nonnegative(),
    first: z.strictObject({
      nameRu: z.string().nullable(),
      nameEn: z.string().nullable(),
      commodityType: z.strictObject({
        code: z.string(),
        names: z.strictObject({ kk: z.string().nullable(), ru: z.string().nullable(), en: z.string().nullable() }),
      }).nullable(),
    }).nullable(),
  });
  export type CatalogProductSummary = z.infer<typeof catalogProductSummarySchema>;
  // catalogPublicItemSchema: + productSummary: catalogProductSummarySchema.optional()
  ```
- Источник — только `catalog_visible.card` (верифицированная редакция): `count` = длина `card #> '{verifiedSections,products,lines}'` (нет массива — 0); `first` = элемент `0` этого массива (`nameRu`, `nameEn`) или `null`; `commodityType` — элемент `card #> '{verifiedSections,products,selectedReferences,commodityTypes}'` с `id` = `first.commodityTypeId` (`code`, `names`) или `null`. Внутренняя выдача (`view: "internal"`, читает рабочий граф через `catalogInternalCte`) и ветка без v2 поле не получают.
- Решение плана: `contractVersion` остаётся `2`. Выдачу поиска строго разбирает только сам сервис (`catalog.service.ts:172`) и тесты; веб её только типизирует (`catalog-view.tsx:106`); pull API и выгрузки отдают другие схемы (`catalogPullPageSchema`, CSV-контракт DATA-09) и не меняются (OPR-37).
- Решение плана: «Есть Tier 3» и признак AGAR в строку не добавляются (фаза 1б): `catalog_tier3_product` перепроверяется по рабочим таблицам (`agar-cdp-tier3.ts:44-60`).

- Решение контролёра (28.11.2026): задача исполняется в два захода. **3а (сейчас):** схема в `packages/contracts` и unit-тест (шаги 1 и коммит только этих файлов) — задачам 4–8 нужен тип `productSummary?`. **3б (после задачи 8, перед задачей 9):** выборка в `catalog.service.ts` и интеграционные тесты P01–P03 — им нужен PostgreSQL 18, а на рабочей машине нет ни его, ни запущенного Docker; SQL без прогона на базе не коммитится. Пока 3б не сделана, сервер поля не отдаёт, и столбец «Продукция» показывает только строку групп и кода (задача 4 это предусматривает).

- [ ] **Step 1: Unit-тест** в `contracts.test.ts`: `it("публичная строка принимает сводку продукции и без неё")` — `catalogPublicItemSchema.parse` проходит с `productSummary: { count: 0, first: null }`, с полной сводкой и без поля; лишний ключ внутри `first` → ошибка (strict); `internalCatalogItemSchema` с `productSummary` → ошибка.
- [ ] **Step 2: Интеграционные тесты** в `catalog-full.integration.test.ts` (существующие фикстуры профилей и `actors`):
  - `P01 public search item carries the first verified product line and its count from the projection card` — у оператора `items[0].productSummary` = `{ count: <число строк продукции фикстуры>, first: { nameRu, nameEn, commodityType: { code, names } } }`; страница проходит `catalogPublicPageSchema.parse`.
  - `P02 a working products draft does not change the summary until it is verified` — после сохранения рабочего черновика раздела «Продукция» без проверки `productSummary` не меняется.
  - `P03 internal staff search has no product summary` — у эксперта (`view: "internal"`) ключа нет.
- [ ] **Step 3: Запустить** `pnpm --filter @imbc/contracts test` — FAIL; `TEST_DATABASE_URL=… pnpm --filter @imbc/api exec vitest run test/catalog-full.integration.test.ts` — FAIL (без `TEST_DATABASE_URL` тесты пропускаются: это не прохождение).
- [ ] **Step 4: Реализовать** схему и подзапрос в выборке v2 (`productSummary: sql<CatalogProductSummary>\`…\``, `jsonb_build_object`), без новых таблиц и индексов.
- [ ] **Step 5: Запустить** `pnpm --filter @imbc/contracts test`, `pnpm --filter @imbc/api typecheck`, `pnpm --filter @imbc/api exec vitest run test/catalog.http.test.ts test/company.http.test.ts test/catalog.test.ts` (unit/http, без БД) — PASS; интеграционный `catalog-full` и `catalog.integration` с `TEST_DATABASE_URL` — PASS.
- [ ] **Step 6: Commit** — `feat(api): сводка продукции в строке публичного каталога из проекции (OPR-06)`.

### Task 4: Страница каталога — шапка, результаты, сортировка, страницы, состояния

**Files:**
- Create: `apps/web/src/features/catalogue/{catalogue-page.tsx,use-catalogue-search.ts,catalogue-table.tsx,catalogue-cells.tsx,catalogue-labels.ts,catalogue-filters.ts}`
- Modify: `apps/web/src/routes/app/catalog.tsx` (рендерит `CataloguePage`), `apps/web/src/lib/catalog-params.ts` (`pageSize`)
- Test: `apps/web/test/catalog.test.tsx`, `apps/web/test/catalog-params.test.ts` (правка селекторов и ожиданий), новый `apps/web/test/catalogue-table.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`portal.catalogue.*`), Task 2 (`CopyValue`, `RowMenu fa/fv`, `MobileCardList`, `MobileRowCard`, `MobileCardSkeleton`, `MobileCardEmpty`, `useSmallScreen`), Task 3 (`productSummary?`), набор `portal/ui` (`PortalPageTitle`, `Badge`, `CompanyLogo`, `SortGlyph`, `Pagination`, `EmptyFiltered`, `ErrorState`, `SkeletonTable`, `linkClass`).
- Produces:
  - `catalogParsers.pageSize = parseAsNumberLiteral([10, 20, 50, 100] as const)` (без умолчания; неизвестное значение отбрасывается, как `tier_3`), ключ стоит сразу после `page`.
  - `type CatalogueFilters = inferParserType<typeof catalogParsers>`.
  - `useCatalogueSearch({ session, identity, proof, authority })` — перенос `CatalogResults` (`catalog-view.tsx:82-152`) без изменения логики, кроме размера страницы:

    ```ts
    type CatalogueSearch = {
      filters: CatalogueFilters;
      set(patch: Partial<CatalogueFilters>, options?: { history?: "push" | "replace" }): void; // page → 1, если не задан
      setText(patch: Partial<CatalogueFilters>, options?: { history?: "push" | "replace" }): void; // debounce 350 мс
      reset(): void;                       // setFilters(null)
      query: string;                       // в API: serializeCatalog({ ...loadCatalog(search), pageSize: pageSize })
      shown: string;                       // serializeCatalog(filters): адрес, который видит пользователь
      valid: boolean;
      pageSize: 10 | 20 | 50 | 100;        // filters.pageSize ?? (useSmallScreen() ? 10 : 20)
      result: UseQueryResult<CatalogPage | InternalCatalogPage>;  // ключ ["catalog", identity, proof, query], gcTime 0
      ready: boolean;                      // условие нынешнего CatalogDownloadAction (catalog-view.tsx:286-287), где shown заменён на
                                           // serializeCatalog({ ...filters, pageSize }): valid && он === query && isSuccess && fetchStatus idle && !isPlaceholderData
      requestAuthority: CatalogAuthority;
    };
    ```
    Цель выгрузки и подписки — `query` (как сейчас `target={query}`): лишний `pageSize` в теле безвреден, `createExportSubscriptionSchema` отбрасывает `page`/`pageSize` (`export-subscriptions.ts:26-27`).
  - `useCatalogueLabels(authority: CatalogAuthority, role: Role): { region(code: string): string; certificate(code: string): string; regionOptions: FilterOption[]; certificateOptions: FilterOption[] }` — справочники `region` и `certificate_type` через `readCatalog` (`/v1/dictionaries/{code}/choices?lang&q=&pageSize=100`), ключи `["catalog", identity, proof, "dictionary", code, locale]`, `gcTime: 0`; неизвестный код подписывается самим кодом. Варианты региона — коды из `GET /v1/dashboard` (`byRegion`, как сейчас) с подписями справочника; у роли без `dashboard.read` (эксперт) — все записи справочника.
  - `catalogue-filters.ts` (чистые функции, задача 5 их использует): `catalogueFilterCount(f: CatalogueFilters): number` (значения массивов поштучно, скаляры по одному; не считаются `q`, `sort`, `page`, `pageSize`), `advancedCount(f): number` (по одному на заданный ключ из `tnved, kpved, oked, worksWith, headcountMin, headcountMax, certValidUntil, certAnyStatus, unifiedRegister, verifiedFrom, verifiedTo, updateStatus`), `cooperationOf(worksWith): "any" | "has" | "no" | ""`, `worksWithFor(value: "any" | "has" | "no"): CatalogueFilters["worksWith"]`, `inactiveShown(updateStatus): boolean`, `toggleInactive(updateStatus, show: boolean): CatalogueFilters["updateStatus"]`.
  - `CataloguePage()` — гейты сеанса из `CatalogView` (`catalog-view.tsx:60-80`) без изменений; `CatalogueWorkspace` с `key={identity}`; корень `section[data-screen="OP-02"].space-y-5`; `PageTitle` = `portal.catalogue.title`; `PortalPageTitle` (title, `subtitle` = `portal.catalogue.subtitle`, `actions` — слот задачи 6).
  - `CatalogueTable(props: CatalogueTableProps)` с

    ```ts
    type CatalogueTableProps = {
      data: CatalogPage | InternalCatalogPage | undefined;  // undefined — загрузка
      error: boolean; onRetry: () => void;
      search: string;                                      // location.search для state.from
      labels: ReturnType<typeof useCatalogueLabels>;
      role: Role;
      sort: CatalogueFilters["sort"]; onSort: (sort: CatalogueFilters["sort"]) => void;
      page: number; pageSize: 10 | 20 | 50 | 100;
      onPage: (page: number) => void; onPageSize: (size: 10 | 20 | 50 | 100) => void;
      onReset: () => void;
    };
    ```
    — перенос `catalogueSortableTable` + `catalogueTable`: `div.imbc-card.overflow-hidden > div.w-full.overflow-x-auto.thin-scroll > table.data-table.catalogue-table.w-full.border-collapse.text-left`, `colgroup` 22/12/18/15/12/14/7, заголовки по `catalogueSortFields`, `F.rowActionsHeader`, `tbody.divide-y.divide-slate-100.text-[13px].tabular-nums`, подвал `Pagination scope="catalogue"`. Таблица рисуется вручную, а не `DataTable`: у `DataTable` нет класса `catalogue-table`, свой отступ первой ячейки и циклическая смена направления.
- Соответствие «ячейка прототипа → данные» (строка `CatalogPage["items"][number]` или внутренняя):

  | Ячейка | Прототип | Наши данные |
  | --- | --- | --- |
  | Компания | `F.logo(m)`, `companyLink`, `copy(m.bin)` | `CompanyLogo name={nameRu}`; `Link.font-medium.text-primary.hover:underline.text-left[data-fa=company-open][data-fv="{profileId}\|about"]` → `/companies/{profileId}`, `state: { from: search }`, текст `nameRu`; под ней `div.text-xs.text-slate-500.mt-0.5` с `nameEn`, если отличается (отступление: сегодня строка показывает оба названия); `div.mt-1 > CopyValue value={bin} label="БИН"` |
  | Регион | `regions[0]` + «Ещё регионов: N» | `regions ?? [region]` → `labels.region(code)`; пусто — «—» |
  | Продукция | `products[0].type`, `catalogue-product-description` (название, если отличается от вида), «Ещё позиций: N» | `productSummary.first.commodityType` → `entryDisplayName(names, locale, code)`; название — `nameEn` для en, иначе `nameRu` (с запасным вторым); «Ещё позиций: count−1» — `Link` с `linkClass + " text-xs mt-1"` на `/companies/{id}?tab=products`; затем всегда `div.text-xs.text-slate-500.mt-0.5` «Группа A, B · ТН ВЭД 7208» из `commodityGroups` и `mainTnved` (отступление: OPR-06 требует групп и основного кода в выдаче). Без `productSummary` (сотрудники, ветка без v2) — только эта строка |
  | Проверка и Tier | `Badge` «Проверен» success, `Badge` tier info, `catalogue-verification-detail` «Обследован IMBC» | «Проверен» — у публичной строки всегда, у внутренней при `verifiedAt !== null`; tier → `portal.catalogue.tier.{tier}` (у внутренней `null` → без плашки); «Обследован IMBC» при `siteSurveyed === true` |
  | Сертификаты | ссылка на раздел документов | `certificateTypes.map(labels.certificate).join(", ")` ссылкой на `/companies/{id}?tab=docs`; пусто — «—» |
  | Актуальность | `stateBadge`, «Обновлено <date>» | `updateStatus`: active → success `freshActive`, outdated → warning `freshOutdated`, unresponsive → warning `freshUnresponsive` (отступление ради UPD-06: прототип пишет «Требуется обновление» и для «без ответа»); `null` → «—»; `div.catalogue-update-date` «Обновлено {date}» из `verifiedAt` (`usePortalFormat().date`); при `pendingChanges` — ещё `div.catalogue-update-date` с `catalog.pending` (OPR-11) |
  | Действия | `F.rowMenuButton('company-menu', id, name)` | `RowMenu fa="company-menu" fv={profileId} name={nameRu}`: `company-open` «Открыть профиль» (`identification-card`) → `navigate("/companies/{id}", { state: { from: search } })`; `profile-request` «Запросить данные» (`chat-circle-text`) — только `role === "operator" && can(role, "operator_request.send")` и не на телефоне → `navigate("/operator/requests/manufacturer?profile={id}", { state: { from: "/catalog" + search } })` |
- Сортировка (только что умеет API): заголовки «Компания» → `name`, «Регион» → `region`, «Актуальность» → `verified_at`; «Продукция», «Проверка и Tier», «Сертификаты» — обычные `th` без кнопки. Направление фиксировано сервером (`catalogOrder`, `catalog.service.ts:72-79`): `aria-sort` ascending у name/region, descending у verified_at; повторный щелчок по активному заголовку ничего не меняет. DELTA.
- Решение плана: «Обновлено» в столбце «Актуальность» — дата верификации (`verifiedAt`): данные карточки меняются только проверкой IMBC, отдельной даты обновления профиля в проекции нет.
- Решение плана: состояния. Загрузка — `SkeletonTable rows={6} columns={7}` (на телефоне `MobileCardSkeleton`); ошибка запроса — `ErrorState onRetry={() => result.refetch()}`; пустой результат — `EmptyFiltered scope="catalogue" title={emptyTitle} subtitle={emptyHint} onReset={reset}` в ячейке `td[colspan=7]` (на телефоне в `MobileCardEmpty`); сеанс не подтверждён — прежние `<p role="status">` / `<p role="alert">` + «Повторить» из `CatalogResults`, оформленные `ErrorState`; неверные фильтры — `<p role="alert">` с `catalog.filters.invalid` над таблицей (OPR-08 различает пусто и ошибку).
- Телефон: вместо таблицы `div.imbc-card.overflow-hidden > div.w-full.overflow-x-auto.thin-scroll[data-mobile-cards-viewport] > MobileCardList`, `Pagination` подвалом. Карточка — перенос `catalogueCard`: `title` — `nameRu`, `avatar` — `CompanyLogo`, `open` — ссылка `company-open`, плашки — актуальность и «Проверен», поля «БИН» (`CopyValue`), «Регион», «Продукция» (только первая строка ячейки), меню строки.
- Пока фильтры прежние: до задачи 5 над результатами остаётся нынешняя строка фильтров (`MultiPick`, `CatalogDictionaryPick`, `CatalogAdvancedFilters`, селекты из `catalog-view.tsx:162-304`), перенесённая в `CatalogueWorkspace` как есть, чтобы тесты фильтров оставались зелёными. `catalog-view.tsx` после переноса удаляется, если на него никто не ссылается.

- [ ] **Step 1: Обновить тесты под новую разметку, сохранив поведение** (`catalog.test.tsx`): заголовок `ru.portal.catalogue.title`; «фильтры из адреса уходят в API тем же query string» → запрос = адрес + `&pageSize=20` в порядке ключей сериализатора; `KEYS_WITHOUT_CONTROL = []`, `SAMPLES.pageSize = "50"`; «дата верификации — в формате языка» → в ячейке «Актуальность» строка `Обновлено 12.11.2026` (портал форматирует `dateNumeric`, правило фазы 0а), `Steel LLP`, БИН, статус и `catalog.pending` в строке; «пустой результат отличается от ошибки; постраничный переход» → `Pagination` («1 / 3», кнопка «Следующая страница»), пустой результат — `emptyTitle` и кнопка «Сбросить фильтры», ошибка — `role=alert` + «Повторить»; «колонка «Тир»…» → в ячейке «Проверка и Tier» у каждой строки, включая unresponsive, плашка `Tier 1`/`Tier 2`; «скелет на всю ширину» → `SkeletonTable` с семью колонками; «ссылка из строки каталога…» — без изменений поведения (ссылка `nameRu`, `href`, возврат фильтров); «shows the main product code and site survey» → строка «Группа A, B · ТН ВЭД 7208» и «Обследован IMBC».
- [ ] **Step 2: Новые тесты** `catalogue-table.test.tsx`:
  - `pageSize по умолчанию уходит в API, но не в адрес` (Review Focus 1) — `/catalog?region=KZ-ATY` → запрос `…?region=KZ-ATY&pageSize=20`, `location.search` без `pageSize`; с `mockSmallScreen(true)` → `pageSize=10`.
  - `выбранный размер страницы попадает в адрес и в ссылку` — выбор 50 в `Pagination` → `?pageSize=50`, `page` сброшен, запрос с `pageSize=50`; `/catalog?pageSize=30` → параметр отброшен, запрос с `pageSize=20`.
  - `ячейки по прототипу` — регион подписан справочником («Атырауская область» вместо `KZ-ATY`) и «Ещё регионов: 1»; продукция: вид из `productSummary`, название подзаголовком, «Ещё позиций: 2» ведёт на `/companies/{id}?tab=products`; сертификаты подписаны справочником и ведут на `?tab=docs`; без `productSummary` — только строка групп и кода.
  - `сортировка по заголовкам — только поддержанные API` — у «Компания», «Регион», «Актуальность» кнопки с `aria-sort`; клик по «Регион» → `sort=region`; у «Продукция» кнопки нет.
  - `меню строки: «Запросить данные» у оператора, нет у наблюдателя и эксперта` (GEN-08) — у оператора пункт ведёт на `/operator/requests/manufacturer?profile={id}`; у наблюдателя и эксперта пункта нет; у оператора на телефоне пункта нет.
  - `внутренняя выдача эксперта: пустые tier и updateStatus — «—», без «Проверен» при verifiedAt null`.
  - `телефон: карточки вместо таблицы` — `mockSmallScreen(true)`: в `#main-content` нет `table`, есть `ul.mobile-card-list > li.mobile-row-card`, ссылка открытия ведёт на профиль, поле «БИН» с кнопкой копирования.
  - `эксперт без dashboard.read получает регионы из справочника`.
- [ ] **Step 3: Запустить** `pnpm --filter @imbc/web exec vitest run catalog catalogue-table catalog-params` — FAIL.
- [ ] **Step 4: Реализовать** по Interfaces.
- [ ] **Step 5: Запустить** тот же набор и `catalog-downloads dashboard` — PASS (у `catalog-downloads` правятся только ожидания `pageSize` в URL запроса поиска, если они есть); затем проверки из Global Constraints — PASS.
- [ ] **Step 6: Строки в `delta-v1.4.md`** (DELTA): OPR-06 — в выдаче нет отдельных столбцов БИН/групп/основного кода/даты верификации: БИН — фишка под названием, группы и код — строкой в «Продукция», дата — «Обновлено» в «Актуальность»; сортировка — только по названию, региону и дате верификации, без «Рекомендуемые» и сортировок прототипа по продукции, Tier, сертификатам и актуальности (их нет в API); вид «Карточки» каталога (с галереей) не перенесён — в выдаче нет изображений. В «Отличия от прототипа»: второе название под ссылкой, строка групп и кода, отдельная плашка «без ответа».
- [ ] **Step 7: Commit** — `feat(web): каталог производителей — таблица, страницы и состояния по утверждённому дизайну (OPR-05, OPR-06, OPR-08)`.

### Task 5: Каталог — панель фильтров, «Ещё фильтры», переключатель, шторка

**Files:**
- Create: `apps/web/src/features/catalogue/{catalogue-toolbar.tsx,catalogue-advanced.tsx,catalogue-chips.tsx}`
- Modify: `apps/web/src/features/catalogue/catalogue-page.tsx`
- Delete: `apps/web/src/routes/app/catalog-pickers.tsx`, `apps/web/src/routes/app/catalog-advanced-filters.tsx`, когда на них никто не ссылается (`catalog-view.tsx` удалён в задаче 4). `filter-select.tsx` остаётся: его использует `routes/app/references.tsx:35`.
- Test: `apps/web/test/catalog.test.tsx` (селекторы), новый `apps/web/test/catalogue-filters.test.tsx`

**Interfaces:**
- Consumes: Task 4 (`useCatalogueSearch`, `useCatalogueLabels`, функции `catalogue-filters.ts`), Task 2 (`MobileFilterDrawer`, `Filter` с внешним поиском, `Choice extraClass`), набор (`Filter`, `FilterChoice`, `Choice`, `InlineReset`, `inputClass`, `Button`, `Icon`).
- Produces: `CatalogueToolbar({ search: CatalogueSearch, labels })` — перенос `F.views.op02` от `div.filter-panel[data-catalogue-toolbar]` до `catalogueSelectionChips()` (`shared-views.js:3217-3252`):
  - `div.filter-row-primary[data-catalogue-toolbar-row=1]`: поле поиска (разметка прототипа `div.relative.min-w-0 > i.ph.ph-magnifying-glass… + input[type=search][maxlength=200]`, не `SearchInput`: у него другая обёртка) → `q` через `setText`; `Filter id="catalogue|region"` (варианты `labels.regionOptions`), `Filter id="catalogue|group"` (A–E, «Группа X»), `Filter id="catalogue|type"` — справочник `commodity_type` с поиском на сервере (`query`/`status` из задачи 2; логика запросов и сохранения выбранных кодов вне страницы результатов — перенос `CatalogDictionaryPick`, `catalog-pickers.tsx:84-130`).
  - `div.filter-row-secondary[data-catalogue-toolbar-row=2]`: `FilterChoice id="catalogue-cert-select"` (пустое «Все» + `labels.certificateOptions`) → `cert = value ? [value] : []`; `FilterChoice id="catalogue-survey-select"` (`""`/`yes`/`no` → `surveyed` `null`/`true`/`false`); `FilterChoice id="catalogue-tier-select"` (`""`/`tier_1`/`tier_2`) → `tier`; кнопка `#catalogue-more-button.filter-btn.filter-more-button[data-extra-count][aria-expanded][aria-controls=catalogue-advanced-collapse][data-fa=catalogue-more]` (`funnel`, подпись «Ещё фильтры»/«Скрыть фильтры», `span.filter-count-badge` с `advancedCount`, `title` со сводкой, шеврон `span.catalogue-more-chevron`).
  - `CatalogueAdvanced` — перенос `catalogueAdvanced` (`shared-views.js:3114-3145`): `#catalogue-advanced-collapse.catalogue-advanced-collapse[data-open][aria-hidden][inert когда закрыт] > .catalogue-advanced-clip > #catalogue-advanced-panel.catalogue-advanced-panel[role=group][aria-label] > .catalogue-advanced-grid` из полей `div.catalogue-advanced-field > label[for] + элемент + p.text-xs.text-red-700[data-advanced-error][role=status]`, затем `.catalogue-advanced-footer` с «Сбросить доп. фильтры» (`catalogue-reset-advanced`), если есть заданные. Открыт сразу, если в адресе есть хоть один расширенный ключ (как `CatalogAdvancedFilters`).
  - Строка `div.catalogue-list-controls`: слева переключатель `button.catalogue-switch[role=switch][aria-checked][aria-label][data-fa=catalogue-inactive] > span.catalogue-switch-thumb` + подпись, `InlineReset scope="catalogue"`; справа `div.catalogue-view-controls` — `Choice id="catalogue-sort-select" extraClass="sort-control"` с `iconSvg={<SortGlyph direction={…} size={16} />}` и подписью «Сортировка: …». Переключатель вида «Таблица/Карточки» не выводится.
  - `CatalogueChips` — `div.catalogue-selection-chips` из `button.catalogue-extra-condition` (`data-fa="catalogue-clear-extra"`, подпись «{label}: {value}», `aria-label` «Сбросить: …», значок `x`): по одному чипу на каждое значение `cert` и `tier`, если их в адресе больше одного (Review Focus 2).
- Соответствие «поле прототипа → параметр API»:

  | Поле прототипа | Параметр | Правило |
  | --- | --- | --- |
  | Поиск | `q` | как сейчас, задержка 350 мс |
  | Регион / Товарная группа / Товарный вид | `region` / `group` / `type` | множественный выбор, OR внутри (OPR-04) |
  | Сертификат (селект) | `cert` | одно значение; несколько из адреса — чипы |
  | Обследование | `surveyed` | Любое / Пройдено / Не пройдено |
  | Уровень | `tier` | Все / Tier 1 / Tier 2 (Tier 3 — фаза 1б) |
  | ТН ВЭД — начало кода | `tnved` | только цифры, до 10 (`catalogFilterFields.tnved`) |
  | КПВЭД — начало кода | `kpved` | цифры и точки, до 12 |
  | Сотрудничество с операторами | `worksWith` | any → `[]`, has → `["1","2","3"]`, no → `["0"]`; другой набор — селект без значения, точные значения видны в поле ниже |
  | Численность персонала — до | `headcountMax` | целое ≥ 0, иначе текст `headcountError` в `[data-advanced-error]` и `aria-invalid`, в адрес не пишется |
  | Сертификат действует до | `certValidUntil` | дата; смысл — «действует не раньше этой даты», как в API (подпись прототипа, смысл прежний) |
  | Единый реестр | `unifiedRegister` | Любое / В реестре / Нет в реестре |
  | Дата проверки IMBC | `verifiedFrom` = `verifiedTo` | одна дата пишет обе границы; показывается, когда они равны |
  | Показать неактивные | `updateStatus` | `inactiveShown`/`toggleInactive` |
  | — (есть в API, нет в прототипе) | `oked`, `headcountMin`, `verifiedFrom`/`verifiedTo` отдельно, `certAnyStatus`, точное `worksWith`, `updateStatus` | внутри «Ещё фильтры» в том же оформлении (`catalogue-advanced-field`): `Filter` ОКЭД с поиском на сервере, поле «Минимальная численность», два поля дат, флажок «Включить истёкшие сертификаты» (`input[type=checkbox].w-3.5.h-3.5.accent-blue-600` в `label.inline-flex.items-center.gap-2`), `Filter` «Сотрудничество с крупными операторами» (`0…3 из 3`), `Filter` «Актуальность» (подписи `catalog.status.*`); подписи — существующие `catalog.filters.*` |
- Решение плана: переключатель «Показать неактивные» включён, когда `updateStatus` пуст или содержит `unresponsive`; выключение пишет `updateStatus` без `unresponsive` (из пустого — `["active","outdated"]`), включение возвращает `unresponsive` (полный набор сворачивается в пустой). По умолчанию переключатель включён, а не выключен, как в прототипе: умолчание без параметра в адресе нельзя превратить в скрытый фильтр, не нарушив правило «запрос = адрес» (OPR-05), и UPD-04/OPR-01 оставляют «без ответа» в выдаче. См. «Вопросы владельцу».
- Решение плана: шторка на телефоне пишет адрес так: первое изменение за сеанс шторки — `history: "push"`, следующие — `"replace"`; отмена возвращает снимок с `"replace"`. Результаты за шторкой обновляются сразу, как в прототипе; «Назад» после сеанса ведёт к состоянию до него.
- Счётчик шторки — `catalogueFilterCount(filters)`. «Сбросить» в шторке оставляет `q` (как `reset()` прототипа для `catalogue`). Строка `.catalogue-list-controls` уходит в тело шторки (`extras`).
- Не переносятся (DELTA): «Проверка Adata» и фильтр «Работа с компанией» (фаза 1в), Tier 3 и чипы AGAR (фаза 1б), чипы `fresh`/`eondiris`/`code` и блок «Другие условия выборки» (в API нет таких параметров).

- [ ] **Step 1: Обновить существующие тесты фильтров** (`catalog.test.tsx`), сохранив поведение: «закодированная запятая» → у `Filter` региона в сводке два значения; «селект показывает подпись…» → `FilterChoice` «Обследование» показывает «Пройдено», «Единый реестр» в «Ещё фильтры» показывает «Любое значение», сортировка — «Сортировка: Компания»; «выбор в селекте меняет адрес и сбрасывает страницу» → «Единый реестр: Нет в реестре» → `?unifiedRegister=false`; «множественный выбор группы» — как было через `FacetPanel`; «фильтр «Тир»…» → селект «Уровень»: варианты «Все», «Tier 1», «Tier 2», выбор Tier 2 при `?tier=tier_1` → `?tier=tier_2`; «неизвестный тир…» — без изменения поведения; «регионы фильтра — из дашборда, по алфавиту» → подписи справочника, порядок по подписи; «selects multiple translated commodity types…» — через `Filter` «Товарный вид» с поиском на сервере; «keeps an invalid copied range visible…» — поле «Минимальная численность» в «Ещё фильтры» (открыты по адресу); «поля поиска следуют адресу…» и «быстрый ввод пяти символов…» — поле поиска прототипа.
- [ ] **Step 2: Новые тесты** `catalogue-filters.test.tsx`:
  - `несколько сертификатов из адреса — чипы, селект заменяет их одним` (Review Focus 2) — `?cert=ISO 9001,API` → два чипа `.catalogue-extra-condition`, клик по чипу API → `?cert=ISO 9001`; выбор «ASME» в селекте → `?cert=ASME`, чипов нет; то же для `?tier=tier_1,tier_2`.
  - `Сотрудничество: has/no/any ↔ worksWith` — выбор «Есть сотрудничество» → `worksWith=1,2,3`; `?worksWith=2` → селект без значения, поле точного числа показывает «2 из 3».
  - `«Показать неактивные» ↔ updateStatus` — по умолчанию включён и параметра нет; выключение → `updateStatus=active,outdated`; включение → параметр снят; `?updateStatus=outdated` → выключен.
  - `«Дата проверки IMBC» пишет обе границы` — `verifiedFrom=verifiedTo=2026-11-12`.
  - `численность «до» с отрицательным числом — ошибка поля, адрес не меняется`.
  - `«Ещё фильтры»: счётчик, aria-expanded, inert закрытой панели; «Сбросить доп. фильтры» снимает только расширенные ключи`.
  - `закрытие шторки без «Применить» возвращает фильтры и адрес` (Review Focus 4) — `mockSmallScreen(true)`, `/catalog?group=A`: открыть, выбрать группу B (результаты перезапрошены с `group=A,B`), Escape → `?group=A`, запрос с `group=A`; затем `router.navigate(-1)` → адрес до открытия каталога, а не `group=A,B`.
  - `шторка: «Фильтры (n)» считает значения, «Сбросить» сохраняет поиск`.
  - `на телефоне кнопки «Выгрузить» и «Создать подписку» скрыты` — у элементов `data-mobile-desktop-only` (CSS скрывает их до 768 px).
- [ ] **Step 3: Запустить** `pnpm --filter @imbc/web exec vitest run catalog catalogue-filters` — FAIL.
- [ ] **Step 4: Реализовать**, затем убрать временную строку старых фильтров из задачи 4 и удалить осиротевшие файлы (`rg "catalog-pickers|catalog-advanced-filters|catalog-view" apps/web/src apps/web/test` — пусто).
- [ ] **Step 5: Запустить** тот же набор — PASS; проверки из Global Constraints — PASS.
- [ ] **Step 6: Строки в `delta-v1.4.md`** (DELTA): OPR-02 — «тип сертификата» и «уровень» выбираются одним значением (селект дизайна); несколько значений из старых ссылок показываются чипами; OPR-03 — «Проверка Adata» и «Работа с компанией» появятся в фазе 1в, Tier 3 и AGAR — в 1б; OPR-01/UPD-04 — «Показать неактивные» по умолчанию включён (решение плана, вопрос владельцу).
- [ ] **Step 7: Commit** — `feat(web): фильтры каталога по утверждённому дизайну и шторка на телефоне (OPR-02, OPR-03, OPR-04, OPR-05, NFR-14)`.

### Task 6: Каталог — действия шапки и диалог выгрузки

**Files:**
- Create: `apps/web/src/features/catalogue/catalogue-export-dialog.tsx`, `apps/web/src/features/catalog-downloads/preview.ts`
- Modify: `apps/web/src/features/catalog-downloads/actions.tsx` (экспорт хука), `apps/web/src/features/catalog-downloads/session-proof.ts` (`readCatalog` с `init`), `apps/web/src/features/export-subscriptions/create-action.tsx` (кнопка-триггер прототипа), `apps/web/src/features/catalogue/catalogue-page.tsx`
- Test: `apps/web/test/catalog-downloads.test.tsx` (селекторы), новый `apps/web/test/catalogue-export.test.tsx`; `apps/web/test/catalog.test.tsx` («Скопировать ссылку»)

**Interfaces:**
- Consumes: Task 4 (`CatalogueSearch.ready`, `.query`, `.shown`, `.requestAuthority`), набор (`Panel`, `Button`, `buttonClass`, `toast`, `Icon`).
- Produces:
  - `readCatalog<T>(client, authority, path, signal, init?: { method: "POST"; json: unknown })` — тот же разбор отказа сеанса, тело — через `api(path, { method, json, … })`.
  - `catalogExportPreviewSchema = z.strictObject({ contractVersion: z.literal(2), rowCount: z.number().int().nonnegative(), profileCount: z.number().int().nonnegative(), snapshotTime: z.iso.datetime(), selectionBasis: z.enum(["visible_verified_products", "internal_matched_profiles_verified_products"]) })` в `preview.ts` (локальная схема веба: в контрактах её нет, ответ — `catalog-delivery.service.ts:41-44`).
  - `previewCatalogExport(client, authority, target: string, signal): Promise<CatalogExportPreview>` — `POST /v1/catalog/exports/preview`, тело — `catalogFilterSchema.parse(Object.fromEntries(new URLSearchParams(target)))`.
  - `useCatalogDownload(me, kind, target, ready, onCardUnavailable?)` — нынешний `useDownload` (`actions.tsx:80-188`) под этим именем, без изменения логики; `start(format)` возвращает `Promise<"saved" | "failed" | "notAvailable" | "stale">`.
  - `CatalogDownloadAction` получает проп `appearance?: "menu" | "profile" | "profileCompact"` (по умолчанию нынешний вид); `kind="catalog"` в каталоге больше не используется.
  - `CatalogueExportButton({ session, target, ready })` — `Button primary icon="download-simple" label={export} data-fa="catalogue-export" data-mobile-desktop-only=""`; виден только при `scopeFor(me, "catalog")` (оператор с `catalog.export` visible, эксперт и директор с `all`). Нажатие: `previewCatalogExport`; `rowCount === 0` → `toast(export.empty, { type: "info" })`, диалог не открывается; иначе `Panel kind="catalogue-export" icon="download-simple" title={export.title}` — тело и подвал по `operator.js:2213-2219`: блок счётчиков «Компании {profileCount}» / «Строки файла {rowCount}», форма `#final-catalogue-export` с `span#export-format-label`, `div[role=radiogroup].subscription-radio-group` из `label.subscription-radio > input[type=radio][name=format] + span` (XLSX, затем CSV; выбран XLSX), `p#catalogue-export-error[role=alert]`, подсказка «Одна строка файла — одна товарная позиция»; подвал — «Отмена» (`data-fa="panel-close"`) и `button[type=submit][form=final-catalogue-export]#catalogue-export-save` «Сформировать файл» (на время — «Формирование», `aria-busy` у формы). Отправка → `start(format)`: `saved` → панель закрыта; `failed` → текст `export.failed` в `#catalogue-export-error`, кнопка снова доступна; `notAvailable`/`stale` → панель закрыта, сообщение `catalogDownload.notAvailable` под кнопкой «Выгрузить», как сейчас.
  - Диалог закрывается сам, если меняется `key` загрузки (`[kind, scope, target]`) или `ready` становится `false` (Review Focus 3).
  - `CreateSubscriptionAction` получает проп `trigger?: "default" | "portal"`; при `"portal"` триггер — `DialogTrigger render={<button type="button" className={buttonClass({})} data-fa="catalogue-subscribe" data-mobile-desktop-only="" />}` со значком `calendar-blank` и подписью `portal.catalogue.subscribe`. Логика, диалог и переход на `/catalog/subscriptions` не меняются (диалог переделывается в фазе 1е).
  - «Скопировать ссылку»: `Button icon="link-simple" label={portal.catalogue.copyLink}` с нынешним обработчиком (`catalog-view.tsx:143-152`), тосты — набора `toast()` с прежними строками `catalog.linkCopied`/`catalog.linkCopyFailed`. Порядок действий шапки: «Скопировать ссылку», «Создать подписку», «Выгрузить».
- Решение плана: ссылка «Подписки» (`catalog-view.tsx:293-295`) из шапки каталога убирается: тот же переход есть в меню Оператора (`portal-nav.ts`, пункт `subscriptions` с тем же условием `subscriptions.manage`).
- Решение плана: «Скопировать ссылку» остаётся кнопкой шапки (её нет в прототипе): это действие OPR-05, которое есть сегодня. В «Отличия от прототипа».

- [ ] **Step 1: Перевести тесты `catalog-downloads.test.tsx`** на диалог, сохранив все проверки: в каждом сценарии выгрузки — заглушка `POST /api/v1/catalog/exports/preview` (`{ contractVersion: 2, rowCount: 3, profileCount: 2, snapshotTime, selectionBasis }`), клик «Выгрузить» → диалог → выбор формата → «Сформировать файл»; проверки заголовка контекста, тела запроса, имени файла, блокировки до готовности результатов, отказов 401/403/404/409, отмены при смене фильтров или учётной записи и при отложенной навигации — прежние. Сценарии PDF — без изменений (страница компании — задача 7).
- [ ] **Step 2: Новые тесты** `catalogue-export.test.tsx`:
  - `диалог показывает счётчики предпросмотра и выбранный XLSX` — «Компании 2», «Строки файла 3», `radio` XLSX отмечен.
  - `нет продукции — тост вместо диалога` — `rowCount: 0` → тост `export.empty`, `role=dialog` нет, `POST /exports` не вызывался.
  - `диалог выгрузки закрывается и ничего не сохраняет после смены фильтров или учётной записи` (Review Focus 3) — открыть диалог, сменить фильтр (или `setQueryData(meKey, другой пользователь)`), диалога нет, `saved` пуст, `POST /exports` не вызывался.
  - `сбой формирования — сообщение в диалоге и повтор`.
  - `кнопки по ролям` (GEN-08): «Выгрузить» — у оператора, эксперта, директора; нет у наблюдателя и у оператора с `organizationType: "observer"`; «Создать подписку» — только у оператора организации-оператора; «Скопировать ссылку» — у всех ролей каталога.
  - `предпросмотр несёт контекст каталога; 409 catalog_context_changed закрывает доступ, как поиск`.
- [ ] **Step 3: Запустить** `pnpm --filter @imbc/web exec vitest run catalog-downloads catalogue-export catalog export-subscriptions` — FAIL.
- [ ] **Step 4: Реализовать.**
- [ ] **Step 5: Запустить** тот же набор — PASS; проверки из Global Constraints — PASS.
- [ ] **Step 6: Commit** — `feat(web): выгрузка производителей диалогом дизайна, действия шапки каталога (OPR-05, OPR-14, OPR-15)`; в теле — запрос к реестру shadcn (radio-group, dialog: не взяты, `Panel` и разметка `subscription-radio` прототипа).

### Task 7: Профиль компании — каркас: крошки, шапка, якорная навигация, липкая панель

**Files:**
- Create: `apps/web/src/features/company-profile/{profile-page.tsx,profile-header.tsx,profile-nav.tsx,use-profile-spy.ts,profile-links.tsx,profile-data.ts}`
- Modify: `apps/web/src/routes/app/company.tsx` (запрос и разбор остаются, вывод — `ProfilePage`), `apps/web/src/features/catalog-downloads/actions.tsx` (`appearance` для PDF)
- Test: `apps/web/test/company.test.tsx` (селекторы), `apps/web/test/catalog-downloads.test.tsx` (PDF-сценарии), новый `apps/web/test/company-profile.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`portal.company.*`), Task 2 (`CopyValue`, `buttonClass`, `useSmallScreen`), Task 6 (`CatalogDownloadAction appearance`), набор (`CompanyLogo`, `Badge`, `EmptyState`, `ErrorState`, `Button`, `Icon`, `linkClass`).
- Produces:
  - В `company.tsx` логика `CompanyPage` до строки 81 (сеанс, identity, proof, ключ `["company", profileId, identity, proof]`, разбор по роли, проверка `profileId`, `notFound` при 404/400 и при отсутствии прав) не меняется.
  - `type ProfileTab = "about" | "products" | "production" | "docs" | "contacts"`; `PROFILE_TABS: readonly ProfileTab[]` в этом порядке (без `work` — фаза 1в).
  - `profileView(company: CompanyPage | CatalogPublicCompany, locale: Locale): ProfileView` (`profile-data.ts`, чистая) — модель для разделов задачи 8: `name`, `bin`, `regions: string[]` (подписи `main_information.regions`, иначе коды), `statuses`, `counts: { products: number; docs: number; contacts: number }`, `verified: CatalogVerifiedSections | null` (у старой карточки без `contractVersion` — `null`).
  - `useProfileSpy({ tabs, initialTab, header: RefObject<HTMLElement>, bar: RefObject<HTMLElement>, page: RefObject<HTMLElement> }): { active: ProfileTab; stickyVisible: boolean; scrollTo(tab: ProfileTab, behavior?: ScrollBehavior): void }` — перенос `profileSyncSticky`, `profileAnchorOffset`, `profileMarkActive` (без записи в адрес), `profileMeasureHeader`, `profileScrollSpy`, `scrollProfileTo`, `queueProfileMount` (`shared-views.js:4214-4409`): высота шапки оболочки — `#portal-header`; отступ якоря = шапка + липкая панель (на телефоне 0) + 16; переменные `--topbar-height` и `--profile-sticky-bar-height` на `section[data-screen="OP-03"]`; цель прокрутки держится 1600 мс; колесо, касание и клавиши прокрутки отменяют её; `prefers-reduced-motion` → `behavior: "auto"`; конец страницы → последний раздел; `ResizeObserver` на шапке, панели и `#portal-header`.
  - `ProfilePage({ company, internal, session, back, onCardUnavailable })` — перенос `F.views.op03` (`shared-views.js:4483`): `section[data-screen="OP-03"][data-company].profile-page > nav.profile-breadcrumbs[aria-label]` (ссылка «Производители» → `back`, разделитель `/`, `span.truncate` с названием), `header.profile-header[data-profile-main-header]` (`.profile-header-main > .profile-header-context > .profile-identity > span.profile-avatar` с `CompanyLogo large`, `h1.profile-title[title]`, `.profile-meta` — «БИН» + `CopyValue`, регионы через запятую, `.profile-statuses`; затем действия шапки; затем `ProfileNav`), `ProfileStickyBar`, `div.profile-content` (`ProfileLinks`, затем `section#sec-{tab}.profile-anchor-section[data-profile-section][aria-label]` для пяти разделов задачи 8).
  - `ProfileNav({ active, counts, compact, onSelect })` — перенос `profileTabLinks`: `nav.profile-tabs(.profile-sticky-tabs)[data-profile-tabs=main|compact][aria-label]`, ссылки `a[href=#sec-{tab}]#profile-tab-{i}|#profile-sticky-tab-{i}[data-profile-tab][data-fa=profile-anchor][data-fv]` с `aria-current="location"` у активной и `span` «Подпись (n)» для products/docs/contacts; щелчок — `preventDefault` и `scrollTo`.
  - `ProfileStickyBar` — `div.profile-sticky-bar[data-profile-sticky-bar][data-visible][aria-hidden]` + `inert`, пока скрыта; `.profile-sticky-inner > .profile-sticky-identity` (аватар, `span.profile-sticky-name[title]`), `ProfileNav compact`, компактные действия шапки. Скрытие при фокусе внутри переводит фокус на ту же вкладку основной навигации.
  - Действия шапки (`profileHeaderAction`): у оператора с `operator_request.send` — ссылка `Link.profile-primary[data-fa=profile-request]` (значок `paper-plane-tilt`, «Запросить данные») на `/operator/requests/manufacturer?profile={id}` с `state: { from: "/companies/{id}" }`; у оператора и наблюдателя при публичной карточке — `CatalogDownloadAction kind="company" appearance="profile"`: `button.profile-primary[data-fa=profile-pdf-download]` (`file-pdf`, `portal.company.downloadPdf`), сообщения загрузки — строкой под кнопкой, как сейчас. В липкой панели — те же с классом `profile-primary profile-sticky-request` и `appearance="profileCompact"`.
  - `ProfileLinks({ company, role })` — слот `options.profileActions` прототипа в разметке `section.imbc-card.sme-block > header > h2.section-title` («Работа с компанией») `+ div.sme-buttons` из ссылок `Link className={buttonClass({ small: true })}`. Состав и условия — дословно `company.tsx:196-227`, подписи — прежние ключи:

    | Ссылка | Условие | Куда |
    | --- | --- | --- |
    | `operatorNotes.title` | роль operator/expert/director и `can(role, "operator_notes.read")` | `/companies/{id}/operator-notes`, `state: { from, companyFrom: location.state?.from }` |
    | `operatorRequests.titleManufacturer` | operator и `operator_request.send` | `/operator/requests/manufacturer?profile={id}` |
    | `operatorRequests.titleImbc` | operator и `imbc_request.send` | `/operator/requests?profile={id}` |
    | `operatorCooperation.title` | operator и `operator_marks.write` | `/companies/{id}/operator-cooperation` |
    | `operatorCooperation.title` | `showDiligence` и `works_with.read_who` | `/imbc/profiles/{id}/operator-cooperation` |
    | `operatorVisits.title` | operator и `operator_marks.write` | `/companies/{id}/operator-visits` |
    | `operatorVisits.title` | `showDiligence` | `/imbc/profiles/{id}/operator-visits` |
    | `diligence.open`, `siteSurvey.openSurveys`, `imbcRecords.open`, `agarCdp.open` | `showDiligence` (expert/director и `imbc_records.read`) | `/imbc/profiles/{id}/{due-diligence,site-surveys,records,agar-cdp}` |

    Блок не выводится, если ссылок нет (наблюдатель). На телефоне ссылки остаются: они ведут на непереносённые страницы.
  - Статусы шапки (`profileStatusBadges`): «Проверен IMBC» success; tier — `portal.catalogue.tier.{tier}` info; «Данные e-Ondiris» info при `verified.main_information.registry.registered === true`; актуальность — плашки задачи 4; «Обследование IMBC не проводилось» neutral при `siteSurveyed === false`; при `pendingChanges` — warning `company.pending` (OPR-11, отступление: в прототипе такой плашки нет).
  - Состояния: загрузка — `section.profile-page` с `Skeleton`-линиями набора в шапке и `SkeletonCards cards={4}`; не найдено (404/400/нет прав) — перенос ветки `F.views.op03` для Оператора: `section.imbc-card[data-screen=OP-03]` с `EmptyState title={notFound}` и ссылкой-кнопкой `Link className={buttonClass({ primary: true })}` «Вернуться в каталог» (`arrow-left`) на `/catalog`; сбой чтения или сеанса — `ErrorState` с «Повторить» (`me.refetch()` при `halted`, иначе `result.refetch()`).
  - Внутренняя карточка без публикации (`InternalCompanyOverview`) — тот же каркас без навигации: крошки, шапка (название из `main_information.legalInformation.legalName`, БИН, плашка статуса профиля `profile.statusValue.*` neutral), одна `section.profile-card` «Сведения» с `kv-row`: БИН, `profile.status`, `profile.registeredAt`, `company.verifiedAt`, текст `catalogCompany.noPublishedCard`, ссылка `imbcRecords.open`.
- Решение плана: `?tab=` читается при входе (неизвестное значение → `about`); прокрутка и щелчки по навигации адрес не меняют — иначе каждый раздел давал бы навигацию роутера и терял `location.state.from` ссылки «назад».
- Решение плана: первая ссылка крошек — `Link` (в прототипе кнопка `profile-return`): возврат к каталогу — переход по адресу с фильтрами (`back`, как сейчас), и он должен открываться в новой вкладке.
- Решение плана: PDF остаётся в шапке у Оператора рядом с «Запросить данные» (DELTA: у Оператора прототипа PDF нет; OPR-13 его требует).

- [ ] **Step 1: Обновить `company.test.tsx`**, сохранив поведение: «оператор видит реквизиты, сертификаты, тир, статус и focal point» → те же факты в шапке и разделах (разделы — задача 8: до неё тест проверяет шапку и статусы, остальные ожидания помечаются `todo` с номером задачи без удаления); «наблюдатель: телефон и email компании есть, focal point нет» → то же; «pending changes» → плашка `company.pending`; «дата верификации через useFormat на kk» → дата в разделе «Сведения» (задача 8, до неё `todo`); «404 — пусто со ссылкой в каталог, сбой — сообщение и повтор» → `EmptyState` с «Вернуться в каталог» и `ErrorState`; «адрес с неверным id» — без изменений; «ровно один заголовок вкладки» — без изменений.
- [ ] **Step 2: Новые тесты** `company-profile.test.tsx`:
  - `разметка шапки по прототипу` — `section[data-screen=OP-03][data-company]`, `nav.profile-breadcrumbs`, `h1.profile-title`, БИН с копированием, регионы подписями справочника профиля, порядок плашек.
  - `?tab= прокручивает к разделу и отмечает вкладку` (Review Focus 5) — `/companies/{id}?tab=docs`, у `#sec-docs` подменён `getBoundingClientRect` → `window.scrollTo` вызван с `top` = положение раздела − (шапка + панель + 16), `[data-profile-tab=docs]` с `aria-current="location"`; `?tab=bad` → `about`, `scrollTo({ top: 0 })`.
  - `прокрутка меняет активную вкладку; щелчок по вкладке прокручивает без смены адреса`.
  - `липкая панель inert, пока шапка видна` (Review Focus 5) — шапка в окне: `data-visible="false"`, `inert`, `aria-hidden="true"`; шапка ушла вверх (событие `scroll`): `data-visible="true"`, без `inert`; обратно при фокусе внутри панели — фокус на вкладке основной навигации.
  - `действия шапки по ролям` (GEN-08): у оператора — «Запросить данные» на `/operator/requests/manufacturer?profile={id}` и PDF; у наблюдателя — только PDF; у эксперта и директора (внутренняя карточка) — ни того, ни другого.
  - `ссылки работы с компанией по ролям` — оператор: заметки, оба вида запросов, сотрудничество, визиты (адреса `/companies/{id}/…`); эксперт: заметки, сотрудничество и визиты `/imbc/…`, due diligence, обследования, записи, AGAR/CDP; наблюдатель: блока нет.
  - `внутренняя карточка без публикации — сведения и ссылка на записи IMBC`.
- [ ] **Step 3: Перевести PDF-сценарии `catalog-downloads.test.tsx`** на кнопку `portal.company.downloadPdf` (проверки прежние: заголовок контекста, имя файла, 403/404 перечитывают карточку, смена компании во время загрузки).
- [ ] **Step 4: Запустить** `pnpm --filter @imbc/web exec vitest run company company-profile catalog-downloads` — FAIL.
- [ ] **Step 5: Реализовать.** До задачи 8 тело страницы — пять пустых `section.profile-anchor-section` и прежний вывод `CompanyView` внутри раздела «Сведения» (временно, чтобы факты страницы оставались на экране и в тестах).
- [ ] **Step 6: Запустить** тот же набор — PASS; проверки из Global Constraints — PASS.
- [ ] **Step 7: Commit** — `feat(web): каркас профиля компании — шапка, якорная навигация и липкая панель (OPR-09, OPR-11, OPR-13)`.

### Task 8: Профиль компании — разделы «Сведения», «Продукция», «Производство», «Документы», «Контакты»

**Files:**
- Create: `apps/web/src/features/company-profile/{profile-about.tsx,profile-products.tsx,profile-product-details.tsx,profile-production.tsx,profile-gallery.tsx,profile-documents.tsx,profile-contacts.tsx,profile-card.tsx}`
- Modify: `apps/web/src/features/company-profile/{profile-page.tsx,profile-data.ts}`
- Delete: `apps/web/src/features/catalog-downloads/company-sections.tsx` (единственный потребитель — `company.tsx:24`); `SurveyCompanyReport` и `OperatorTier3Products` остаются (их проверяют `survey-read.test.tsx`, `agar-cdp-read.test.tsx`), страница их больше не импортирует
- Test: `apps/web/test/company.test.tsx` (снять `todo` задачи 7), `apps/web/test/catalog-downloads.test.tsx` («presents the observer's entire authorized v2 company card…»), новый `apps/web/test/company-profile-sections.test.tsx`

**Interfaces:**
- Consumes: Task 7 (`ProfileView`, `ProfileTab`, каркас), Task 2 (`MobileCardList`, `MobileRowCard`, `CopyValue`, `useCopyValue`, `RowMenu`), набор (`Panel`, `Property`, `Badge`, `EmptyState`, `GhostButton`, `Button`, `SortGlyph`, `nextSort`).
- Produces:
  - `ProfileCard({ title, action?, description?, children })` → `section.profile-card > header.profile-card-header > div.min-w-0 > h2 (+ p.profile-work-description)` + `action`, `div.profile-card-body` (`profileCard`); `Kv({ label, children })` → `div.kv-row > span.kv-label + div.kv-value` (`profileKv`); пустое значение — `span.catalogue-missing…` «—».
  - `contactHref(value: string | null, kind: "email" | "website"): string` в `profile-data.ts` — перенос `contactHref` (`shared-views.js:3782-3800`) дословно: отказ для переводов строк, зарезервированных хостов (`invalid`, `test`, `example`, `localhost`, `example.com|net|org`), схем кроме http(s), адресов с логином или паролем.
  - `fileUrl(file: CatalogPublicFile): string | null` — `/api/v1/files/{fileId}/content?version={versionNumber}` только при `canDownload && contentAvailable && versionId && versionNumber !== null` (как `company-sections.tsx:60-63`).
  - Кнопка «Уточнить данные» (`clarifySection`) в шапках карточек в 1а не выводится (диалоги — фаза 1в).
- Соответствие «строка прототипа → наши данные» (`v` = `verifiedSections`, `c` = карточка). Факт, которого нет в данных, не выводится; строка без источника записывается в «Отличия от прототипа».

  **«Сведения»** — `div.profile-info-grid` из четырёх карточек (`profileOverview`); вместо карточки Due Diligence и «Работа вашей организации» — строки сводки DD в «Категория и подтверждения» (карточки — фаза 1в).

  | Карточка → строка прототипа | Источник |
  | --- | --- |
  | О компании → «О компании» (описание) | нет источника — не выводится |
  | → Юридическое наименование | `v.main_information.legalInformation.legalName` (`translate="no"`) |
  | → Название на английском | `legalInformation.alternativeName` |
  | → БИН | `c.bin`, `CopyValue` |
  | → Руководитель | `legalInformation.directorFullName` |
  | → Дата первичной регистрации | `legalInformation.stateRegisteredOn` |
  | → Вид деятельности (ОКЭД) | `legalInformation.oked` — «код название» через « · » |
  | → Юридический адрес | `legalInformation.legalAddress` |
  | → Производственная площадка | `v.main_information.sites` — по строке `span.block` на площадку: регион (подпись `regions`), город, адрес |
  | → Сайт / Телефон компании / Контактный email | `website` (`profileContactLink` website), `companyPhone` + `GhostButton copy`, `contactEmail` (`profileContactLink` email); без `v` — `c.companyPhone`, `c.companyEmail` |
  | → Сотрудники | `v.personnel.totalHeadcount` («{count} всего») + `span.block` «ИТР: …, производство: …» (`engineersCount`, `productionWorkersCount`) + `span.block` с `profilePersonnel.managersCount` и `nonresidentCount` (отступление: сегодня видны все четыре числа); без `v` — `c.headcountTotal` |
  | → Товарные группы | `c.commodityGroups` → `Badge` info «Группа X» |
  | → Собственные площадки, шт. | нет источника — не выводится |
  | Категория и подтверждения → Проверен IMBC | `Badge` success + `span.block.text-xs.text-slate-500.mt-0.5` с `c.verifiedAt` (OPR-10) |
  | → Уровень компании (Tier) | `c.tier` → `Badge` info (IMBC-22) |
  | → Обследование IMBC | `c.siteSurvey`: `Badge` success `fieldReview.confirmed` (строка словаря прототипа) + `span.block` строки `siteSurvey.visitStartedOn`/`visitEndedOn`/`expiresOn` с датами (`siteSurvey.noExpiry` при `null`); без отчёта — «Проведено»/«Не проводилось» по `c.siteSurveyed` |
  | → Работают крупные операторы | `company.worksWithValue` с `c.worksWithCount` (у всех ролей, как сейчас; OPR-10) |
  | → Сотрудничество с операторами | своя отметка Оператора — фаза 1в, не выводится |
  | → Актуализация профиля | плашка актуальности задачи 4 + «Обновлено {verifiedAt}» |
  | → (нет в прототипе) | `profile.registeredAt` ← `c.profileRegisteredAt`; `catalogCompany.lastDiligence` ← `c.diligence.checkedOn`; `catalogCompany.enhancedDiligence` ← `c.diligence.enhancedDone` (OPR-10) |
  | Юридические сведения → ОПФ / ОКЭД / Руководитель | `legalForm`, `oked`, `directorFullName`; сноска `p.profile-card-footnote` «Источник юридических сведений: Adata», если хоть одно задано; строка `profileEditor.founders` ← `founders` (отступление) |
  | Сведения e-Ondiris → Статус записи | `v.main_information.registry.registered`: true → `Badge` success «В реестре», false → «Нет в реестре», null → «—» |
  | → Дата включения | `registry.firstInclusionOn` |
  | → Источник, Номер записи, ТН ВЭД / КПВЭД, БИН / статус | на уровне компании нет — не выводятся (номер, признак и дата включения по позиции — в диалоге продукции) |
  | → строка выписки | `v.products.extract` → `div.profile-doc-row` (`file-pdf`, имя файла, действие `companyDocumentAction`) |

  **«Продукция»** — перенос `profileProducts`: `div.profile-card > header.profile-card-header > div.profile-section-caption > h2 + span` (число позиций), таблица `table.profile-product-table` (38/32/18/12, `table-layout: fixed`), заголовки с `sort-header-button[data-fa=profile-product-sort]` (name/category/capacity, сортировка на клиенте `compareLabels(locale)` с числами, `nextSort`), строки `v.products.lines`:

  | Ячейка | Источник |
  | --- | --- |
  | Наименование + группа | кнопка `profile-product-description` (`data-fa=profile-product-details`, `data-fv=identityId`) с названием по языку (`nameEn` для en, иначе `nameRu`, запасное — второе); `Badge` info «Группа {group.code}» из `selectedReferences.commodityTypes[commodityTypeId].group`; `Badge` info «Tier 3» при `c.tier3Products` с тем же `productLineIdentityId` и роли operator с `organizationType: "operator"` и `can(role, "tier.read_products", "a_register")` (OPR-10, IMBC-22) |
  | Категория + коды | название товарного вида (`entryDisplayName`), «ТН ВЭД: {tnVedCode}», «КПВЭД: {коды через «, »}» |
  | Мощность | `capacityQuantity` + подпись единицы из `selectedReferences.units`, иначе `capacityText` |
  | Действия | `RowMenu fa="profile-product-menu" fv={identityId}`: «Детали продукции» (`file-text`) → диалог |

  Позиции Tier 3, которых нет среди строк, выводятся отдельными строками с названием из `tier3Products` (`agarCdp.removedProduct`, если названия нет) и плашкой «Tier 3», остальные ячейки — «—». Нет строк — `EmptyState` «Продукция не добавлена» в `td[colspan=4]`. Без `v` (старая карточка) — `c.tnvedCodes` (основной первым) одной строкой.

  Диалог «Продукция» (`profileProductDetails`, `Panel detail icon="package"`): `div.profile-product-detail > h3` + плашки, `Property` «Товарный вид», «Мощность», «ТН ВЭД» (`CopyValue`), «КПВЭД» (`CopyValue`), «Регион производства» (регион площадки `productionSiteIdentityId`); затем `Property` с прежними подписями `profileProducts.*`: другое название (`nameEn`/`nameRu`), `dvc`, `enstru`, `registration`, `registerActive`, `includedOn`, `site`, `certificates`, `note` (отступление: сегодня страница показывает эти поля). Подвал — «Закрыть»; «Запросить данные» — фаза 1в.

  На телефоне вместо таблицы — `MobileCardList` из `MobileRowCard` (перенос `productCard`): `title` — название, `open` — кнопка `profile-product-details`, плашки — группа и Tier 3, поля «Категория» и «Мощность», меню строки; обёртка `div[data-mobile-cards-viewport]` внутри `div.profile-card`.

  **«Производство»** — `profileProduction`: `ProfileCard` «Производство» → `div.profile-production-grid > div` (`Kv` с прежними подписями `profileProduction.areaSqm`, `workshopCount`, `utilisationPercent`, `processes`; `Kv` «Оборудование» — по `span.block` на позицию: название · вид · количество, затем изделия через `productIdentityIds` (как сегодня)) + галерея. Строки прототипа «Площадка» и «Мощности» без источника не выводятся. Галерея (`profileGallery`): `div.profile-gallery-grid` из `button.profile-gallery-preview[data-fa=profile-gallery][data-fv=i][aria-label]` (`img.profile-gallery-art[loading=lazy]`, `span.profile-gallery-caption` с именем и `arrows-out`) — снимки `production.photos` и `equipment[].photo` с `mediaType` `image/*` и `fileUrl !== null`; иначе `div.profile-gallery-empty` (`images`, «Фотографии пока не добавлены»). Просмотр — `Panel detail icon="images"`, тело `div.profile-gallery-view` (картинка, `p.text-xs.text-slate-500.mt-3` с названием компании), подвал — счётчик и `GhostButton` `profile-gallery-prev`/`next` (по кругу), «Закрыть». Файлы-фото не изображения или без доступа — в «Документы».

  **«Документы»** — `profileDocuments`: `ProfileCard` «Документы», действие — `div.profile-documents-toolbar` со счётчиком «N документов» (кнопка «Скачать все (ZIP)» — фаза 1в, не выводится); `div.profile-documents-grid` из `article.profile-document-item > span.profile-document-icon (file-pdf) + div.min-w-0.flex-1 > h3 + p + действие`; пусто — `div.profile-documents-empty` с `EmptyState`. Состав по порядку:

  | Элемент | `h3` | `p` |
  | --- | --- | --- |
  | `v.certificates.certificates` | вид (`certificateType` или `customTypeName`) · номер | `valid` с датой — «Действует до {date}», без даты — «Срок действия —»; `expired`/`absence`/`unverified` — `catalogCompany.certificateValidity.*`; `span.block` — орган и дата выдачи (`profileCertificates.issuer`, `issuedOn`), группа (`profileCertificates.group.*`), `catalogCompany.verified`; `span.block` — размер |
  | `v.documents.documents` | вид документа или `customName` | `catalogCompany.verified`; размер |
  | `v.personnel.organisationCharts`, `cvs` | `profilePersonnel.organisationCharts` / `cvs` | имя файла; размер |
  | фото производства, не попавшие в галерею | `profileProduction.photos` | имя файла; размер |
  | `c.siteSurvey.report` | `siteSurvey.report` | даты визита |
  | без `v` — `c.certificates` | `type` | «Действует до {validUntil}» |

  Действие (`companyDocumentAction`): при `fileUrl` — ссылка `a.button.button--secondary…[href][data-fa=profile-document-download][data-fv=fileId]` (`buttonClass({ small: true })`, значок `download-simple`, «Скачать»); иначе `span.profile-file-unavailable[title]` (`file-x`, «Файл недоступен»). Размер — `profileAttachments.size`.

  **«Контакты»** — `profileContacts`: `div.profile-contacts-section[data-profile-contacts] > div.profile-section-heading > div.profile-section-caption > h2 + span` (число), `div.profile-contacts-grid` из первых шести `ProfileContactCard`, остальные — в `div.profile-contacts-more[data-contacts-extra][hidden inert]` с кнопкой «Показать все контакты (ещё N)» / «Свернуть» (`aria-expanded`, `aria-controls`, `caret-down`/`caret-up`, `data-fa=profile-contacts-toggle`). Нет контактов — `ProfileCard` «Контактные лица» с `EmptyState` «Контакты пока не добавлены». `ProfileContactCard` (`profileContactCard`): `article.profile-card.profile-contact-card(.profile-contact-primary)`, у основного — `span.profile-contact-primary-badge` (`portal.company.focal`), `div.profile-contact-heading` (`span.profile-contact-avatar` с `personInitials`, `h3` имя, `p` должность · роль), `div.profile-contact-details` (`envelope-simple` + `profileContactLink`, `phone` + телефон), `div.profile-contact-actions` («Написать» — `a.profile-contact-action[href=mailto]` при `contactHref`, «Копировать» — `Button small icon="copy" data-fa=profile-contact-copy` → `useCopyValue`). Источник: основной — `c.focalPoint` (первым; только при `can(role, "focal_point.read")` и ключе `focalPoint` в ответе — GEN-13), остальные — `v.contacts.contacts` (`fullName`, `position`, `role` → подпись справочника, `email`, `phone`).

- Решение плана: формат и размер документа берутся из файла (`mediaType`/расширение имени, `byteSize`), а не литерал «PDF» прототипа: у загруженных файлов бывает другой формат.
- Решение плана: признак «Данные e-Ondiris» и карточка e-Ondiris строятся по `registry.registered` раздела основных сведений: это и есть сведения Единого реестра (e-Ondiris), других полей на уровне компании в проекции нет.

- [ ] **Step 1: Снять `todo` задачи 7 в `company.test.tsx`**, проверки прежние: оператор — БИН, регион, численность, группы, коды ТН ВЭД, единый реестр, дата верификации (через `usePortalFormat`, kk — `12.11.2026`), сертификаты с датой, тир, статус, focal point (в «Контактах», с плашкой основного); наблюдатель — телефон и email компании, без focal point; observer-тест `catalog-downloads.test.tsx` «presents the observer's entire authorized v2 company card» — каждый факт его фикстуры найден в новых разделах.
- [ ] **Step 2: Новые тесты** `company-profile-sections.test.tsx`:
  - `«Сведения»: строки карточек из verifiedSections` — значения по таблице соответствий; строк «О компании» (описание) и «Собственные площадки» нет; сноска Adata при заданной ОПФ.
  - `сводка DD, дата регистрации профиля и обследование с датами в «Категория и подтверждения»` (OPR-10).
  - `«Продукция»: сортировка, плашки групп и Tier 3 только у оператора` — оператор видит «Tier 3» у строки с совпадающим `productLineIdentityId`, наблюдатель и эксперт — нет; щелчок по «Мощность» сортирует, повторный — в обратную сторону.
  - `диалог продукции показывает все поля позиции и закрывается с возвратом фокуса`.
  - `галерея: только изображения с доступным файлом; предыдущее и следующее по кругу`.
  - `«Документы»: ссылки на /api/v1/files/… только у доступных файлов, иначе «Файл недоступен»` — у ссылки `href` с `version`, это `a`, не `button`.
  - `«Контакты»: основной первым, шесть видны, остальные по кнопке; mailto только для допустимого адреса` — адрес на `example.com` даёт «Контакт недоступен» и нет «Написать».
  - `contactHref отклоняет javascript:, логин в адресе и зарезервированные хосты` (unit).
  - `счётчики навигации равны числу позиций, документов и контактов`.
  - `телефон: продукция карточками, в профиле нет table` — `mockSmallScreen(true)`, в `#main-content` нет `table`, есть `li.mobile-row-card` с полями «Категория», «Мощность».
  - `старая карточка без contractVersion — разделы с тем, что есть в companyPageSchema`.
- [ ] **Step 3: Запустить** `pnpm --filter @imbc/web exec vitest run company company-profile catalog-downloads survey-read agar-cdp-read` — FAIL.
- [ ] **Step 4: Реализовать**, убрать временный `CompanyView` из задачи 7, удалить `company-sections.tsx` (`rg "company-sections|CatalogCompanySections" apps/web` — пусто).
- [ ] **Step 5: Запустить** тот же набор — PASS; проверки из Global Constraints — PASS.
- [ ] **Step 6: Строки в `delta-v1.4.md`** (DELTA): OPR-09/OPR-10 — профиль одной страницей с якорной навигацией; сводка комплексной проверки — строками «Категории и подтверждения» до карточки DD фазы 1в; OPR-13 — PDF в шапке Оператора (в прототипе у Оператора его нет). В «Отличия от прототипа» — строки прототипа без источника данных (описание компании, собственные площадки, «Площадка» и «Мощности» производства, источник/номер/коды/БИН записи e-Ondiris, архив ZIP, «Уточнить данные») и добавленные строки (дата верификации, дата регистрации профиля, сводка DD, учредители, все числа персонала, все поля позиции в диалоге, плашка «изменения на проверке») — список для доработки бэкенда.
- [ ] **Step 7: Commit** — `feat(web): разделы профиля компании по утверждённому дизайну (OPR-09, OPR-10, OPR-12, GEN-13, IMBC-22)`.

### Task 9: Телефон, остатки и документы фазы

**Files:**
- Modify: `apps/web/src/portal/overrides.css` (комментарий правила таблиц), `scripts/portal-css-isolation.test.mjs` (комментарий проверки)
- Modify: `docs/analyst/2026-11-28/delta-v1.4.md` (сверка строк задач 4–8), `docs/analyst/2026-11-28/mapping.md` (если задача 3 что-то добавила в таблицу соответствий — только ссылка на поле `productSummary`)
- Create: `docs/handoff/2026-11-28-portal-design-phase1a.md`
- Test: новый `apps/web/test/portal-phone-pass.test.tsx`

**Interfaces:**
- Consumes: всё из задач 2–8.
- Produces: handoff фазы 1а в формате `docs/handoff/2026-11-28-portal-design-phase0b.md` (что есть, чего нет, решения плана и исполнителя, что проверено в браузере).
- Решение плана: временное правило «таблицы видны на телефоне» (`overrides.css:13-25`, проверка `scripts/portal-css-isolation.test.mjs:110-126`) остаётся без изменения селекторов: старые страницы с таблицами (`lps-operator`, запросы, подписки, справочники, админка, таблицы в старых диалогах) без него на телефоне пусты, а перенесённые экраны таблиц на ≤768 px не рисуют вовсе, так что правило на них не действует. Меняются только комментарии: правило снимается вместе с последней непереносённой таблицей (фазы 1б–5), тест ниже держит, что перенесённые экраны таблиц на телефоне не рисуют.

- [ ] **Step 1: Написать тест** `portal-phone-pass.test.tsx` (`mockSmallScreen(true)`): `каталог и профиль на телефоне не рисуют table ни на странице, ни в диалогах` — `/catalog` (результаты, пустой результат, загрузка), `/companies/{id}` с открытым диалогом продукции и галереей: `document.querySelectorAll("#main-content table, #final-overlay table").length === 0`; `действия только для компьютера помечены` — «Выгрузить», «Создать подписку», «Запросить данные» шапки профиля имеют `data-mobile-desktop-only` или класс `profile-primary` без `data-fa="profile-pdf-download"` (правило `mobile-cards.css:226-230`), PDF — нет; пункт меню строки «Запросить данные» отсутствует.
- [ ] **Step 2: Запустить** `pnpm --filter @imbc/web exec vitest run portal-phone-pass` — PASS ожидается сразу; если FAIL — исправить в задачах-владельцах (это проверка прохода, а не новая функция).
- [ ] **Step 3: Обновить комментарии** правила в `overrides.css` и проверки в `portal-css-isolation.test.mjs`.
- [ ] **Step 4: Проверить, что не осталось сирот:** `rg -l "catalog-view|catalog-pickers|catalog-advanced-filters|company-sections" apps/web/src apps/web/test` — пусто; `filter-select.tsx` используется `references.tsx`; `components/ui/*` не трогаются.
- [ ] **Step 5: Браузер** (`pnpm dev` с заглушкой сеанса, прототип рядом из `design-reference/imbc-portal`): `/catalog` и `/companies/{id}` у оператора, наблюдателя и эксперта на 1440 и 375 px, kk/ru/en — сверка с `#op02` и `#op03?id=…` прототипа: разметка, шторка фильтров, карточки, диалог выгрузки, липкая панель, галерея. Результат — в handoff.
- [ ] **Step 6: Сверить `delta-v1.4.md`** со строками задач 4–8 (без дублей, ID из v1.4), написать handoff.
- [ ] **Step 7: Проверки из Global Constraints** дважды подряд при `--maxWorkers=4` — PASS (флаки из handoff 0а, пункт 7, — записать, если повторятся).
- [ ] **Step 8: Commit** — `docs: состояние после фазы 1а — каталог и профиль компании; проверка телефона (NFR-14)`.

---

## Приёмка фазы 1а

1. Проверки из Global Constraints зелёные; API — unit/http без БД и интеграционные `catalog-full`, `catalog.integration` с PostgreSQL 18.
2. Браузер рядом с прототипом (задача 9, шаг 5).
3. Итоговое ревью ветки одним проверяющим.

## Вопросы владельцу

1. **«Показать неактивные» по умолчанию.** В прототипе выключен: каталог сразу прячет компании «без ответа». План оставляет его включённым (UPD-04/OPR-01 и правило «запрос = адрес»: скрытый фильтр по умолчанию сделал бы `/catalog` без параметров не равным запросу). Если нужен вид прототипа — меняется одна функция (`inactiveShown`) и умолчание запроса; это изменение OPR-01 в `delta-v1.4.md`.

## Противоречия с поручением, найденные в коде

- Администратор не открывает каталог: у него нет `catalog.search` (`packages/contracts/src/policy-rules.ts:83-96` — правила `administrator`; `can("administrator", "catalog.search") === null`), `CatalogView` отвечает ему ошибкой (`apps/web/src/routes/app/catalog-view.tsx:72`), а тест «does not offer export to administrator» это закрепляет (`apps/web/test/catalog-downloads.test.tsx:299-310`). План строит страницу для operator, observer, expert, director.
- `filter-select.tsx` не осиротеет: его импортирует `apps/web/src/routes/app/references.tsx:35`. Файл остаётся.
- Существующий фильтр тира — множественный выбор, и тест это закрепляет (`apps/web/test/catalog.test.tsx:348-369`); поручение требует селект. План следует поручению, меняет ожидание теста и записывает DELTA (OPR-02), а несколько значений из старых ссылок показывает чипами.
- Размер страницы по умолчанию API — 25 (`packages/contracts/src/catalog.ts:63`), а тест закрепляет «запрос = адрес» без `pageSize` (`apps/web/test/catalog.test.tsx:90-98` и константа `KEYS_WITHOUT_CONTROL` того же файла). Чтобы получить 20/10 без изменения API, запрос всегда несёт `pageSize`; ожидания этих тестов меняются (задача 4).
- Даты в портале — `dd.mm.yyyy` на всех языках (`usePortalFormat`, решение фазы 0а), а тест каталога ждёт `Nov 12, 2026` (`apps/web/test/catalog.test.tsx:288-301`); ожидание меняется.
