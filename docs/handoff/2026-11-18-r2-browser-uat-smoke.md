# R2 browser UAT — подготовка первого этапа

Проверен точный исходник **`f4091c7b597d28c98958e0a21da547947b37dba6`**. Работа выполнена в отдельном `r2-browser-uat-smoke/source`; занятый интеграцией checkout не изменён. От первоначально проверенного `c3e47d8835861f285a4c98748281009d47cae72b` изменились только sticky denial на странице прогноза и четыре тестовых файла; ни один из 87 маршрутов и их policy/locale dependencies не изменён. Основание: каноническое русское ТЗ v1.4 от 16 ноября, §12 ACC-01–02/06, LPS-03, NFR-13, поставка тестовых/UAT records §13 и этап 10 roadmap.

Наличная история не содержит эквивалента общего четырёхбраузерного smoke. Committed `operator-requests-browser.ts`/`operator-visits-browser.ts`, исторические packets экранов и миграционный IdP fixture решают отдельные задачи; некоторые явно заменяют SessionService и `/me`. NFR-07 сохраняет свою отдельную область. Новый runner использует его существующие loopback/UUID проверки, не добавляя dependencies или меняя lockfile.

Добавлен [runbook](../deployment/browser-uat.md) и Node/W3C WebDriver runner: шесть ролей, EN/RU/KK, 87 строк на каждый из четырёх независимых каналов. Проверяются живые landing, клики разрешённых ссылок, отсутствие запрещённых ссылок/возврат по запрещённому deep link, реальное scoped `/me`, GET200/403, локализованные title/h1, готовность и фокус окна. Предусловия привязывают временное окно, exact HEAD, полный build asset set/live bytes, SPA fallback и owner marker. Только сохранённые настоящие синтетические сеансы; никаких auth/API response overrides.

Офлайн-результат: **48/48 Node tests passed**, 0 skipped; [машинный receipt](2026-11-18-r2-browser-uat-evidence.json) содержит хеши восьми проверенных файлов. Отдельно пройдены `node --check` и `git diff --check`. Контроли отвергают внешние URL, чужую сборку/asset/SPA bytes, истёкшее окно, неполные/общие сеансы, неподтверждённые реальные сервисы, неверные JSON/no-store/status, не тот браузер, WebKit/headless substitute, ошибки и скрытое окно; проверены отсутствие приватных полей в output и отказ выпускать success по неполным/дублированным строкам. Это тесты harness на синтетических контролях, **не UAT приложения**.

После независимого review усилены пять границ: подписанный macOS product + pinned executable/version вместо UA-only идентификации (фактический binary/headed отдельно owner-attested); whole Git status и bytes всех tracked файлов, полный recursive dist с отказом symlink/лишних файлов; точные problem+json/status/code/instance для отказа; видимая ready-часть и итог+таблица/empty LPS; подтверждённый DELETE с двумя bounded попытками и обязательным owner-destroy при unknown без записи IDs. Отдельно read-only проверены все tracked bytes/modes чистого frozen checkout `f4091c7`; браузеры не запускались. Новые синтетические контроли воспроизводят каждый прежний пробел, включая unsigned Chrome-shaped bundle, moz:headless, скрытый ready, extra root/nested dist, assume-unchanged root config и потерю DELETE-ответа.

LPS-проверка уточнена по действующей спецификации: администратор, SME и директор входят в staff и имеют чтение/CRUD всех бизнес-полей. В матрице администратор теперь открывает `/lps` ссылкой и получает GET200; запрещённым остаётся `/catalog`. Подтверждения в точном кандидате: `specification-v1.4.ru.md:556,837`, `packages/contracts/src/lps.ts:20`, `policy-rules.ts:83–94`, `apps/web/src/components/app/app-shell.tsx:139`, `apps/api/src/modules/lps/lps.service.ts:55–63,183–190`. Сохранение migration resolution проходит тем же `lps.edit` класса G; это не узкое административное исключение. Старый EN ACC-06 не является основанием текущего expected refusal. Число строк остаётся 87 на канал.

Наблюдённый inventory macOS:

| Канал | Браузер | Драйвер в системных путях/PATH | Реальный smoke |
|---|---|---|---|
| Chrome | 157.0.8103.79 | Не найден | Не выполнен |
| Edge | Не найден в `/Applications` | Не найден | Не выполнен |
| Firefox | Не найден в `/Applications` | Не найден | Не выполнен |
| Safari | 26.5 | SafariDriver найден | Не выполнен |

Актуальность этих browser releases через внешние источники не проверялась. Safari Remote Automation не включалась и её доступность не заявляется. Cached Chromium не засчитывается ни за один отсутствующий канал.

Владелец подтвердил отсутствие шести текущих тестовых сеансов: локальная Compose-база относится к старому этапу, Azure dev не обновлялся. Поэтому реальных browser rows **0/348**, успешных каналов **0/4**. Ни браузерный драйвер, ни app/DB/Docker/Azure/worker/SMTP/Adata не запускались. Секреты/сеансы не читались и не выпускались. Следующий шаг — подготовить подтверждённый изолированный стенд и сохранённые реальные сеансы по runbook, затем выполнить четыре независимых канала. Полный UAT/ACC-01–02/NFR-13/§13 и production approval остаются открытыми.
