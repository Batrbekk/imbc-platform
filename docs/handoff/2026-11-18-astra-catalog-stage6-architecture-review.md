# Stage 6: проверяемая архитектура полного каталога

18 ноября 2026. Независимое read-only ревью Astra. **Это проект границ реализации и проверок, не приёмка каталога.** Тесты, Docker, PG, браузер и внешние сервисы не запускались. Main, Root и mutable draft не изменялись. Проверены требования, текущие исходники и семь дельт; исторические результаты тестов не перенесены на новый каталог.

## 1. Точные основания и расхождения

- Draft: `/tmp/imbc-stage6-catalog-draft-20261117-01`, родитель Root v8 SOURCE1298 `badafa01383e53c4170977453d9c937dccd1c390b203815169986e4dcc3aa64a`. `DRAFT-PRE1298.json` фиксирует все 1298 текущих файлов, `DRAFT-DELTA7.json` — ровно семь отличий; `INPUTS.json` — 94 отдельно скопированных входа, включая нормативные источники и старый gap report. Итоговая повторная сверка — в `RESULT.json`.
- Нормативная версия 073fe16: [RU §4 и OPR](inputs/main/docs/analyst/2026-11-16/specification-v1.4.ru.md), [EN](inputs/main/docs/analyst/2026-11-16/specification-v1.4.md), [DBML](inputs/main/docs/analyst/2026-11-16/imbc-platform.dbml), [ответы 13 ноября, пп.19–21](inputs/main/docs/analyst/2026-11-13/2026-11-13-replies.md). [Roadmap, этап6](inputs/main/docs/development-roadmap.md) задаёт полный объём, не совместимость с демо.
- Семь дельт: стабильный `product.identityId` при одинаковой позиции; первый непустой TN VED; нормализация обоих названий; все ключи URL-парсеров; строгий bool/range parsing; update-status; полуоткрытые границы даты верификации Asia/Almaty. Это полезные предварительные исправления. Контролы UI, multi-region, correlated certificates, internal all, семь публичных разделов, экспорт/PDF и current-policy/cache пока ими не реализованы.

**Блокирующие границы будущей реализации:**

1. `catalog.service.ts` по-прежнему использует один `region`, общую JSON-дату на тип сертификата, раздельные EXISTS типа/срока и игнорирует `scope=all`. DBML1909–1960, OPR02–04 и ответы19/20 требуют иного.
2. `CertificatesHandler.read()` выставляет `expired` до вычисления SME item/file outcome. Поэтому `status in (verified,expired)` из UI DTO **не является** доказательством верифицированного сертификата. Для нового поиска нужны отдельные факты решения, срока и exact file pin. Это вывод по source, а не заявленный новый native repro.
3. `catalog-projection.ts` складывает в `card.verifiedSections` результаты внутренних handler.read, включая `editable` и другие внутренние структуры. Текущий узкий `CompanyPage` их отбрасывает. Нельзя открыть этот JSON целиком ради «полного профиля»: нужен новый whitelist.
4. Draft наследует старые `works_with_marks` и `least(3,...)`. Root должен сначала перенести принятую canonical Cooperation37 из v9: считать подтверждённые отношения с фиксированными stable IDs NCOC/TCO/KPO. Старый лимит не заменяет membership и не должен вернуться при merge.
5. `nameEn = alternative ?? nameRu` допустим как явно обозначенный display fallback, но не как исходное английское имя: DBML export02 требует пустое значение при отсутствии English. Сохранить раздельно `legalName`, nullable `nameEn`, локальный `displayName`.
6. Не смешивать области: директор видит все профили в каталоге, но только visible verified на manufacturer dashboard (OPR31); право директора на CRUD LPS сохраняется по GEN04. Общее «директор ничего не меняет» в старом абзаце roadmap не отменяет это исключение.
7. `certValidUntil` сейчас означает «действует как минимум до указанной даты». Источник требует фильтр срока, но не фиксирует UX-оператор этой даты. Подписать контрол именно так либо добавить явно именованные границы; не называть текущий `>=` «истекает до». `certAnyStatus` не разрешает pending/чужие/неподтверждённые подмены и отсутствие `not_held` не превращает в сертификат.

## 2. Одна модель источников, три режима чтения

**Public verified.** Из current `profile_section.verified_revision_id` выбрать ровно семь соответствующих profile/org/kind ревизий; проверить существующий полный publication graph (site/product/certificate/equipment связи), состояние профиля, текущий DD green/amber. `production` может иметь пустое содержимое: наличие семи маркеров не означает семь обязательных заполненных таблиц. Ни рабочая, ни pending, ни candidate ревизия не является fallback. Статус unresponsive не исключает профиль; tier1/2 существует у verified профиля, tier3 — отдельное множество продуктов с тремя принятыми AGAR/CDP статусами, без percent/report gate.

**Internal current.** Для SME/director отдельно выбрать текущий producer graph существующим `profileCandidateRevisions`: working → pending → exact candidate cursor → verified, с проверкой profile/org/section. Это не «последняя строка по дате». Draft/Submitted/Returned и DD-red доступны без требования назначения конкретному SME, публичной видимости или прохождения полного submission validator. Отсутствующий раздел/источник честно `null`/неполон; список не исчезает из-за неполноты. Pending assignment/history открываются по неизменяемой карте assignment, а не заново через candidate. Internal DTO показывает основание каждой ревизии и отличается от public DTO; по отдельному действию можно прочесть последнюю verified версию. Автор/дата решения берутся из существующего события, не из времени формирования DTO.

**Dashboard.** Operator, observer и director всегда используют public population, даже если `catalog.search` у директора `all`. SME/administrator/manufacturer не получают manufacturer dashboard лишь потому, что умеют читать другие записи. LPS dashboard — отдельный ресурс.

`scope` вычисляет сервер из актуального policy, а не query string. Для внутренних profile sections дополнительно применяется соответствующий `profile.read`/класс B; наличие `catalog.search` не является универсальным правом на C/D/G. IMBC карточки, notes, reports и отношения операторов остаются отдельными защищёнными модулями, а не полями общего public serializer.

## 3. Минимальное расширение 0040 и атомарный writer

Ниже **предложение**, не подготовленная/выполненная миграция. Номер0040 допустим лишь после фактического объединения0037–0039; не добавлять фиктивные пустые миграции. Старые0–39, receipts, archived scanner/source и исходные бизнес-строки не переписывать.

Практический минимальный вариант сохраняет физическое имя `catalog_visible` ради уже принятых Survey/AGAR/Cooperation hooks и добавляет:

| Объект | Точная связь / ограничение | Для чего |
|---|---|---|
| `catalog_visible.projection_version` | техническая версия serializer/source-map; существующие строки явно v1, новый writer v2 | старый произвольный card не принимается за новую полную карточку; не новая дата/статус бизнеса |
| `catalog_projection_section` | `(profile_id,kind)` PK; org/profile/section/revision через composite FKs; уникальные семь kind; child exact catalog profile/org | фиксирует семь ревизий, **из которых** построены scalar/card/facets |
| `catalog_profile_facet` | unique `(profile_id,facet,code)`; profile/org FK; optional scoped dictionary ID | все production regions; остальные многозначные facets можно заполнять тем же writer, вместо размножения основной строки |
| `catalog_verified_site` view | map.kind=main_information → exact main row → production_site + same-profile stable identity | все площадки и география, без legal-address inference |
| `catalog_verified_certificate` view | map.kind=certificates → exact certificate row/identity → captured file/version → authoritative decisions | один сертификат на строку; никакого max(date) на type |

Это две новые таблицы и две read views; отдельная копия certificate business rows не нужна (ответ20 прямо допускает прямое чтение). Для composite FK добавить UNIQUE(profile_id,organization_id) на parent projection, если ключа ещё нет, и проверить связь этой пары с manufacturer_profile; отдельные FK на profile и произвольную organization недостаточны. Если выбран materialized certificate index ради нагрузки, сохранить **ту же** гранулярность и состав ключей, обновлять в той же транзакции и доказать равенство прямому view. Нормализовать регион через уже предусмотренный DBML facet; legacy scalar `region` допускается лишь как совместимый display key, никогда как единственная география.

Map/facets — производные, не новая truth. Новый public read принимает v2 только если map совпадает со всеми current verified pointers, profile/org и допустимым глубоким графом. Deferred constraint trigger проверяет ровно семь соответствующих map rows и разрешённые scoped facets для v2 после завершения writer; `CHECK` с межтабличным SELECT не использовать. При удалении projection children удаляются вместе с ней; immutable producer history остаётся. Native grants только существующему runtime writer; не расширять клиентские роли/политику и не давать произвольные JSON writes.

Writer удерживает существующий profile lock и одной транзакцией: читает точный verified graph → формирует scalar summary и whitelist card → заменяет map/facets → обновляет exact tier3 set через реальный AGAR projection и canonical cooperation count → commit. Ошибка любого шага откатывает весь набор. Сохранить действующую Survey publication/reconciliation последовательность: eligibility/generation не зависит от DD visibility; rebuild тех же фактов не создаёт повторный NOT11. Чтение компании само не отправляет уведомления. DD-red исключает публичные строки, не удаляя history/Survey generation.

Расширение сначала допускает старые строки v1; новая startup reconciliation пересобирает валидные public profiles из исходных pointers в v2 и проверяет полноту относительно **вычисляемого** eligible set. Нельзя сделать ready просто по отсутствию старых строк или числу maps. Плохой/неполный graph не «чинится» созданием дат, решений или revisions. Если отсутствие публикации не объясняется законной невидимостью, bootstrap должен оставить конкретную ошибку readiness. Nonempty migration/replay сравнивает исходные строки/политики/историю; изменяются лишь производные проекции и новые объекты.

Для экспортов использовать explicit contractVersion=2 при новых записях/генерации. Если default `export_files.contract_version='1'` остаётся, нужен узкий DEFAULT→2 либо обязательное значение в writer, с проверкой. Исторические v1 файлы/receipts не переименовываются и не пересериализуются.

## 4. Регионы, сертификаты и поиск: проверяемые предикаты

### Все регионы

Для профиля P множество регионов R(P) = DISTINCT непустых region codes **всех** production_site из verified Main P. Не только площадки, выбранные продуктами, не первый элемент и не юридический регион. Пустой/unresolved исходный регион не угадывается из города; при UI bucket «не указан» его происхождение должно быть явным.

`region IN selected` = EXISTS одной строки R(P) с выбранным кодом. Профиль остаётся одной строкой списка. Региональный счётчик = COUNT(DISTINCT profile_id) по каждому региону, overall = COUNT(DISTINCT profile_id) до fanout. Отображать весь детерминированный список регионов; если оставляется sort=region, его технический ключ согласовать с порядком этого списка и добавить profileId tie-break. Не заменять список одним сортировочным значением.

### Один сертификат

Внутренняя строка evidence содержит: profile/org, exact certificate revision/row ID и stable identity, group, type ID/code/custom name, notHeld, number/issuer/issuedOn/expiresOn, exact objectId/versionId/versionNumber/purpose, отдельные section/item/file decision IDs/outcomes. Compound links к certificate/product должны разрешаться внутри соответствующих verified maps. Stable identity не выбирает последнюю замену. Файл выбирается через `revision_file_version`, а не `file_object.latest_version_id`.

Решения выбирает существующая каноническая review семантика по profile/org и **точному subject**, не дата, тип сертификата или чужая строка той же identity. Current effective selector и immutable historical assignment loader нельзя взаимозаменять: для истории сохраняется closure/source chain; для текущего чтения нужен допустимый current exact-subject outcome. Правило общего captured file version, проверенного в другом разделе той же допустимой review chain, сохраняется. Не вводить certificate-only file decision, который ломает этот принятый случай.

Пример логического фильтра (один EXISTS):

```text
EXISTS C из verified certificate evidence этого профиля:
  C.notHeld = false
  AND C — действительно verified item с допустимым verified exact-file evidence
  AND (нет выбранных типов OR C.typeCode IN selectedTypes)
  AND (includeExpired OR C.expiresOn IS NULL OR C.expiresOn >= todayAlmaty)
  AND (нет validThrough OR C.expiresOn IS NULL OR C.expiresOn >= validThrough)
```

Так «тип A просрочен, тип B годен до2030» не проходит запрос A+2030. Два сертификата одного типа остаются двумя строками; бессрочный `null` имеет смысл только у существующего verified held certificate, а не у отсутствующей JSON key/файла/решения. Истёкший held остаётся в профиле; выбор истёкших не открывает pending значения и не считает `notHeld` наличием. `issuedOn` не превращать без источника в новый mandatory validity-start.

SME outcome, календарная validity и `contentAvailable` — три разных факта. Временная недоступность байтов не переписывает прежнее решение/срок/автора; capability вычисляется свежо. Нового требования «скрыть ранее verified сертификат из фактов при каждой ошибке S3» источник не задаёт. Bare migrated claim не становится verified при отсутствии даты. Native/public fixtures должны различать эти случаи, а не все сводить к `status='expired'`.

Все остальные фильтры применяются AND между полями, OR внутри одного поля; не вводить дополнительное условие «всё на одном продукте» для независимых product facets без источника. Исключение — прямо подтверждённая корреляция certificate attributes. Date boundaries — Asia/Almaty calendar day, verifiedTo `< nextDay`, включая UTC microseconds. BIN/codes — текст с ведущими нулями. MainTN остаётся первым nonblank по position/stable UUID независимо от активного фильтра.

Один `MatchedProfiles` CTE/подзапрос питает list, отдельный total, facets и export selection. Total должен сохраняться при page за пределами последней (не `rows[0]?.count ?? 0`). Unresponsive всегда после active/outdated при любом sort; между active/outdated источник не требует выдуманной приоритетности. Общие и расширенные URL controls покрывают q, region, group, type, cert, surveyed, tier1/2, TN, KPVED, OKED, worksWith0–3, headcount bounds, certificate validity/status, registry, verified bounds, updateStatus, sort, page/pageSize. Parser coverage не заменяет сам контрол/active-filter summary/ошибку неверного URL.

## 5. Полная company DTO без скрытого содержимого

Предлагаемые **разные strict schemas**, не type assertion над `card`:

```text
CatalogSearchResponse = PublicCatalogPage | InternalCatalogPage
PublicCompanyOperator = public header + verifiedSections + focalPoint + tier3Products[]
PublicCompanyObserver = public header + verifiedSectionsWithoutFocal
InternalCompany = identity + profileStatus + selectedSections[basis,state,revisionId,data]
                 + nullable published summary; отдельные protected module links
```

`Public header`: profileId/BIN/legalName/nullable nameEn, **дата регистрации профиля** (не государственная дата регистрации), updateStatus, existing verifiedAt, pendingChanges, tier1/2, surveyed and current exact Survey report/dates, DD checkedOn/enhancedDone, canonical worksWithCount0–3. DD result/finding/report никогда не сериализуется. Missing source value остаётся null; нет текущей даты вместо исторической.

| verified section | Разрешённые бизнес-факты, которые нельзя потерять, создавая DTO |
|---|---|
| Main | legal/nameEn, legal form, director, state registration date, legal address; website/company phone/contact email; registry flag/first inclusion; все source OKED codes/labels и source founders name/position; все sites со stable ID/address/region/city |
| Contacts | все разрешённые contact fullName/position/company communication/role и их порядок; focal отдельным разрешённым объектом только SME/director/operator |
| Personnel | три counts, nonresident subset и корректный total; все org-chart и optional CV exact file references |
| Products | stable ID, source-spelled EN/RU names, commodity type+parent A–E, TN, KPVED list, selected site link, original numeric capacity+unit **или** source capacityText; in-country value share как исходный факт без нового score; ENSTRU code/name; registry active/includedOn, manufacturer product note; linked held product certificate stable IDs; registry extract file |
| Production | nullable optional area/workshops/utilisation, processes, ordered photos; equipment name/type/quantity/photos/product links. Не добавлять год оборудования/порог локализации |
| Certificates | individual held certificates с type/custom label, group, number, issuer, issue/expiry, explicit validity и allowed exact file; отдельные verified absence declarations допустимы для отображения без трактовки их как held |
| Documents | exact type/custom name и разрешённый captured file; без старого licence block/активных новых обязательных типов, подмешанных в frozen revision |

Dictionary display выбирается из разрешённых reference данных с сохранением retired выбранных entries; не требовать вновь active dictionary entry, чтобы показать неизменяемый старый факт. Ревизия продукта может ссылаться на immutable e-Ondiris snapshot для business details, но не на «самый новый источник». В public DTO **нет** snapshot/raw payload ID, ownership diagnostics, actor/account login, audit/decision comments, assignment, source refresh error/health, `editable`, required-type editor options, acquisition answer, IMBC/operator notes, чужих operator names, requests, LPS или AGAR/CDP file references. Законные source business fields не становятся секретными лишь потому, что они read-only.

`PublicFile` минимально: exact objectId/versionId/versionNumber, display name, mime, byteSize, current contentAvailable/canDownload; server endpoint для exact pin. Не возвращать uploadedBy/storage bucket/key/private presign. File read самостоятельно проверяет current role/policy/record visibility/purpose/exact captured version до storage IO. История производителя/IMBC не расширяет operator registry на старые произвольные версии. Survey report исключение использует уже принятый current-company Survey selector; оно не открывает всю историю Class C.

У observer отсутствуют **ключи и байты** focalPoint и tier3Products/productTier3, включая вложенные product objects, bootstrap cache, error details, PDF, таблицы и подписи. Не заменять скрытый список пустым или маскировать CSS. Обычные verified products при этом сохраняются: запрещены qualifiers, а не сами продукты. Company email/phone остаются доступны. Права focal_point.read/tier.read_products проверяются отдельно, не только по фиксированному названию роли.

## 6. PDF, XLSX/CSV, pull и dashboard

**PDF компании** строится из того же проверенного role-specific public DTO текущего snapshot; оператор и observer разрешены. Все семь разделов, разрешённые metadata/links и видимый summary совпадают со страницей. Никаких скрытых полей в PDF text layer, filename metadata или template context. Это PDF страницы, не Word/XLSX компании и не автоматическое объединение всех binary attachments.

**Стандартный экспорт v2** — отдельный row projector, а не flatten company JSON. Профили сначала выбираются по авторизованному поиску, затем по ним берутся verified products. Не ограничивать экспорт текущей UI page; каждый selected verified product даёт одну строку, даже при нескольких KPVED/сертификатах/площадках. География каждой строки — selected site этого продукта; не «первый регион компании» и не все site rows cross join. Отсутствие selected site не исправляется угадыванием. Company-based фильтр региона сам по себе не вычёркивает другие verified product lines найденной компании.

Точные35 колонок DBML227–260, в указанном порядке:

```text
01 BIN; 02 supplied company_name_en; 03 exact company_legal_name;
04 selected production_region; 05 selected city; 06 legal_address;
07 selected production_address; 08 website; 09 company_contact_email; 10 company_phone;
11 focal name; 12 focal position; 13 focal email; 14 focal phone;
15 all OKED codes; 16 product commodity group; 17 product commodity type;
18 product name_en; 19 product name_ru; 20 TN VED; 21 KPVED codes;
22 original production capacity; 23 workshop count; 24 utilisation%; 25 total headcount;
26 valid verified held certificate type+expiry pairs;
27 site_surveyed; 28 last_site_visit_on; 29 profile_tier; 30 product_tier_3;
31 unified_register; 32 canonical works_with_major_count; 33 verified_at;
34 DD checked_on; 35 pending_changes.
```

Pre-aggregate classifications/certificates до join product rows; duplicates не размножают строки. Capacity unit не конвертируется; nameEn не переводится/не подменяется legalName. CSV UTF8 BOM, `;`, RFC4180 quoting, ISO dates, multivalue ` | `; XLSX BIN/codes TEXT, даты date-cells, отдельный metadata sheet(version/snapshot time/rowcount/filters). Formula-leading `=,+,−,@` экранируются; ASCII `-` также должен быть безопасен. Filename/receipt не содержит private inputs. Сохранить общий storage/content guard; 25MB upload limit не является новым лимитом generated export без контракта.

Role matrix даёт `catalog.export` SME/director/operator, observer не даёт. Internal `all` не означает экспорт pending/Class C: DATA09/13 требуют verified rows. Нужно явно определить selection basis для staff `all`→standard export (например, matched profile IDs → их допустимые verified product rows с точным preview row count); не молча исключить staff из разрешённых экспортов и не сузить internal search до visible. Общая фраза roadmap о visible exports не разрешает заменить actual `catalog.export` scope=all запретом: конкретный staff export contract нужно зафиксировать и проверить отдельно. Непроверенные строки не дополняются фиктивными product rows.

**Pull** — самостоятельная authenticated operator-organisation API boundary (ADM07/OPR36–38), wider `PublicCompanyOperator` и те же per-request policy/current visibility, без UI sessions или compact35 field restriction. Newly visible profile появляется без ручной подписки/создания export; credential revoke действует до чтения. LPS/notes/requests никогда не включаются. Stage8 subscriptions переиспользуют этот standard export projector v2, но не подменяются им: owner scope, 90 дней, pause/delivery/NOT17 остаются отдельными работами. Их выполнение здесь не заявляется.

**Dashboard** использует тот же public eligibility predicate и фильтры/drilldown contract, fixed map/charts/table/counts OPR31–35. ГруппыA–E, surveyed yes/no, tier1/2, registry yes/no, все три update statuses; недопустимы volume/local-content/threshold aggregates. При нажатии bucket URL списка воспроизводит population и сохраняет остальные выбранные фильтры. Region counts не суммируются в overall. 60-second cache без версии public eligibility не обеспечивает freshly changed DD/visibility; для первого correct slice проще отказаться от него. Позднее кеш должен иметь publication/policy/temporal generation и invalidation на DD, publication, Survey expiry, update-state и canonical cooperation changes; ttl не заменяет права.

## 7. Current authorization и UI lifetime

Перед каждым search/company/dashboard/export/file/pull запросом повторно проверить persisted active actor UID/org/type/role и current policy. Не доверять одному старому HTTP guard scope. Все связанные reads/total/sections/file metadata используют один snapshot. Если нужны row locks для сериализации actor change, не ставить одновременно PostgreSQL READ ONLY (он запрещает locking SELECT); использовать проверенную существующую transaction стратегию. Denied audit пишется после rollback без business payload.

Query keys включают UID/org/type/role/gates, view(public/internal), profile ID, canonical filters и locale когда DTO содержит labels. Сам ключ не закрывает A→B→A/late response: нужны visit/revision fence, AbortSignal в actual HTTP request, pre-cache validation полного scope и поддержка StrictMode. Shared Me должен оставаться принятым generation-fenced вариантом, не самодельным fetchQuery overwrite.

Подтверждённый401/403/404 для private scope немедленно скрывает все retained private facts и блокирует связанные действия. После него503/поздний200 старого epoch не снимает latch. Явное recovery требует fresh same actor и успешные **все** необходимые текущие scoped reads; terminal outcome каждого probe фиксируется сразу, не после ожидания зависшего соседа. Ordinary503 до terminal отказа — отдельная ошибка/возможность retry без подмены на empty. Отмена Signal не является403. Синхронный leave/discard fence срабатывает до navigation proceed, даже если lazy destination ещё не размонтировал предыдущую страницу. EN/RU/KK/390px controls и возврат к исходному filter URL проверяются в браузере после настоящего API composition.

## 8. Обязательная причинная приёмка и последовательность

`CAUSAL-CASES.json` содержит конкретные контролируемые примеры; они **не выполнены**. Критерий — настоящий API/PG writer/read/file/export/PDF path с обеими сторонами проверки, не копия предиката внутри теста.

Порядок работ: (1) merge accepted Cooperation37 и зарезервированные реальные38/39; (2) strict DTO/query model + additive0040 + actual nonempty/replay; (3) atomic writer/maps/facets/evidence views; (4) fresh-policy public/internal readers и dashboard; (5) full seven-section UI/URL; (6) actual file/PDF/export/pull integration; (7) native causal matrix, output-level privacy, multilingual/mobile browser и нагрузка. Каждый шаг сохраняет old Source/receipts и SQL pins. Успех семи нынешних дельт не закрывает ни один ещё отсутствующий бизнес-путь.

Производительность — индексированные profile/org/revision и facets, один page query + bounded batched section fetches без N+1, total отдельно от pagination, проверяемые plans на реалистичном local synthetic размере. SLA брать из NFR, не придумывать новый. Будущая локальная приёмка не равна hosted CI/Azure/OIDC/storage-provider/prod acceptance.
