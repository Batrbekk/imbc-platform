# Браузерная приёмка: первый этап только для чтения

Основание — ТЗ v1.4: §12 ACC-01–02, NFR-12–14 и §13 «Test results». Проверяемый исходник этого набора — **`c3e47d8835861f285a4c98748281009d47cae72b`**, Release 2. Изменение приложения требует новой проверки матрицы и явного обновления `SOURCE`; runner не подменяет его текущим HEAD автоматически.

`scripts/uat/run.mjs` выполняет настоящую навигацию через W3C WebDriver, обычные ссылки приложения и меню языка EN → RU → KK. Подстановка ответов, обход `/me`, dev-login, создание сеансов, вход по паролю и действия над данными отсутствуют. Нужны уже сохранённые действующие BFF-сеансы шести синтетических пользователей из подтверждённого одноразового стенда. Восстановление cookie в новом окне **не проверяет OIDC, MFA, OTP, регистрацию или выход**.

Существующие `operator-requests-browser.ts`, `operator-visits-browser.ts` и исторические packets отдельных экранов остаются полезными функциональными доказательствами, но часть их контроллеров `/me` и SessionService заменена fixtures. Они не являются общей приёмкой точного R2. `scripts/nfr07` решает другую задачу — нагрузку; здесь повторно используются его проверка literal loopback и формат UUID. Новых зависимостей и изменений lockfile нет.

## Проверяемая матрица

Для каждого языка:

| Роль | Переход с `/` | Разрешённые ссылки | Запрещённые прямые адреса |
|---|---|---|---|
| Производитель | `/profile` | `/account` | `/catalog`, `/lps` |
| SME (`expert`) | `/reviews` | `/catalog`, `/lps`, `/account` | `/admin/accounts` |
| Администратор | `/admin/accounts` | `/references`, `/account` | `/catalog`, `/lps` |
| Директор | `/dashboard` | `/catalog`, `/lps`, `/account` | `/admin/accounts` |
| Оператор | `/dashboard` | `/catalog`, `/lps/operator`, `/account` | `/reviews` |
| Наблюдатель | `/dashboard` | `/catalog`, `/account` | `/lps`, `/admin/accounts` |

Всего **87 строк на канал**, 348 для четырёх браузеров. Перед каждой строкой runner открывает `/` и проверяет landing роли. Разрешённая страница открывается кликом по реальной ссылке; для запрещённой ссылки проверяется её отсутствие в видимой навигации, затем выполняется прямой переход и проверяется возврат на landing. Считываются текущий язык, единственный локализованный h1 и document.title, готовность данных, отсутствие skeleton/ошибок, видимость и фокус окна. Переключение языка выполняется штатным меню и должно сохранить путь.

Каждой строке соответствует реальный браузерный `GET` основного API страницы: own profile, review queue, accounts, dashboard, catalog search, dictionary entries, LPS entries либо `/auth/me`. Разрешённому чтению нужны 200, JSON, `no-store` и основные признаки контракта; каталогу дополнительно нужны `contractVersion=2` и правильная internal/public проекция. Отказу нужны ровно 403 и Problem Details status=403. 401, 404, редирект, HTML и пустой 200 отказом не считаются. `/me` до и после связывает ответ с сохранёнными actor/org/role и пройденными gates. Это ограниченные проверки структуры, не замена полных contract/tenant/file-policy тестов.

## Подготовка владельцем стенда

Runner ничего не разворачивает и не включает: ни Docker, Azure, БД, worker, SMTP/Adata, ни WebDriver-сервис. Владелец отдельно подготавливает изолированный loopback-стенд с настоящими AppModule, SessionService, политиками БД и built SPA. Производственные провайдеры выключены, workers остановлены, данные и получатели только синтетические `.local`. Браузер должен иметь сетевой доступ только к этому стенду. GET приложения может штатно обновить метаданные сеанса или записать аудит отказа; бизнес-мутации runner не отправляет.

1. Зафиксировать чистый checkout на указанном `SOURCE`, build receipt и конфигурацию стенда. Production build должен находиться в его `apps/web/dist`. Владелец отвечает за происхождение build и реальный backend; сам marker не доказывает эти факты.
2. Сохранить шесть действующих **настоящих** сеансов после обычных gates. Каждый actor уникален, принадлежность организации корректна. Проверка читает подготовленный профиль производителя и данные разрешённых экранов; незавершённые gates или error states останавливают сценарий. Не использовать прежние role-name cookies и mocked `/me`.
3. Создать приватный fixture: обычный файл 0600 в собственной директории 0700, абсолютный canonical path без symlink. Не коммитить и не выводить его в терминал.
4. Стендовый wrapper публикует **только несекретный marker** на `GET /__imbc_uat/<cohort>.json`, вне исходников приложения. Он не перехватывает бизнес-API. Все остальные SPA-адреса должны отдавать точные bytes `dist/index.html`; dev Vite/HMR не подходит.
5. Владелец запускает выделенный локальный W3C-драйвер реального нужного браузера. Только loopback, без verbose/debug/HTTP body/performance логов; stdout/stderr драйвера не сохранять. Обычный пользовательский browser profile не присоединять. Safari требует установленного Safari и заранее разрешённой владельцем Remote Automation; runner не меняет эту настройку. ChromeDriver, MSEdgeDriver и GeckoDriver устанавливаются отдельно владельцем с версиями, совместимыми с соответствующими браузерами. Автоустановки/скачивания нет.

Fixture JSON имеет ровно следующие поля:

| Поле | Значение |
|---|---|
| `schemaVersion`, `purpose` | `1`, `imbc-uat-readonly-disposable` |
| `cohort` | 12 lowercase hex, уникальная когорта стенда |
| `target` | literal `http(s)://127.0.0.1:port` или `[::1]:port`, порт 1024–65535, без пути/userinfo |
| `sourceRoot`, `sourceSha` | Canonical абсолютный checkout стенда; точный `SOURCE` выше |
| `configSha256` | SHA-256 приватного нормализованного описания условий/build receipt; не секретные значения в отчёте |
| `window` | `{ "from": <epoch-ms>, "until": <epoch-ms> }`, действующее окно максимум 24 часа |
| `attestation` | Все true: `disposable`, `syntheticOnly`, `realAppModule`, `realSessionService`, `noResponseOverrides`, `providersDisabled`, `workersStopped` |
| `cookieName` | `imbc-session`; `__Host-imbc-session` только с HTTPS |
| `sessions` | Ровно шесть объектов `{role, accountId, organizationId, email, session}`; роли из таблицы; email строго `<role>@uat-<cohort>.local`; сохранённый session token — 43 base64url символа. Не генерировать фиктивные значения для реального запуска |
| `assets` | Массив `{path, sha256}` для `/index.html`, `/favicon.png` и **всех** built assets в `/assets/` (JS, CSS, WOFF2 и изображения, включая IMBC logo); lowercase SHA-256 точных bytes |

Marker содержит ровно `{purpose, cohort, sourceSha, configSha256, window}` из fixture. Его подлинность подтверждает владелец отдельно. Runner наблюдает совпадение marker, чистого HEAD, полного набора локальных build-файлов, live bytes каждого asset и реальных SPA fallback до и после канала. Он также проверяет загруженные окном ресурсы: только эти assets и same-origin API. Это связывает наблюдения с предоставленным build; криптографическое доказательство происхождения backend/БД или build из исходников не заявляется.

## Запуск и доказательства

Сначала без браузеров и сети:

```sh
node --test scripts/uat/contract.test.mjs
node scripts/uat/inventory.mjs
```

После подготовки владельцем, отдельный запуск и отдельный новый report для каждого **настоящего** канала:

```sh
node scripts/uat/run.mjs --confirm-disposable \
  --fixture /private/uat/fixture.json --channel chrome \
  --webdriver http://127.0.0.1:4444 --output /private/uat/chrome-report.json
```

Повторить с `edge`, `firefox`, `safari` и соответствующим выделенным драйвером/новым output. Сервис драйвера уже должен работать; runner создаёт и закрывает только принадлежащие ему automation-сеансы. По роли создаётся новое окно/контекст, прошлый закрывается; восстановленный серверный сеанс не отзывается. Во время сценария окно оставляют видимым и в фокусе. Никакие вкладки пользователя не используются.

`browserName` и реальная UA/version должны соответствовать каналу. Headless, WebKit вместо Safari и Chrome вместо Edge отклоняются. Отсутствующий браузер/драйвер означает «не выполнено», а не пропуск с успехом. Inventory показывает установленную версию; актуальность релиза нужно сверить отдельно на дату приёмки.

Receipt не содержит email, actor/org IDs, cookies, содержимое ответов, DOM, screenshots, HAR, login URLs или полные сообщения драйвера. Есть только фиксированные пути, роль/язык, статус и predicates, точная версия браузера, SHA-256 window handle, timestamps и digest привязки. Связь с живым окном наблюдается через WebDriver handle/current URL и document state до/после чтения. Ошибки выходят фиксированными кодами. Report пишется 0600 с `wx`; существующий файл не перезаписывается. `passed-readonly-smoke` возможен только для всех 87 различных строк и успешной повторной проверки привязки. Любой сбой даёт ненулевой exit code и incomplete/not-run. Не сливать удачные строки разных сборок в один «пройденный» канал.

До полного ACC-01/02 и NFR-13 остаются четыре фактических прохода на актуальных браузерах и принятом стенде, человеко-проверка layout/accessibility/переводов, полный список сценариев каждой роли и требования за пределами чтения. В частности: auth/OTP/registration/logout/session changes; профиль/проверки и согласования; NDA publication/acceptance; STR/KTRE/forecast; AGAR; requests/notes/marks; uploads/downloads/scopes; subscriptions/Pull; LPS CRUD, отказ мутаций и counts/history; ошибки/восстановление, мобильный просмотр, performance и миграционная приёмка. Этот smoke не закрывает §13, ACC-06 или всю production-приёмку.
