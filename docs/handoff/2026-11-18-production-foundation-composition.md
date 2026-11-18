# Рабочая ветка IMBC: production foundation

18 ноября 2026. Ветка `codex/production-foundation`, managed worktree `/Users/batyrbekkuandyk/.codex/worktrees/production-foundation/stage-3`, база Main HEAD `41aed5176a997d2a9c017ff1f4d29eb52f10ce30`.

[Rootv12 API/CI принят Astra](2026-11-18-astra-root-v12-full-api-review.md):2396 assertion rows по139 файлам, семь фаз,0fail/skip/todo/unhandled/drift. Root SOURCE1325 `e9fdab48e0dbeed4f5c73375e7d63fbc4cdf7086b1f29602fb5fc40538717d2b`, full proof377 `08b8954d5cc4720ce22eb631de534f618a579aff9237b648163dcd8104f74f29`. Это выполненный прогон immutable Root source; новый worktree имеет отдельную source closure и собственные проверки поставки.

Применён [явный план переноса](2026-11-18-astra-main-promotion-plan.md):585 candidate paths с отдельным переносом пользовательского Dockerfile,11 явно удаляемых active scanner/parser entrypoints.1316 оставшихся source-файлов совпадают побайтно с принятым срезом; текущий общий план сохранён отдельно. Восемь временных metadata/hardcoded harness не включены; переносимые native tests, synthetic175-member archive и строгая историческая registry сохранены. Все SQL0000–0031 совпадают с исходным checkout;0032–0037 и их snapshots переносятся согласованно. [Makefile](2026-11-18-astra-makefile-v1-review.md) отдельно принят: убран только retired service изINFRA.

Исходный Main checkout, его raw XLSX, unreviewed GitLab/K3s и пользовательские изменения не перемещались. Первая копия достигла завершающего Dockerfile assertion с его старым HEAD-вариантом; ошибка исправлена отдельным exact-user-file copy, первый диагностический receipt сохранён. Это не directory mirror и не изменение Azure.

Зависимости установлены offline по frozen lockfile: 779 cached packages, 0 downloads, exit 0. В новом worktree выполнены contracts build, общий typecheck и build; все завершились с exit 0. Подготовка переносимого native runner (`--prepare`) проверила manifest и исторические fixtures без создания ресурсов. Makefile dry-run согласован с Compose.

После подготовки явного Git index выполнен `pnpm check:requirements`: все 288 действующих ID присутствуют ровно в одном этапе карты, exit 0. Историческая нумерация проверяется отдельно: 571 historical links, 30 unresolved historical IDs сохранены в реестре и не засчитываются в действующее покрытие. Первая попытка перед staging обнаружила удалённый scanner в старом индексе; обновление индекса по allowlist устранило эту техническую ошибку. Реестр и исходные исторические доказательства не ослаблялись. Сверка карты подтверждает корректность ссылок, а не реализацию всех требований.

## Оставшаяся разработка

- Stage6: полный public/internal каталог, все verified регионы и коррелированные сертификаты, maps/dashboard, PDF/XLSX/CSV и authenticated pull API. Отдельный UI с полными22 URL-контролами имеет1031 web/527 contracts/38 targeted PASS, но пока не входит в этот backend срез.
- Requests0039: отдельный owner-срез прошёл 25 native, 1049 web, 551 contracts и реальные browser-сценарии. Проверены сохранение идентификаторов старых 80 policy rows и добавление ровно трёх новых. Приёмка ещё открыта: исправляются авторитетные GET capabilities после 403/reload, затем нужны новый freeze и независимое ревью.
- Stage7/0038: Astra независимо выполнил 36 native и 7 localSMTP сценариев исправленного NOT06 dispatch. Затем отдельный NOT12 correction-only срез прошёл 26 pure и 10 localSMTP проверок у Astra. [Backend Stage7 принят в своей локальной границе](2026-11-18-astra-quarterly-not12-v3-review.md); обе найденные ошибки закрыты, прежние источники и failures сохранены. Общая интеграция, UI/readiness и серверная приёмка впереди.
- Import8 и весь Release2: реализация, reconciliation данных, приёмка и документация.
- Поставка: hosted CI, контролируемый Azure/K3s cutover, реальные OIDC/storage/mail/source providers, backup/restore, нагрузка, security subset и UAT. Сейчас используется существующий dev, платные ресурсы не добавляются.

После [независимого ревью переноса](2026-11-18-astra-production-foundation-git-review.md) точное дерево `ce662043d3f37c2d04a8feb6f43867898bafb8fe` зафиксировано в commit `6d66e7873ef25d024a2e856bf383aa268dfc8c9e`. После commit дерево совпало с принятым, рабочая ветка была чистой. Косметический `diff --check` exit 2 с 34 замечаниями в 12 frozen files явно сохранён в отчёте; проверка не объявляется зелёной.

Push, обновление dev и production-выпуск пока не выполнены. Последующее обновление документов не меняет runtime принятого checkpoint. Цель остаётся полной v1.4: 288 текущих требований и оба релиза. [Текущее состояние backend](2026-11-18-backend-status.md).
