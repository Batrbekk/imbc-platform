# Root v9: сотрудничество в общей сборке

Состояние 18 ноября 2026 года. Цель остаётся полной v1.4: 288 требований, оба релиза и production-приёмка.

## Принятые входы

- [Root v8 API137](2026-11-18-astra-root-v8-full-api-review.md): фактически2351 уникальный PASS,137 файлов,0fail/skip/todo/unhandled,7 завершённых фаз с exit0,1298 исходников без drift. Внешний exec72702 после пользовательской паузы недоступен; его exit не наблюдался и не выдуман. Завершение подтверждают собственный success RESULT и записи всех семи фаз. Azure/production и новые0037–0039/каталог не входят в эту приёмку.
- [Canonical cooperation v2](2026-11-18-astra-cooperation-canonical-v2-review.md):81 независимый PASS; дефект ordinary replacement закрыт, фиксированные NCOC/TCO/KPO IDs, строгий bootstrap exact0008 и неизменяемые receipts. Старый отказ/исходники сохранены.
- [Архитектура Azure cutover](2026-11-18-astra-azure-cutover-architecture-review.md): read-only анализ, не реализованный и не принятый адаптер. K3s-refusal существующего guard остаётся; новый runtime-план должен связать каждый контур с физическими PG/storage/queue identities.

## Текущая Root v9

Стенд `/tmp/imbc-stage6-root-composition-v9-draft-20261118-01`:1324 исходника, SOURCE `fd789c5ffd272f98b3a35bc6fd7d2e68d2b25e40a73ad31f0299c9158effcebb`. Применены17 точных общих патчей и25 новых product/test/doc файлов Cooperation v2; восемь owner runners/browser/порядкозависимых harness не включены. Оригинальные три business tests Astra встроены в самодостаточный native файл с собственной текущей fixture и private immutable artifact writer. Их assertions, facts и trial сохранены; исходные24 теста не удалены. Полная API inventory138/current_native73 разделена без дубликатов.

Root добавил обязательную проверку схемы0037 для API/worker до startup: canonical provenance, таблицы/functions/native guards. Mounted-прогон дополнен настоящими маршрутами Cooperation, шестью ролями, initial/decision replay, count/company boundaries (фильтрация отдельно в native Cooperation) и свежим policy refusal. Старые26 mounted statements сохранены, кроме явного count37→38/title0036→0037 и добавления двух controller/provider tuples. Новые проверки пока не приняты независимо.

Own contracts build, API/web typecheck и API build завершились exit0. Contracts518 PASS подтверждены stdout; исходная команда с двойным`--` не создала JSON reporter, поэтому raw JSON для этого прогона не заявляется. Own focused84 PASS по двум файлам и wholeweb1023 PASS по80 файлам подтверждены raw JSON;0fail/skip/todo/unhandled/drift. Остальные136 native файлов не выполнены в focused приёмке. Полный Root v9 прогон затем завершился ошибкой; его результаты и первый исходный срез сохранены ниже.

## Полный отказ v9 и исправления v10–v12

[Независимый forensic v9](2026-11-18-astra-root-v9-broad-forensic-review.md) разобрал actual current_native:1474 PASS,23 FAIL,27 skipped по73 файлам. Cooperation27 прошёл; skipped27 относятся к beforeAll account/admin. Причины: runtime demo-seed создавал неканонического major; сегодняшние AGAR/Notes читались на исторических схемах0034/35; исторический0008-тест дошёл до нового отказа0037. AGAR DELETE вернул0 после предшествующего сбоя, поэтому дырка native guard этим прогоном не доказана. Все шесть предшествующих фаз завершились exit0; unit_only не стартовал; success RESULT отсутствует. Raw и source1324 сохранены, cleanup восьми captured IDs проверен отдельно. Исправлена только производная metadata skipped/pending; её первая версия сохранена.

[Первое v9 readiness-ревью](2026-11-18-astra-root-v9-cooperation-withheld-review.md) отдельно доказало P2: отсутствие private serialization singleton пропускало WorkerModule startup. Исправленная v10 вызывает уже разрешённую lock-функцию в ограниченной транзакции и проверяет оба no-truncate guard. Own89 PASS, APItypes/build/contractsbuild0; [Astra v10](2026-11-18-astra-root-v10-readiness-recheck.md) независимо принял9/9, включая оригинальные5 Worker controls, least privilege, actual lock wait и отсутствие изменения revision/business rows. Это закрывает readiness P2, а не полный backend.

Root v11 исправил demo-seed и границы fixtures:77 PASS/2 FAIL по8 файлам,0skipped. Новые seed/canonical-idempotence, actual AGAR13, Notes13, lifecycle15, Worker5 и historical0008/current0037-refusal прошли. Оставшиеся2 теста требовали устаревшую ordinary-major семантику; первый raw/source1325 сохранён. Root v12 меняет их fixture: majorIDs ровно три registry IDs, positive DTO flag-change на canonicalNCOC. SOURCE1325 `e9fdab48e0dbeed4f5c73375e7d63fbc4cdf7086b1f29602fb5fc40538717d2b`; общий runtime delta кv10 — только demo-seed, SQL0–37/исторические helpers неизменны. [Astra read-only review исправлений](2026-11-18-astra-root-v12-correction-review.md) подтвердил точные7 изменений и сохранение assertions. Corrected targeted native8/79 PASS, child/outerexit0,0fail/skip/todo/unhandled/drift; первый запуск с пропущенным --phase сохранён как79 valid current cases + invalid extra phase0 assertions/outer1, не как успешная общая команда. Full139 сейчас исполняется с исходной partition и отдельными подготовленными фазами.

## Каталог и параллельные модули

[Архитектура полного каталога](2026-11-18-astra-catalog-stage6-architecture-review.md) задаёт точные семь verified-section pins, множество всех main-site регионов, корреляцию сертификатов, отдельные public/internal DTO и неизменяемую авторизацию. В mutable catalog v2 реализованы все22 URL-поля и видимые контролы, server-search/pagination справочников, отклонение некорректных диапазонов, три языка и восстановление сохранённого адреса. Current38 UI/URL проверок прошли; это не приёмка полного backend каталога, maps/dashboard/export/pull или браузерного окружения. Первые неуспешные UI прогоны сохранены с их точными границами.

Requests0039 проверяются отдельно; current owner21 native/59 mounted UI и wholeweb1046 не считаются принятой общей сборкой. Stage7/0038 проходит новые причинные проверки malformed generation, legacy ambiguous deadline refusal и справедливой очереди при unknown SMTP ACK; до immutable freeze и Astra остаётся draft. При нехватке локального Docker места удалён только старый неиспользуемый buildcache:actual10.92GB,exit0; базы/volumes/images не удалялись Root. Повреждённые проверочные запросы требуют readback/replay с исходным key, а не предположения об успехе.

## Остаток и внешняя поставка

Запросы/0039 и актуальность/0038 продолжаются отдельно. Каталог должен получить все проверенные регионы, коррелированные сертификаты, семь разрешённых секций страницы компании, internal all view, полный dashboard/фильтры/выгрузки/pull API. Импорт и весь Release2 остаются открытыми. Azure dev не обновлён; новые платные ресурсы не создавались. Git-публикация, hosted CI, реальный OIDC/providers и production не приняты этим документом.
