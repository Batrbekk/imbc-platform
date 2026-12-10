# Тестовая публикация импорта на стенде (решение владельца 01.12.2026)

На публичном стенде 816 компаний начального импорта (MIG-09/10) лежат черновиками, и каталог оператора почти пуст. Владелец решил на время приёмки опубликовать их одноразовой командой `test-publish-imported`, а перед настоящим запуском откатить ею же. Правило OPR-01 не меняется: оператор и наблюдатель видят только компании с зелёным или жёлтым результатом DD, IMBC видит все. Строка в [дельте v1.4](../analyst/2026-11-28/delta-v1.4.md).

Код: `apps/api/src/test-publish-imported-cli.ts`, `apps/api/src/modules/initial-import/test-publication.ts`, миграция `0115_test_publication.sql`. Тест: нативная фаза `test_publish`; команда в нём работает под ролью приложения, как на стенде.

## Что делает команда

- **`plan`** только читает, в одной транзакции read only. Печатает числа:
  - `toPublish` — сколько профилей будет опубликовано;
  - `skipped` — сколько пропущено и почему;
  - `alreadyPublished` — сколько уже опубликовано тестово;
  - `diligence` — распределение по результату DD;
  - `visibleToOperators` — сколько компаний увидит оператор;
  - `earliestQuarterReminder` — самая ранняя дата квартального напоминания.
- **`apply`** публикует профиль в отдельной транзакции, под блокировкой профиля, тем же путём, что и специалист:
  - фиксирует требования к сертификатам и документам и версии файлов;
  - рабочие редакции семи разделов становятся проверенными редакциями из текущих данных черновика: данные аналитика и разделы Adata;
  - профиль получает статус `verified`;
  - каталог пересобирается `rebuildVerifiedCatalogProjection`, то есть `catalog_visible` и `catalog_replace_projection`.
- **`revert`** возвращает профиль в черновик и убирает его из каталога. Профили, которые за это время изменил человек, не трогает и считает по причинам.

Берутся профили с `source='migration'`, `migrated` и ссылкой `migration_flags.sourceBatchId` на пакет производителей `import_batch`. Пропускаются, с причиной в `skipped`:

| Причина | Когда |
|---|---|
| `not_draft` | не черновик |
| `organization_deleted` | организация удалена |
| `archived` | профиль снят из реестра |
| `review_history` | профиль уже отправлялся на проверку |
| `sections_not_draft` | у раздела нет рабочей редакции |
| `edited_by_person` | черновик сохранял человек, его неотправленные правки не публикуются |
| `quarter_notice_due` | квартальное напоминание уже наступило |
| `survey_notice_pending` | у компании есть отложенное уведомление об обследовании (NOT-11): оно ушло бы письмом всем операторам, как только компания станет видна в каталоге |
| `graph_invalid` | связи разделов несогласованы |
| `file_unavailable` | файл недоступен |

## Чего команда не делает

**Обход только в этой команде.** Штатная публикация требует отправки производителем и заполненности. Её требуют также решения эксперта по разделам и подтверждения точности. У импорта этого нет. Команда обходит эти требования, не придумывая данных:

- назначения проверки, решений эксперта и подтверждения точности нет;
- заполненность пересчитывается честно, без отметки 100 %. Отправка производителем ставит 100, команда этого не делает;
- сертификаты и документы без решения эксперта оператору не показываются: каталог показывает только подтверждённые.

**Tier не присваивается.** Строки `profile_tier_selection` нет. В модели нет состояния «Tier не присвоен»: без выбора специалиста каталог показывает прежнее правило IMBC-19…21, то есть Tier 1 без обследования. Предложение: если нужно показывать «не присвоен», это отдельное изменение каталога и выгрузок, его надо решить. Команда этого не делает.

**Писем, уведомлений и заданий нет.** Команда не ставит в очередь NOT-05 и другие правила, не пишет в `notification`, `portal_notice` и outbox, не создаёт задания pg-boss и запуски подписок. Новостей «Опубликован профиль производителя» тоже нет. Для этого функция `test_publication_seed_news_cursor` ставит курсор ленты на публикуемую редакцию продукции, как миграция 0068 сделала для уже опубликованных профилей. Без курсора новость ушла бы всем операторам и наблюдателям. `revert` снимает этот курсор, и настоящая первая публикация даст новость как обычно.

**Журнал.** Автор событий — система, `user_id` пуст. В `diff` стоит пометка «тестовая публикация для приёмки». На запуск пишется одно событие с числами: `migration.test_publication_applied` или `migration.test_publication_reverted`. На профиль — по событию: `profile.test_published` или `profile.test_unpublished`, только с идентификаторами редакций. В консоль выводятся только числа.

**Повтор.** Повторный `apply` ничего не дублирует: профиль с действующей отметкой считается в `alreadyPublished`. Повторный `revert` не меняет ничего, кроме события журнала.

## Что куда пишется

**`apply`:**

| Таблица | Что |
|---|---|
| `section_revision` | `state='verified'`, честная заполненность |
| `profile_section` | `verified_revision_id`, `working_revision_id=null` |
| `manufacturer_profile` | `status='verified'`, `verified_at`, заполненность, зеркало `profile_update_status` |
| `revision_file_version`, `submission_requirement` | зафиксированные файлы и требования |
| `catalog_visible`, `catalog_projection_section`, `catalog_profile_facet`, `catalog_tier3_product` | каталог, только для зелёных и жёлтых |
| `portal_news_catalog_cursor` | курсор новостной ленты |
| `test_publication` | отметка публикации |
| `audit_entries` | события журнала |

Отметка `test_publication` хранит:

- профиль;
- запуск;
- время;
- `verified_at`;
- карту опубликованных редакций;
- прежний `update_status`;
- признак курсора.

**`revert`** — для профиля, который никто не менял:

- для каждого раздела создаёт новую рабочую редакцию с копией данных проверенной. Так делает первая правка опубликованного профиля. Если после публикации система уже создала рабочую редакцию, например обновлением из источника без автора, черновиком остаётся она;
- снимает указатели на проверенную редакцию;
- возвращает профилю `status='draft'` и `verified_at=null`;
- убирает профиль из каталога;
- снимает курсор новостей;
- ставит отметке `reverted_at`.

Тестово опубликованная редакция остаётся в истории в состоянии `verified`: замороженные редакции не удаляются (DATA-01), так же остаются прежние редакции после обычной публикации.

`revert` оставляет профиль как есть и считает его в `kept`, если после публикации:

| Причина | Что изменилось |
|---|---|
| `status_changed` | статус или `verified_at` |
| `review_started` | отправка на проверку |
| `revisions_changed` | опубликованная редакция |
| `edited_by_person` | черновик, сохранённый человеком |
| `tier_selected` | выбор Tier |
| `update_confirmed` | подтверждение актуальности |

## Что учесть до запуска

**Квартальные напоминания.** Напоминание NOT-12 уходит производителю и фокальному лицу: это настоящие адреса из импорта. Для опубликованного профиля его создаёт ежедневный проход актуальности, когда наступает квартальная дата. Квартал не сдвигается: он отсчитывается от создания профиля. Профили, у которых дата уже наступила, команда пропускает. `plan` печатает самую раннюю дату (`earliestQuarterReminder`): **`revert` нужно выполнить до неё**.

**Подписки операторов.** Действующие подписки на выгрузку при своём плановом запуске включат новые видимые компании. Письмо NOT-09 получит владелец подписки. Команда запусков не создаёт, но число подписок перед `apply` стоит проверить.

**Компании с обследованием.** Если `plan` показал `survey_notice_pending` больше нуля, эти компании не публикуются: отложенное NOT-11 «Подтверждено обследование площадки» уйдёт письмом каждому оператору, как только компания появится в каталоге. Опубликовать их без писем можно двумя способами, оба — на решение владельца:

- Выключить правило NOT-11 на время приёмки. Уведомления останутся отложенными. Включать правило снова можно только после `revert`, иначе письма уйдут.
- Пометить эти уведомления устаревшими. Способ необратим: после настоящей публикации уведомления уже не будет.

Команда не делает ни того, ни другого. Новое обследование, которое специалист внесёт для уже опубликованной тестово компании, даст NOT-11 как обычно.

**Красные компании.** Они получают статус «проверен», но в каталог оператора и наблюдателя не попадают. Если SME сменит результат на жёлтый, компания появится в каталоге без новости.

## Команды

Всё выполняется на VM в `${HOME}/imbc-platform`. Сборка должна содержать миграцию 0115: выкат идёт штатным `migrate`, он же выдаёт права роли `imbc_app`. Если у действующей API-службы подключён третий compose-файл (вход тестовых учёток), передайте тот же набор `-f`, что при её запуске. Дополнительных переменных окружения нет: команда берёт `DATABASE_URL` контейнера `api`, то есть роль `imbc_app`. Adata, SMTP и очередь ей не нужны.

### 1. Прогон на копии базы

Копия остаётся на VM. Worker к ней не подключён, поэтому писем нет.

```bash
C="sudo docker compose -f compose.yaml -f compose.azure.yaml"
$C exec -T postgres pg_dump -U imbc -d imbc -Fc </dev/null > ${HOME}/backup-before-test-publish.dump && echo dump-ok
$C exec -T postgres createdb -U imbc -O imbc imbc_test_publish </dev/null && echo createdb-ok
$C exec -T postgres pg_restore -U imbc -d imbc_test_publish --exit-on-error --single-transaction < ${HOME}/backup-before-test-publish.dump && echo restore-ok
# 0115 и права imbc_app на копии (демо-данные не засеваются)
$C run --rm --no-deps -e SEED_DEMO=false migrate /bin/sh -c 'DATABASE_URL="${DATABASE_URL%/imbc}/imbc_test_publish" node dist/database/migrate.js' </dev/null && echo migrate-ok
for mode in plan apply apply plan revert revert plan; do
  $C exec -T api /bin/sh -c "DATABASE_URL=\"\${DATABASE_URL%/imbc}/imbc_test_publish\" node dist/test-publish-imported-cli.js $mode" </dev/null
done
$C exec -T postgres dropdb -U imbc imbc_test_publish </dev/null && echo dropdb-ok
```

Ожидается:

1. Первый `plan` показывает `toPublish` и `diligence`, по данным на 27.11: red 494, amber 322.
2. Первый `apply` даёт `published`, равный `toPublish`, `catalogVisible` = amber + green и пустой `failed`.
3. Второй `apply` даёт `published: 0` и `alreadyPublished` = числу публикаций.
4. Первый `revert` даёт `reverted` = числу публикаций, все `kept` равны нулю.
5. Последний `plan` снова показывает те же `toPublish`.

### 2. На стенде

```bash
C="sudo docker compose -f compose.yaml -f compose.azure.yaml"
$C exec -T postgres pg_dump -U imbc -d imbc -Fc </dev/null > ${HOME}/backup-before-test-publish.dump && echo dump-ok
$C exec -T api node dist/test-publish-imported-cli.js plan </dev/null
$C exec -T api node dist/test-publish-imported-cli.js apply </dev/null
# Проверка: числа отметок, каталога и новостей (новостей от команды быть не должно)
$C exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
  select count(*) filter (where reverted_at is null), count(*) from test_publication;
  select count(*) from catalog_visible c where catalog_projection_current(c.profile_id);
  select count(*) from portal_news_item n join test_publication t on t.profile_id=n.profile_id and t.reverted_at is null;" </dev/null
```

### 3. Перед настоящим запуском

```bash
$C exec -T api node dist/test-publish-imported-cli.js revert </dev/null
$C exec -T api node dist/test-publish-imported-cli.js plan </dev/null   # alreadyPublished = число kept
```

Профили из `kept` изменили люди. Их судьбу решает владелец: оставить как есть или вернуть в черновик штатно.

`failed` содержит только коды SQLSTATE. Ошибка блокировки `55P03` означает, что профиль в этот момент держала другая транзакция. Повтор команды доделает оставшиеся профили и ничего не продублирует.

## Регион и товарная группа (`import-enrich`, 02.12.2026)

На 02.12.2026 после тестовой публикации почти у всех компаний на обзоре оператора отображалось «Регион не указан», а группы A–E были пусты. Правило для регионов уточнено 10.12.2026. Команда `import-enrich` (`apps/api/src/import-enrich-cli.ts`, `apps/api/src/modules/initial-import/import-enrichment.ts`, сопоставление — `region-match.ts`) дополняет тестово опубликованные профили из того, что уже лежит в базе, без файлов и без Adata:

- **Регион (ABAY-OP-02, владелец 10.12.2026).** Список, карта и переход из обзора используют только регионы сохранённых площадок проверенной версии «Основная информация». При исходном импорте площадка приходит из принятого решения `manufacturer.company.sites[]` с `confirmedProduction: true`. Пустой регион остаётся неизвестным. `import-enrich` не создаёт площадку из свободного столбца G или юридического адреса Adata, в том числе когда они совпадают. Источник товарных групп не меняется.
- **Старое обогащение.** В `plan` число `region.legacy_unconfirmed_removed` означает доказанную запись старого запуска: в отметке до него площадок не было, в отметке после него появилась эта же площадка только с регионом, есть журнал соответствующего источника, а старый алгоритм на исторических данных воспроизводит регион. `apply` исправляет только рабочую копию в транзакции revert → исправление → повторная тестовая публикация; старую редакцию сохраняет. Площадки с введёнными человеком данными, производственными связями или без доказанного происхождения автоматически не правятся. Их сверяют вручную. Старые строки на запущенном стенде сама сборка не меняет: сначала проверяют `plan`, отдельно согласуют `apply`. Миграция не нужна.
- **Группа.** Берётся столбец Commodity group (F) строки, из которой создана позиция. Модель хранит группу только через тип. Поэтому позиция получает существующий тип, если его английское название совпадает с Commodity type (E) и группа та же. Иначе — временный тип «Прочее (группа X), временно» (`other_group_a` … `other_group_e`). Его команда добавляет в `commodity_type` штатным загрузчиком справочников как provisional, до перечня IMBC. Существующие значения не меняются. «OUT OF», «N/A» и пусто — без группы.
- **Как применяется.** Для каждого профиля с действующей отметкой `test_publication`, которого не меняли люди (те же правила `kept`, что у `revert`), в одной транзакции: `revert` → исправление доказанной старой площадки или типов в новых рабочих редакциях без автора → снова тестовая публикация. Если повторная публикация не прошла, например наступило квартальное напоминание, профиль откатывается целиком и остаётся как был (`refused`). Профиль без изменений пропускается: повтор ничего не меняет. Писем, уведомлений, заданий и новостей нет. В журнал пишется одно событие на запуск — `migration.import_enriched`, только числа. На каждый профиль, как при тестовой публикации, — `profile.test_unpublished` и `profile.test_published`.
- **`plan`** только читает и печатает числа: `testPublished`, `kept`, `toEnrich`, `unchanged`, `region` (`has_site`, `unconfirmed_workbook`, `ambiguous`, `unknown`, `legacy_unconfirmed_removed`; старые счётчики `workbook`, `adata`, `not_in_dictionary` сохраняются с нулём), `byRegion` (пустой объект; новые регионы не присваиваются), `productLines` (`existing_type`, `provisional_type`, `no_group`, `group_conflict`, `type_unavailable`, `already_typed`, `no_source_row`), `byGroup` и `provisionalTypes`. `apply` печатает то же, а также `enriched`, `catalogVisible`, `provisionalTypesAdded`, `refused` и `failed` (только SQLSTATE).

**Историческая оценка старого алгоритма (02.12.2026), не результат текущего отбора.** Это сравнение по исходной книге и снимку 27.11 без базы (816 компаний, 982 позиции). Оно не доказывает наличие производства и не показывает сегодняшние цифры стенда:

- регион найден у 815: из книги — 806, из адреса Adata — 9 (у 4 столбец пуст, у 5 строки расходятся, и адрес называет один из регионов); неоднозначно — 1, неизвестно — 0;
- адрес Adata сопоставляется у всех 816; у 79 компаний он в другом регионе, чем столбец книги, и побеждает книга;
- по регионам: Абай 6, Акмолинская 20, Актюбинская 40, Алматы 172, Алматинская 20, Астана 69, Атырауская 66, Карагандинская 76, Костанайская 16, Кызылординская 10, Мангистауская 72, Павлодарская 47, Северо-Казахстанская 12, Шымкент 63, Улытау 4, Восточно-Казахстанская 24, Туркестанская 13, Западно-Казахстанская 53, Жамбылская 17, Жетысу 15;
- группу получат 970 позиций: A — 174, B — 135, C — 374, D — 216, E — 71. Из них 21 — существующий тип «Valves», 949 — временный «Прочее (группа X)»; без группы — 12 («OUT OF», «N/A», пусто).

Сейчас количество старых записей, пригодных для автоматического исправления, показывает только свежий `plan` по истории тестовых публикаций. Из приведённых выше чисел его вычислить нельзя.

```bash
# на копии базы (как в разделе 1, после migrate-ok), затем на стенде
$C exec -T api /bin/sh -c "DATABASE_URL=\"\${DATABASE_URL%/imbc}/imbc_test_publish\" node dist/import-enrich-cli.js plan" </dev/null
$C exec -T api /bin/sh -c "DATABASE_URL=\"\${DATABASE_URL%/imbc}/imbc_test_publish\" node dist/import-enrich-cli.js apply" </dev/null
$C exec -T api /bin/sh -c "DATABASE_URL=\"\${DATABASE_URL%/imbc}/imbc_test_publish\" node dist/import-enrich-cli.js apply" </dev/null   # повтор: enriched 0
# на стенде: сначала plan; apply — отдельно после проверки плана владельцем
$C exec -T api node dist/import-enrich-cli.js plan </dev/null
$C exec -T api node dist/import-enrich-cli.js apply </dev/null
```

Ожидается:

- первый `apply`: `enriched` = `toEnrich` из `plan`, пустые `refused` и `failed`; `provisionalTypesAdded` зависит от уже существующих типов;
- повтор: `enriched: 0`;
- последний `plan`: `toEnrich: 0`.

`revert` тестовой публикации оставляет исправление в черновике. Перед настоящим запуском IMBC решает судьбу временных типов: заменить их перечнем IMBC или оставить.

Тест — нативная фаза `test_publish`, файл `test/import-enrichment.integration.test.ts`. Он проходит настоящий импорт синтетической книги, тестовую публикацию, `plan` и `apply` и проверяет: оператора и наблюдателя на обзоре и в каталоге, отсутствие писем, повтор без изменений и `revert`. Юнит-тесты сопоставления — `test/region-match.test.ts`.

## Товарные виды книги (`import-enrich retype`, 03.12.2026)

Аудит дизайнера 02.12.2026 («Товарные виды и названия компаний»): вместо «Прочее (группа A–E), временно» — товарные виды из книги аналитика. Код: `apps/api/src/modules/initial-import/commodity-retype.ts`, перечень видов — `workbook-commodity-types.ts`.

**Перечень.** Столбец Commodity type (E) под группой из столбца Commodity group (F). В книге 37 написаний: 28 с группой A–E и 9 без группы («OUT OF», «N/A», пусто). После склейки регистра, пробелов и «/ » остаётся 23 вида:

- A — Electrical, Instrumentation, Valves, Generators, power sources;
- B — Linepipe & pipe materials, Pumps & Seals, HVAC, Process Filters, ATMs;
- C — Chemical / Oils / Paints, Safety & firefighting equipment, Heat Exchangers & Air coolers, Insulation materials, Materials & Product Handling Equipment;
- D — Steel / Metal materials, Compressors / Expanders / Blowers and Accessories, Workshop equipment and Handtools, Drivers and Accessories, Rubber products, Non-metal Bearings & Seals;
- E — Drilling & Wellhead Equipment, Tanks / Vessels / Columns, Heaters / Furnaces / Boilers.

Склеены «Electrical equipment» (1 строка) с «Electrical» (114 строк) той же группы A и «Material and product handling equipment» с «Materials & Product Handling Equipment». Valves уже есть в справочнике (`valves`, «Трубопроводная арматура»): используется он. Остальные 22 вида команда добавляет в `commodity_type` штатным загрузчиком справочников как provisional — «из книги аналитика, до утверждения перечня IMBC». Английское название — нормализованное написание книги, kk и ru — перевод проекта, ждёт вычитки IMBC. Существующие значения не меняются. Тип прототипа `pumps` («Насосы», группа A) с «Pumps & Seals» (группа B) не склеивается: другая группа и другое название.

**Как применяется.** Так же, как `import-enrich`: для тестово опубликованного профиля, которого не меняли люди, в одной транзакции revert → позиция с `other_group_X` получает вид по столбцам E и F своей строки → снова тестовая публикация. Вид не угадывается: если у позиции нет строки книги, строки расходятся по группе, группа строки не совпадает с группой временного типа или написания нет в перечне, позиция остаётся на временном типе и считается. Писем, уведомлений, заданий и новостей нет. В журнал пишется одно событие на запуск `migration.import_retyped`, только числа. На профиль, как при тестовой публикации, пишутся события `profile.test_unpublished` и `profile.test_published`.

**Временные типы.** После переноса тип «Прочее (группа X)», на который не ссылаются ни текущие редакции профилей (рабочая, проверенная, на проверке), ни проекты LPS, выводится из оборота штатно (`retired_at`, DATA-04, событие `dictionary.entry_retired` без автора). Выведенный тип остаётся в истории, для новых записей не предлагается. Тип, который ещё использует профиль, изменённый человеком, остаётся действующим и считается в `stayInUse`.

**`plan`** только читает и печатает:

- `testPublished`, `kept`, `toRetype`, `unchanged`;
- `productLines` — `retype`, `no_source_row`, `group_conflict`, `unmapped_type`, `type_unavailable`;
- `byType` — по кодам видов;
- `workbookTypes` — `present` и `toAdd` из 22;
- `provisionalTypes` — `active`, `toRetire`, `stayInUse`, `retired`.

`apply` печатает то же, а также `retyped`, `workbookTypesAdded`, `catalogVisible`, `provisionalTypes` (`retired`, `stayInUse`, `alreadyRetired`), `refused` и `failed` (только SQLSTATE).

Разбор книги локально, без базы, по 982 позициям: вид получат 970 позиций. Из них 21 — существующий Valves, 949 — новые виды:

| Группа | Вид | Позиций |
|---|---|---|
| A | Electrical | 115 |
| A | Instrumentation | 37 |
| A | Generators, power sources | 1 |
| A | Valves (существующий) | 21 |
| B | Linepipe & pipe materials | 70 |
| B | Pumps & Seals | 28 |
| B | HVAC | 22 |
| B | Process Filters | 14 |
| B | ATMs | 1 |
| C | Chemical / Oils / Paints | 197 |
| C | Safety & firefighting equipment | 97 |
| C | Heat Exchangers & Air coolers | 32 |
| C | Insulation materials | 24 |
| C | Materials & Product Handling Equipment | 24 |
| D | Steel / Metal materials | 162 |
| D | Compressors / Expanders / Blowers and Accessories | 16 |
| D | Workshop equipment and Handtools | 15 |
| D | Drivers and Accessories | 13 |
| D | Rubber products | 8 |
| D | Non-metal Bearings & Seals | 2 |
| E | Drilling & Wellhead Equipment | 26 |
| E | Tanks / Vessels / Columns | 24 |
| E | Heaters / Furnaces / Boilers | 21 |

Без группы — 12 позиций. Неопознанных написаний нет. На стенде числа будут по профилям, которые сейчас тестово опубликованы и не изменены людьми.

**Названия компаний** команда не трогает. Дизайнер просил очистить «сырой КАПС», но по строке дельты v1.4 (MAN-06, OPR-06, решение аналитика 01.12.2026) название берётся из Adata и регистр не меняется.

## Регион проектов LPS (`import-enrich lps-regions`, 03.12.2026)

Код: `apps/api/src/modules/initial-import/lps-region-fill.ts`. Источник — столбец Region (N) строки книги LPS, из которой создан проект (`import_target` 'lps_entry' → `import_source_link` → `import_row.raw`). При импорте 30.11 специалист оставил N без решения («Регион без записи справочника или пара не подтверждена»): справочника регионов тогда не было. Город (M) перенесён у 42 проектов, регион у всех 57 пуст. Сопоставление — `region-match.ts`.

- **`filled`.** Одна локация с городом, N называет один регион, и город ему не противоречит. Регион ставится на эту локацию.
- **`added`.** У проекта нет локаций, N называет регионы через «;», и каждый узнаётся однозначно. Создаётся по локации на регион, только с регионом. Город специалист не подтвердил.
- **Остальные исходы:**
  - `no_region` — N пуст;
  - `ambiguous` — регион не узнаётся;
  - `conflict` — город другого региона;
  - `not_in_dictionary` — кода нет в справочнике;
  - `has_region` — регион уже есть;
  - `edited_by_person` — проект после импорта менял человек: `updated_at` или `updated_by` не равны созданию;
  - `no_source_row` — нет строки книги.

  Удалённые проекты не берутся.
- **Без следов в проекте.** Транзакция на проект, под его блокировкой. `lps_entry` не меняется: дата и автор изменения остаются импортными. Писем и уведомлений нет: на `lps_location` триггеров нет, новость LPS создаётся только на вставку проекта, уведомление — только на смену стадии. В журнал пишется одно событие на запуск `migration.lps_regions_filled`, только числа.
- **Правка постоянная.** `revert` тестовой публикации её не откатывает, как и правку специалиста.

**Потенциал не заполняется.** В книге LPS 19 столбцов, потенциала среди них нет, в планах специалиста его тоже нет. Команда только считает «не оценён».

`plan` и `apply` печатают:

- `checked`, `outcomes`, `byRegion`;
- сверку реестра: `entries` — `imported`, `createdInPortal`, `deleted`;
- `potential` — `high`, `medium`, `low`, `notAssessed`;
- `importedNotAssessed`.

`apply` печатает также `locations` (`updated`, `inserted`) и `failed`.

Разбор локально по книге и планам, загруженным на стенд, — 57 проектов:

- `filled` — 42: Атырауская 23, Западно-Казахстанская 6, Мангистауская 5, Алматы 5, Шымкент 2, Актюбинская 1;
- `added` — 2: по две локации «Алматы» и «Атырауская», всего 4 локации;
- `no_region` — 13.

По стадиям регион получат: Localized 14 из 14, In process 18 из 21, Planning 11 из 16, On hold 1 из 6. Потенциал «не оценён» у всех 57 импортных проектов.

**62 проекта на стенде против 57 в источнике.** Ни одна миграция и ни один шаг `seed` не создают проекты LPS. Импорт 30.11 создал 57 проектов: по одному на строку книги, все с `migration_key` и без потенциала. Значит, остальные 5 созданы в портале: у них `migration_key` пуст. «Не оценён» у 58 из 62 — это 57 импортных и 1 созданный в портале. Подтвердить на стенде можно числами `entries` и `potential` из `plan`.

```bash
$C exec -T api node dist/import-enrich-cli.js retype plan </dev/null
$C exec -T api node dist/import-enrich-cli.js retype apply </dev/null
$C exec -T api node dist/import-enrich-cli.js retype apply </dev/null        # повтор: retyped 0
$C exec -T api node dist/import-enrich-cli.js lps-regions plan </dev/null
$C exec -T api node dist/import-enrich-cli.js lps-regions apply </dev/null
$C exec -T api node dist/import-enrich-cli.js lps-regions apply </dev/null   # повтор: filled 0, added 0
```

Сначала — на копии базы, как в разделе 1: в путь подставляется `DATABASE_URL` копии.

Ожидается:

- первый `retype apply`: `workbookTypesAdded` — 22, `retyped` = `toRetype` из `plan`, пустые `refused` и `failed`, `provisionalTypes.retired` — 5, если `stayInUse` равен 0;
- первый `lps-regions apply`: `outcomes` как в `plan`, `failed` пуст.

Тест — нативная фаза `test_publish`, файл `test/import-retype.integration.test.ts`: синтетические книги производителей и LPS, тестовая публикация, `import-enrich`, затем `retype` и `lps-regions`. Юнит-тесты перечня — `test/workbook-commodity-types.test.ts`.
