# IMBC: dev-среда в Azure

Конфигурация одного dev-сервера для Docker-стека IMBC. Здесь используются вымышленные демо-данные и Mailpit с Azure Communication Services SMTP relay: настоящие адреса получают письма, письма демо-адресам `.local` остаются в Mailpit. Для шести seed-аккаунтов и отдельного тестового администратора задан OTP `000000` без письма; исключение ограничено списком UUID и ожидаемых ролей. Общая авторизация использует собственные экраны IMBC на shadcn/ui; у ролей есть стартовые страницы и демо-экраны только для чтения, предметные кабинеты ещё разрабатываются. С 12.11.2026 стенд работает на спецификации v1.3 — см. [Переход на спецификацию v1.3](#переход-на-спецификацию-v13); этап 1 (регистрация, организации, аккаунты) выкачен 13.11.2026 (`306b58e`), этап 2 (справочники, файлы, уведомления) реализован в ветке `feat/stage-2-foundation` и выкачен 14.11.2026 (`335ef02`, [проверка выката](verification-2026-11-14.md)) — [порядок выката](#справочники-файлы-и-уведомления-этап-2). Эта инструкция описывает конфигурацию и обслуживание, а результаты проверки конкретного развёртывания фиксируются отдельно.

## Ресурсы и адреса

| Параметр | Значение |
|---|---|
| Resource group | `imbc-dev-rg` |
| VM | `imbc-dev` |
| Регион | `$LOCATION` |
| Размер | `Standard_D4as_v5`: 4 vCPU, 16 ГБ RAM |
| ОС | Ubuntu 24.04 LTS |
| Диск | Standard SSD LRS, 128 ГБ |
| Статический публичный IP | `${DEV_PUBLIC_IP}` |
| DNS | `${DEV_HOST}` |
| SSH-пользователь | `$ADMIN_USER` |
| SSH-ключ на локальной машине | `${SSH_KEY}` |
| Исходники и серверная конфигурация | `${HOME}/imbc-platform` |

Локальный Bash: в доверенном терминале загрузите частный профиль своей среды (вне Git) или задайте переменные интерактивно. Введите действительные значения, не подставляйте образцы. Скрипты останавливаются, если обязательного значения нет.

```bash
read -rp 'Azure resource group: ' RG
read -rp 'VM name: ' VM
read -rp 'Azure region: ' LOCATION
read -rp 'Azure DNS label: ' DNS_LABEL
read -rp 'Deployment SSH user: ' ADMIN_USER
read -rp 'Absolute SSH key path: ' SSH_KEY
export RG VM LOCATION DNS_LABEL ADMIN_USER SSH_KEY
DEV_HOST="$(az vm show -d -g "$RG" -n "$VM" --query fqdns -o tsv)"
DEV_PUBLIC_IP="$(az vm show -d -g "$RG" -n "$VM" --query publicIps -o tsv)"
export DEV_HOST DEV_PUBLIC_IP
```

Для первого `up` достаточно первых шести значений; получите адреса после создания VM. Далее `${HOME}/imbc-platform` в командах **на VM** — рабочее дерево вошедшего пользователя развёртывания. Регион и метку DNS нельзя угадывать из имени проекта.

Платформа: `https://${DEV_HOST}`. Уполномоченный оператор задаёт DNS в переменной среды GitHub **dev → AZURE_DEV_HOST** (без схемы или пути). Публичного значения по умолчанию нет. Чтобы владелец обновил переменную из своего приватного окружения без вывода значения, достаточно:
```bash
printf '%s' "${DEV_HOST:?Set DEV_HOST locally}" | gh variable set AZURE_DEV_HOST --env dev
```
Конвейер проверяет значение до входа в Azure, а имя пользователя выбранной VM получает из её ARM-профиля во время запуска (NFR-11).

| Сервис | Ссылка |
|---|---|
| OpenAPI | `/api/docs` от корня выбранной среды |
| API readiness | `/api/health/ready` от корня выбранной среды |
| Mailpit | `/dev-mail/` от корня выбранной среды |
| Keycloak admin | `/kc/admin/` от корня выбранной среды |

## Доступ и секреты

HTTPS/443 доступен всем получателям ссылок, в том числе с мобильных устройств и из других сетей. SSH/22 ограничен в NSG адресами из `ALLOW_FROM` (по умолчанию текущий IP разработчика). HTTP/80 доступен для ACME-проверок сертификата и перенаправления на HTTPS. Caddy завершает TLS и передаёт запросы прямо в API, Web, Keycloak или Mailpit. Сервисы данных не имеют публичных портов; диагностические порты nginx/8080, Mailpit/8025 и RustFS console/9001 слушают только localhost VM.

Caddy разрешает `/dev-mail/`, `/kc/admin/` и `/kc/realms/master/` только адресам из серверной `ADMIN_ALLOWED_IPS`. Проверяется адрес TCP-соединения, а не переданный клиентом `X-Forwarded-For`; регистр, завершающие слеши и неоднозначные пути не обходят ограничение. При отсутствии переменной разрешён только loopback. Пользовательский realm `$ADMIN_USER`, формы входа, ресурсы темы и регистрация остаются публичными. Mailpit дополнительно требует свой пароль.

Подключение из локального репозитория:

```bash
./infrastructure/azure/deploy.sh ssh
```

Или напрямую:

```bash
ssh -i "$SSH_KEY" "${ADMIN_USER}@${DEV_HOST}"
```

Основная конфигурация и секреты хранятся на VM в `${HOME}/imbc-platform/.env` с правами `0600`. Отдельный SMTP relay-секрет находится в `infrastructure/mailpit/.env.smtp-relay.yaml`, также `0600`. Скрипт создаёт основную `.env` при первом запуске, сохраняет серверные файлы при обновлениях и не выводит секреты через `info`. Нужные значения основной `.env` доступны через SSH:

- `KEYCLOAK_DEV_USER_PASSWORD` — начальный пароль демо-пользователей; адреса и роли перечислены в разделе 11 README.
- `ADMIN_ALLOWED_IPS` — разрешённые IP/CIDR через пробел для служебных страниц; при первой настройке берётся `ALLOW_FROM` и loopback, после этого значение сохраняется.
- `MAILPIT_UI_AUTH` — логин и пароль Mailpit в формате `логин:пароль`. После входа откройте письмо адресату и используйте код для входа в платформу.
- `KEYCLOAK_ADMIN_USER` / `KEYCLOAK_ADMIN_PASSWORD` — отдельная консоль администрирования Keycloak.
- `S3_ACCESS_KEY` / `S3_SECRET_KEY` — консоль S3.

Mailpit хранит копии отправленных кодов входа и ссылок установки пароля. OTP для явно настроенных демо-аккаунтов не отправляется и в Mailpit не появляется; остальные письма этим адресам сохраняются в Mailpit. Для реальных получателей доставка уже подключена через Azure SMTP relay; адреса `.local` наружу не пересылаются. Настройки и ограничения описаны в разделе «Реальная почта» ниже.

Консоль S3 доступна через туннель, который нужно оставить работающим:

```bash
ssh -i "$SSH_KEY" -N -L 9001:127.0.0.1:9001 "${ADMIN_USER}@${DEV_HOST}"
```

Затем откройте [http://127.0.0.1:9001](http://127.0.0.1:9001) на своей машине.

## Обновление приложения

Из корня локального репозитория с действующим `az login`:

```bash
./infrastructure/azure/deploy.sh redeploy
```

Команда отправляет текущие локальные исходники, включая ещё не закоммиченные изменения, пересобирает контейнеры, синхронизирует управляемые настройки realm и проверяет готовность Compose и HTTPS API. Локальные `.env*`, `.git`, зависимости и результаты сборки не загружаются; версионируемые `.env.example` передаются отдельно. Существующие серверные `.env` и relay-секрет, Docker volumes с данными и тома TLS Caddy сохраняются. Автоматическое применение миграций выполняет сервис `migrate`.

Исходники сначала попадают во временный каталог на VM, затем `deploy.sh` запускает от root `infrastructure/azure/vm-deploy.sh` — тот же скрипт, что и [конвейер](#конвейер-развёртывания): блокировка от параллельного развёртывания, проверка `.env`, дополнение каталога приложения через `rsync` (файлы, удалённые локально, на сервере, как и раньше, остаются), Compose, realm и проверки. Ход выводится в терминал и сохраняется в `/var/log/imbc-deploy/`; в `.deployed-source-commit` записывается локальный `HEAD`. На VM нужен `rsync` (на новых VM ставится cloud-init).

Если внешний IP изменился, выполните `up` с новым `ALLOW_FROM`: он обновляет только SSH allowlist. Для доступа к служебным страницам одновременно задайте `ADMIN_ALLOWED_IPS`; существующее значение не заменяется автоматически. Публичный сайт не привязан к этим IP.

```bash
./infrastructure/azure/deploy.sh up
```

Для заранее заданного адреса:

```bash
ALLOW_FROM=1.2.3.4/32 ADMIN_ALLOWED_IPS="1.2.3.4/32 127.0.0.1/32 ::1/128" ./infrastructure/azure/deploy.sh up
```

Сначала `up` применяет и проверяет Caddy, включая отказ служебных маршрутов для недоверенного Docker-клиента, и только затем открывает HTTPS/443 в NSG для Internet. Обычный `redeploy` не меняет NSG и сохраняет `ADMIN_ALLOWED_IPS`, если новое значение не передано явно. Все остальные ключи и секреты `.env` сохраняются.

`up` использует существующую VM, если она найдена; остановленную и освобождённую VM сначала запустите командой из раздела ниже. Посмотреть актуальные адреса без вывода секретов:

```bash
./infrastructure/azure/deploy.sh info
```

Realm Keycloak импортируется только при первом создании. После каждого развёртывания `infrastructure/azure/sync-realm.py --theme imbc` обновляет разрешённый набор настроек темы, политик, событий, SMTP и клиента BFF из `imbc-realm.json` и серверной `.env`. Ещё один шаг — профиль пользователя realm (MAN-05): скрипт читает его (`kcadm.sh get users/profile`), у атрибутов `email` и `username` ставит `edit: ["admin"]` (просмотр — `admin` и `user`), у `firstName` и `lastName` снимает `required`, всё остальное оставляет как есть и записывает профиль обратно, только если что-то изменилось; в выводе — строка `User profile: email and username editable by admin only, first and last name optional (updated: email, username; optional: firstName, lastName)` или `… (already set)` при повторе. Пользователи, client secrets и посторонние настройки сохраняются. Повторный импорт realm не выполняется. Изменения управляемых полей только в консоли будут заменены следующей синхронизацией.

Смена домена или OIDC-секретов требует согласованной миграции Keycloak и серверной `.env`. Скрипт сохраняет существующую конфигурацию и останавливается, если её HTTPS-параметры не соответствуют ожидаемым.

## Конвейер развёртывания

Workflow [`.github/workflows/deploy-dev.yml`](../../.github/workflows/deploy-dev.yml) обновляет стенд без SSH и без хранимых секретов — процедура развёртывания по NFR-05. Секретов, которые нужно было бы хранить, у конвейера нет; менеджер секретов из NFR-10 он не заменяет — секреты приложения по-прежнему хранятся только в серверной `.env`.

**Состояние на 12.11.2026.** Конвейер настроен в Azure и GitHub (идентичность `imbc-dev-github-deploy`, окружение `dev` только для `main`, защита `main` с двумя обязательными проверками), но ни разу не запускался: GitHub Actions на аккаунте владельца заблокирован из-за оплаты («The job was not started because your account is locked due to a billing issue»), поэтому не запускались и проверки CI. Снять блокировку может только владелец аккаунта. Не проверены: вход конвейера в Azure через OIDC, достаточность трёх действий собственной роли для `az vm run-command`, первое развёртывание конвейером и `deploy.sh preview`. Все выкаты 12.11 выполнены вручную: `deploy.sh redeploy` из чистого checkout нужного коммита.

### Как это работает

1. **Запуск.** Автоматически — после успешного workflow `CI` для push в `main` этого репозитория. Если CI не прошёл, запуск относится к pull request или за время CI в `main` появился более новый коммит, развёртывание не начинается (новый коммит развернёт собственный запуск). Вручную — `workflow_dispatch` из ветки `main` с полем `ref`. Одновременно идёт не больше одного развёртывания: группа `deploy-dev` без отмены, `flock` на VM и ограничение Azure «один run-command на VM».
2. **Выбор коммита** (задание без доступа к Azure). `ref` превращается в полный SHA; при ручном запуске коммит должен входить в ветку или тег `Batrbekk/imbc-platform`.
3. **Вход в Azure** (задание в окружении GitHub `dev`, которое принимает только ветку `main`). `azure/login` получает OIDC-токен GitHub для окружения `dev` и входит как управляемая идентичность `imbc-dev-github-deploy`, которая доверяет ровно одному subject — тому, который GitHub выдаёт этому репозиторию (см. «Настройка»). Её роль «IMBC dev deploy» назначена только на VM `imbc-dev` и разрешает три действия: чтение VM, чтение её состояния и `runCommand`. NSG, другие ресурсы и другие проекты подписки ей недоступны.
4. **Проверка VM.** Если VM освобождена (`deallocated`) или не запущена, задание завершается с подсказкой `az vm start`.
5. **Развёртывание.** `az vm run-command invoke` выполняет от root `infrastructure/azure/vm-deploy.sh` из развёртываемого коммита с аргументами `pipeline <sha> <репозиторий> <хост> <пользователь VM>`. Скрипт проверяет аргументы, берёт блокировку, скачивает архив коммита `https://api.github.com/repos/Batrbekk/imbc-platform/tarball/<sha>`, сверяет SHA в заголовке архива и безопасно распаковывает его от имени `$ADMIN_USER`. Архив с путями `..`, абсолютными путями, ссылками за пределы каталога, жёсткими ссылками или устройствами отклоняется; коммит без `compose.yaml`, `compose.azure.yaml`, `.env.example`, `Caddyfile` или `sync-realm.py` — тоже, до любых изменений. Коммит без `vm-deploy.sh` и `check-deploy-result.sh` отклоняет ещё workflow. Далее — те же шаги, что у `deploy.sh redeploy`: проверка серверной `.env`, синхронизация в `${HOME}/imbc-platform`, `docker compose -f compose.yaml -f compose.azure.yaml config` и `up -d --build --remove-orphans --wait`, reload Caddy, `sync-realm.py --theme imbc`, готовность HTTPS/API и отказ закрытых маршрутов.
6. **Результат.** run-command не передаёт код выхода и возвращает только около 4 КБ вывода, поэтому скрипт печатает краткую сводку и последнюю строку `IMBC_DEPLOY_RESULT=ok revision=<sha>` или `IMBC_DEPLOY_RESULT=failed step=<шаг>`. Строку разбирает `infrastructure/azure/check-deploy-result.sh` (команды workflow `::…::` в выводе VM при печати отключаются). Задание успешно только при `ok` с ожидаемым SHA и ответе `https://${DEV_HOST}/api/health/ready` с runner GitHub.

При ручном откате конвейер использует интерфейс скрипта из выбранного SHA. Предыдущие версии принимали четыре аргумента; имя системного пользователя для новой версии получается из профиля VM. Имя хоста для шага проверки задайте в GitHub Environment `dev`: из локального checkout выполните `printf '%s' "${DEV_HOST:?Задайте DEV_HOST локально}" | gh variable set AZURE_DEV_HOST --env dev`. Значение не нужно коммитить или публиковать.

Синхронизация конвейера приводит каталог приложения к коммиту: файлы, удалённые из репозитория, удаляются и на сервере. Правила те же, что у `deploy.sh`: не передаются и не удаляются `.env*` (кроме `.env.example`), `infrastructure/mailpit/.env.smtp-relay.yaml`, `.git`, `node_modules`, результаты сборки, `*.pem`, `*.key`, `*.log`. Docker volumes с данными и TLS-данные Caddy находятся вне каталога и не затрагиваются. Владелец файлов — `$ADMIN_USER`. Маркеры в `${HOME}/imbc-platform`: `.synced-revision` — какой коммит синхронизирован на диск (`<sha> pipeline|local`, пишется сразу после синхронизации); `.deployed-revision` — коммит, развёрнутый конвейером, пишется **только после успешной** проверки состояния (после сбоя Compose там остаётся прежнее значение); после успешного `deploy.sh redeploy` вместо него — `.deployed-source-commit`. Миграции применяет сервис `migrate` стека, как и при ручном развёртывании (expand → migrate → contract, NFR-06); своей логики миграций у конвейера нет.

### Публичный репозиторий

Репозиторий `Batrbekk/imbc-platform` публичный, и **конвейер работает только с публичным репозиторием**: если репозиторий закрыт, workflow останавливается на первом шаге с понятной ошибкой. Для конвейера из публичности следует:

- **Журналы Actions видит любой.** Поэтому скрипт на VM выводит только названия шагов, длительность и безопасные сообщения; вывод сборки, Compose и контейнеров остаётся в журнале на VM. Секретов в конвейере нет. Переменные `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` — идентификаторы, а не секреты: без OIDC-токена этого репозитория и окружения `dev` они не дают входа.
- **Архив коммита скачивается анонимно.** Токены на VM не передаются: параметры run-command могут оставаться в настройках расширения на диске VM.
- **Форки и pull request не развёртывают.** CI для pull request выполняется с токеном только для чтения и без доступа к окружению `dev`. Автоматический запуск принимает только push в `main` этого репозитория; ручной запуск доступен пользователям с правом записи и только из `main`. OIDC-токен с нужным subject выдаётся только заданию в окружении `dev`.
- **Всё, что попало в `main`, исполняется на VM от root** — и скрипт развёртывания, и сборка контейнеров. Рекомендуется (настройки репозитория, скрипт их не меняет): защитить `main` правилами ветки — обязательный CI и ревью (12.11 включена защита с двумя обязательными проверками); ограничить разрешённые actions репозитория (Settings → Actions → «Allow select actions») теми, что используются; `deploy-dev.yml` закрепляет `actions/checkout` и `azure/login` по SHA коммита.

### Настройка

Один раз, с машины, где выполнены `az login` (Owner на `imbc-dev-rg`; либо User Access Administrator вместе с Managed Identity Contributor — одного User Access Administrator для создания идентичности недостаточно) и `gh auth login` (администратор репозитория):

```bash
./infrastructure/azure/setup-github-deploy.sh plan   # только чтение: подписка, состояние, subject, порядок действий
./infrastructure/azure/setup-github-deploy.sh apply --yes --subscription-name "<имя подписки>"   # создать; повторный запуск безопасен
```

Без `--yes` (или `IMBC_SETUP_CONFIRM=yes`) `apply` и `destroy` только печатают цель — подписку, resource group, VM, репозиторий и subject — и останавливаются.

**Проверка подписки.** Скрипт работает в текущей подписке `az account`, но идентификатор подписки берёт из ID найденной VM `imbc-dev` в `imbc-dev-rg` и останавливается, если он не совпадает с контекстом `az` или RG и VM там нет. GUID подписки в репозитории не хранится. Кроме того, `apply` и `destroy` требуют, чтобы оператор сам назвал подписку: `--subscription-name "<имя>"` или `IMBC_SETUP_SUBSCRIPTION_NAME`. Имя сравнивается с `az account show --query name`; если имя не указано или не совпадает, скрипт останавливается до любых изменений. `plan` печатает имя текущей подписки.

**Роль и назначения.** Роль «IMBC dev deploy» `apply` обновляет, а `destroy` удаляет только если это собственная роль (CustomRole) с областью назначения ровно `imbc-dev-rg`. Роль с тем же именем, но в другом состоянии, не трогается: скрипт останавливается и называет её ID. У идентичности должно быть ровно одно назначение — эта роль на VM. Любые другие `plan` показывает как проблему, `apply` с ними не начинается и проверяет это же в конце. Если назначение уже создано, но ещё не видно в списке (`RoleAssignmentExists`), это считается успехом. Ошибка `az` при чтении всегда останавливает скрипт — она не выглядит как «ресурса нет».

**Subject federated credential** скрипт не задаёт литералом, а читает из настроек OIDC репозитория (`GET repos/Batrbekk/imbc-platform/actions/oidc/customization/sub`): при `use_immutable_subject: true` это `<sub_claim_prefix>:environment:dev` (сейчас — `repo:Batrbekk@31662578/imbc-platform@1452122366:environment:dev`), иначе `repo:Batrbekk/imbc-platform:environment:dev`. Если настройки не читаются или задан собственный шаблон (`use_default: false`), скрипт останавливается. `plan` печатает subject и его источник. Если настройки OIDC репозитория изменятся, повторите `apply`.

**Порядок `apply`:** сначала окружение GitHub `dev` (custom branch policies, единственная политика — ветка `main`) и его проверка; только затем в Azure — идентичность `imbc-dev-github-deploy` в `imbc-dev-rg`, один federated credential (issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange`, вычисленный subject; остальные удаляются), роль «IMBC dev deploy» с областью назначения `imbc-dev-rg` и её назначение на VM `imbc-dev`; затем переменные окружения `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`. В конце состояние перечитывается, и `apply` завершается ошибкой, если окружение не ограничено веткой `main` или subject не совпадает. Скрипт отказывается работать с другими resource group, VM, идентичностью или репозиторием без явного `IMBC_SETUP_ALLOW_OTHER_TARGET=yes`, различает «ресурса нет» (HTTP 404) и ошибки доступа и не выводит токены.

Выполните `apply` до того, как `deploy-dev.yml` попадёт в `main`: GitHub создаёт окружение, упомянутое в workflow, автоматически и без ограничения веток. Перед первым запуском убедитесь, что на VM есть `rsync` (`command -v rsync`) и что серверная `.env` содержит `ADMIN_ALLOWED_IPS`; иначе сначала выполните `deploy.sh redeploy`.

### Предпросмотр синхронизации

**Перед первым запуском конвейера обязательно посмотрите предпросмотр.** Каталог на VM до сих пор заполнялся с машины разработчика и может содержать файлы, которых нет в репозитории; первая синхронизация конвейера удалит все такие файлы, кроме защищённых правилами (`.env*`, relay-секрет, `node_modules`, результаты сборки и т. д.).

```bash
./infrastructure/azure/deploy.sh preview "$(git rev-parse origin/main)"   # любой отправленный в GitHub SHA
```

Команда работает по SSH: скачивает на VM архив этого коммита и запускает `vm-deploy.sh preview` — `rsync -n --delete` с теми же параметрами и правилами из того же определения, что и настоящая синхронизация. Выводится число и список удалений (`*deleting`) и изменений (`>f+++…` — новый файл, `>fc…` — другое содержимое, `.f…p…` — права). Каталог приложения, контейнеры, журналы и блокировка не затрагиваются; временный каталог загрузки удаляется. На VM передаётся `vm-deploy.sh` из самого этого коммита (`git show <sha>:infrastructure/azure/vm-deploy.sh`), поэтому правила совпадают с теми, что применит конвейер; коммит должен быть в локальном репозитории (`git fetch`) и уже содержать режим `preview`.

### Развернуть ветку или коммит вручную

Actions → **Deploy dev** → **Run workflow**, ветка workflow — `main`, в поле `ref` — ветка, тег или полный SHA. Из терминала:

```bash
gh workflow run deploy-dev.yml --repo Batrbekk/imbc-platform --ref main -f ref=<ветка|тег|SHA>
```

Коммит должен быть отправлен в репозиторий и содержать `infrastructure/azure/vm-deploy.sh` и `infrastructure/azure/check-deploy-result.sh`. Стенд остаётся на этом коммите до следующего push в `main`, который снова развернёт `main`.

### Журналы

- **GitHub Actions** — краткая сводка шагов и строка результата в задании «Deploy to Azure dev».
- **VM** — полный журнал каждого запуска: `/var/log/imbc-deploy/deploy-<время>-<режим>-<sha>-<pid>.log`, каталог `0700` и файлы `0600` root, хранятся последние 20. Сюда же пишет `deploy.sh redeploy`.

```bash
./infrastructure/azure/deploy.sh ssh
sudo ls -t /var/log/imbc-deploy/
sudo less "/var/log/imbc-deploy/$(sudo ls -t /var/log/imbc-deploy/ | head -n 1)"
cat ${HOME}/imbc-platform/.deployed-revision ${HOME}/imbc-platform/.synced-revision
```

Без SSH, с правами владельца подписки (вывод — только у вас в терминале; журнал не публикуйте целиком):

```bash
az vm run-command invoke -g imbc-dev-rg -n imbc-dev --command-id RunShellScript \
  --scripts 'tail -n 60 "$(ls -t /var/log/imbc-deploy/*.log | head -n 1)"' --query 'value[0].message' -o tsv
```

### Откат

Запустите ручное развёртывание с `ref` = SHA предыдущего рабочего коммита (история запусков Deploy dev, `git log`). Откатывается код, а не схема БД: миграции идут только вперёд, и схема совместима с предыдущей версией приложения (NFR-06), поэтому безопасен откат на непосредственно предыдущую версию; при откате дальше проверьте миграции между версиями. Коммиты старше конвейера (без `vm-deploy.sh`) workflow отклоняет — разверните их через `deploy.sh redeploy` из checkout нужного коммита. Следующий push в `main` вернёт стенд на `main`; чтобы этого не произошло, временно отключите workflow.

### Отключение

- **Временно:** Actions → Deploy dev → ⋯ → Disable workflow или `gh workflow disable deploy-dev.yml --repo Batrbekk/imbc-platform`. Обратно — `gh workflow enable`.
- **Полностью:** `./infrastructure/azure/setup-github-deploy.sh destroy --yes --subscription-name "<имя подписки>"` — в обратном порядке: сначала доверие Azure (назначение роли, federated credentials и идентичность, затем роль по её ID), потом окружение `dev` с переменными. Без `--yes` только показывает, что будет удалено. Ручной `deploy.sh` продолжает работать.

### Что остаётся вручную

- Создание VM и первое развёртывание с генерацией серверной `.env`: `deploy.sh up`.
- `ALLOW_FROM` и `ADMIN_ALLOWED_IPS`: их значения — IP разработчика, конвейер их не знает. Если в `.env` нет `ADMIN_ALLOWED_IPS`, конвейер останавливается на шаге `env`.
- NSG, открытие HTTPS/443 после первой проверки Caddy (`up`), запуск освобождённой VM (`az vm start`).
- Ротация relay-секрета Mailpit, смена домена или OIDC-секретов с миграцией Keycloak.
- Смена DNS-имени стенда: оно задано в `deploy-dev.yml` (`DEV_HOST`) и должно совпадать с `PUBLIC_HOST` серверной `.env`.
- **Ограничение: только публичный репозиторий.** Если репозиторий станет закрытым, конвейер остановится; прежде чем снова запускать его, нужен другой канал исходников без токена в параметрах run-command — например, ключ развёртывания только для чтения на VM или управляемый run-command с защищёнными параметрами. Ручной `deploy.sh` от этого не зависит.

## Переход на спецификацию v1.3

Спецификация v1.3 (раздел 3.1, UPD-06) переименовала роль и тип организации `spectator` в `observer` и статус актуальности профиля `inactive` в `unresponsive`; профиль unresponsive остаётся видимым и сортируется ниже (UPD-04). Демо-наблюдатель `spectator@spectator.local` стал `observer@observer.local`. Переход шёл по правилу expand → перенос данных → contract (NFR-06) и завершается релизом contract — миграцией `0006_spec_v13_contract` этапа 1.

- **Expand и перенос данных** выполнены на dev-стенде 12.11.2026 первым выкатом ветки `feat/spec-v1.3-contracts` (`851660b`): миграция `0003_spec_v13_expand` добавила новые значения, прежние остались в типах; перенос `backfillSpecV13()` после миграций заменил данные, а seed и `sync-realm.py` переименовали демо-наблюдателя на месте (id, пароль и пара в `DEV_FIXED_OTP_ACCOUNTS` сохранились). В журнале `migrate` была строка «Перенос v1.3: organizations 1, user_accounts 1, manufacturer_profiles 0, catalog_visible 0». Стенд работает на ветке `demo/prototype-cabinets` (`8c748ea`), миграции `0000`–`0005` применены.
- **Contract** (`0006`): из типов `role`, `organization_type` и `update_status` удаляются `spectator` и `inactive`, удаляются пустые таблицы каркаса `external_checks`, `nda_versions`, `nda_acceptances` и тип `check_status`. Вместе с ним из кода удалены перенос данных (`backfill.ts`), псевдоним роли `spectator` в `DEV_FIXED_OTP_ACCOUNTS` и переименование демо-наблюдателя в seed и `sync-realm.py`. Состояние аккаунта `inactive` (тип `account_state`, AUTH-07) не меняется: это другое понятие.

### Релиз contract (0006)

Миграция сначала проверяет данные: если в `organizations.type` или `user_accounts.role` осталось `spectator`, в `manufacturer_profiles.update_status` или `catalog_visible.update_status` — `inactive`, или в одной из таблиц каркаса есть строка, она останавливается с ошибкой `spec v1.3 contract: …` до любой правки. Миграции выката мигратор применяет одной транзакцией, поэтому база остаётся в прежнем состоянии, `migrate` завершается ошибкой, а новые `api` и `worker` не стартуют (`service_completed_successfully`). Прямой выкат на базу версии до v1.3 так и остановится: переноса данных в этой версии больше нет — сначала нужен выкат любой версии v1.3 до contract (например, `8c748ea`).

**Что выкатывается на стенд.** Стенд работает на ветке стенда `demo/prototype-cabinets` (`8c748ea`): в её дереве есть прототип кабинетов (`apps/api/src/modules/prototype/*`, `apps/api/src/database/prototype-store.ts`, `packages/contracts/src/prototype.ts`, `apps/web/src/prototype/**`). Ручной выкат загружает дерево через `rsync` без `--delete` (`sync_tree` в `infrastructure/azure/vm-deploy.sh`), поэтому файлы прототипа на VM остаются, даже если в загружаемом дереве их нет. Дерево без прототипа на сборке образа остановится: `prototype.controller.ts` импортирует `prototypeWriteSchema`, а `@imbc/contracts` этой ветки его не экспортирует. Поэтому этот релиз выкатывается на стенд **из ветки стенда `demo/prototype-cabinets`, в которую влита ветка этапа**: прототип остаётся в дереве, сборка проходит. `apps/api/src/database/migrate.ts` при слиянии конфликтует: в ветке стенда он вызывает `backfillSpecV13` и сам выдаёт права, в ветке этапа перенос удалён, а права выдаёт `applyAppRoleGrants`. После слияния в нём должно быть: миграции Drizzle → при `PROTOTYPE_CABINETS=true` `createPrototypeTable(pool)` (таблица прототипа создаётся **до** выдачи прав, чтобы `GRANT` её захватил) → `applyAppRoleGrants(pool, appRole)` из `./app-role.js` (выдаёт права и отзывает UPDATE/DELETE на `audit_entries` и `nda_acceptance`); импорта `./backfill.js` и вызова `backfillSpecV13` нет — файл удалён. До выката в чистом checkout слитой ветки стенда должны пройти `pnpm install --frozen-lockfile && pnpm typecheck && pnpm build`: оставшийся на VM старый `backfill.ts` (ручной выкат его не удаляет) иначе спрятал бы забытый импорт — сборка на VM прошла бы, а локальная бы упала. Общее правило для любого выката дерева, в котором нет части файлов, лежащих на VM: до `redeploy` удалить на VM файлы, которых нет в выкатываемом коммите (см. «[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)»).

**До выката** — в `${HOME}/imbc-platform` на VM (`./infrastructure/azure/deploy.sh ssh`). Команды можно вставлять блоком: у каждой `docker compose exec -T` без входного файла стоит `</dev/null`, иначе она прочитала бы следующие строки вставленного текста. Успех команд, которые создают или меняют что-то, виден по строке `…-ok` после `&&`; если её нет, дальше не идти.

1. Строк со старыми значениями и строк в таблицах каркаса нет — все семь чисел `0`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
     select 'organizations' as t, count(*) from organizations where type::text = 'spectator'
     union all select 'user_accounts', count(*) from user_accounts where role::text = 'spectator'
     union all select 'manufacturer_profiles', count(*) from manufacturer_profiles where update_status::text = 'inactive'
     union all select 'catalog_visible', count(*) from catalog_visible where update_status::text = 'inactive'
     union all select 'external_checks', count(*) from external_checks
     union all select 'nda_versions', count(*) from nda_versions
     union all select 'nda_acceptances', count(*) from nda_acceptances;" </dev/null
   ```

   Если в первых четырёх строках не `0` — данные не перенесены: выкатите версию v1.3 до contract и повторите проверку. Если не `0` в таблицах каркаса — выкат остановить и разобраться: ни одна версия приложения эти таблицы не заполняет.

   Вторая проверка — данные не нарушают уникальные индексы `0007_accounts_registration` того же выката: организация IMBC одна (`organizations_imbc_uq`), у организаций, кроме производителей, нет двух одного типа с одинаковым названием без учёта регистра (`organizations_name_uq`), у организации нет двух аккаунтов роли manufacturer (`user_accounts_manufacturer_org_uq`). На стенде есть строки, внесённые руками (личный аккаунт администратора владельца, остатки сценариев регистрации — [проверка 10.11.2026](verification-2026-11-10.md)). Типы до `0006` ещё прежние, поэтому сравнение — через `::text`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
     select 'imbc_orgs' as t, count(*) from organizations where type::text = 'imbc'
     union all select 'dup_name_non_manufacturer', count(*) from (select 1 from organizations where type::text <> 'manufacturer' group by type::text, lower(name) having count(*) > 1) d
     union all select 'dup_manufacturer_acc', count(*) from (select 1 from user_accounts where role::text = 'manufacturer' group by organization_id having count(*) > 1) d;" </dev/null
   ```

   Ожидается: `imbc_orgs` — `1` (`0` на пустой базе: тогда организацию IMBC создаст `0008`), `dup_name_non_manufacturer` и `dup_manufacturer_acc` — `0`. При любом другом результате выкат не начинать: лишние строки разобрать с владельцем; ограничения не ослаблять. Иначе выкат упадёт так: `migrate` завершится ошибкой `23505` (`duplicate key value violates unique constraint …` с именем индекса), вся пачка `0006`–`0008` откатится, новые `api` и `worker` не стартуют, а прежние `api` и `worker` продолжат работать.

2. Демо-наблюдателя под прежним адресом нет ни в базе, ни в Keycloak. Проверка в базе — ожидается `0`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from user_accounts where lower(email) = 'spectator@spectator.local';" </dev/null
   ```

   Проверка в Keycloak: консоль `/kc/admin/` (с IP из `ADMIN_ALLOWED_IPS`, вход — `KEYCLOAK_ADMIN_USER` из серверной `.env`), realm `imbc`, Users, поиск `spectator@spectator.local` — пользователя нет. Почему это важно: адрес переименовывал удалённый теперь код seed и `sync-realm.py`. Если переименование не состоялось, после `0006` seed создаст второй аккаунт `observer@observer.local` в состоянии `invited`, а прежний аккаунт и пользователь Keycloak останутся под старым адресом. Если адрес найден, переименуйте его до выката так же, как это делал удалённый код. В базе:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
     UPDATE user_accounts SET email = 'observer@observer.local'
     WHERE lower(email) = 'spectator@spectator.local'
       AND NOT EXISTS (SELECT 1 FROM user_accounts WHERE lower(email) = 'observer@observer.local');" </dev/null
   ```

   В Keycloak у этого пользователя заменить email на `observer@observer.local` (username меняется вместе с ним: `registrationEmailAsUsername`; проверьте оба поля, id и пароль не меняются). Если `UPDATE` изменил 0 строк, потому что `observer@observer.local` уже есть, выкат остановить: два аккаунта нужно разобрать вручную (см. «Если второй аккаунт всё же появился»).

3. В серверной `.env` нет прежнего имени роли. Команда печатает только число строк, не содержимое файла:

   ```bash
   sudo grep -c spectator .env
   ```

   Ожидается `0`. Иначе откройте `.env` в редакторе (не выводя его в терминал) и замените в `DEV_FIXED_OTP_ACCOUNTS` роль `spectator` на `observer` в той записи кавычек, что используется в файле (`"role":"spectator"` или `\"role\":\"spectator\"`); UUID не менять. Без псевдонима `api` и `worker` с прежним именем роли не стартуют: в журнале `api` — ошибка конфигурации `DEV_FIXED_OTP_ACCOUNTS.N.role`. Если это всё же случилось при выкате, `migrate` уже применил `0006`: исправьте `.env` и повторите `redeploy` — ничего не потеряно.

4. Аккаунтов в состоянии `inactive` нет — ожидается `0`. Проверка стоит до резервной копии: найденные аккаунты разбирают с владельцем до выката, и копию снимают уже с разобранными данными, а не повторяют. Колонки `inactive_since` до выката ещё нет (её добавляет `0007`), а вернуть аккаунт `inactive` без этой отметки новым паролем нельзя (AUTH-07: возврат — пароль, заданный не раньше `inactive_since`); ни одна прежняя версия такие аккаунты не создавала:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from user_accounts where state = 'inactive';" </dev/null
   ```

   Если не `0` — выкат остановить и разобрать эти аккаунты с владельцем.

5. Резервная копия базы — единственный способ вернуться после `0006` на версию до v1.3 (см. «Откат»). `umask 077` делает файл доступным только пользователю `$ADMIN_USER`; `&& echo dump-ok` печатается, только если `pg_dump` завершился успешно — без `dump-ok` дальше не идти. Проверьте, что на диске хватит места на копию и на пробную базу (`df -h /`):

   ```bash
   umask 077
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_dump -U imbc -d imbc -Fc </dev/null > ${HOME}/backup-before-0006.dump && echo dump-ok
   ls -lh ${HOME}/backup-before-0006.dump
   ```

   Файл хранится на VM вне каталога приложения и Git; удалить его можно, когда откат на версию до v1.3 больше не нужен.

6. Копия проверяется полным пробным восстановлением в отдельную базу того же сервера. Оглавление (`pg_restore --list`) копию не проверяет: при `-Fc` в поток оно пишется до данных, и копия, оборванная посреди данных, его проходит. Пробное восстановление — это и репетиция отката:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres createdb -U imbc -O imbc imbc_restore_check </dev/null && echo createdb-ok
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_restore -U imbc -d imbc_restore_check --exit-on-error --single-transaction < ${HOME}/backup-before-0006.dump && echo restore-ok
   for db in imbc imbc_restore_check; do
     printf '%s: ' "$db"
     sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d "$db" -At -v ON_ERROR_STOP=1 -c "
       select (select count(*) from user_accounts) || ' user_accounts, ' || (select count(*) from manufacturer_profiles) || ' manufacturer_profiles';" </dev/null
   done
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres dropdb -U imbc imbc_restore_check </dev/null && echo dropdb-ok
   ```

   Ожидается `createdb-ok`, `restore-ok`, две одинаковые строки чисел и `dropdb-ok`. Запишите эти два числа: по ним проверяется восстановление при откате. Если числа разошлись, а между копией и проверкой на стенде регистрировались или создавались профили, повторите шаги 5 и 6. Если `restore-ok` нет, копия негодна: снимите её заново и не выкатывайте, пока пробное восстановление не пройдёт. `dropdb` здесь удаляет только пробную базу `imbc_restore_check`.

7. Предел чтения Adata. На стенде чтение **открыто**: в серверной `.env` стоит `ADATA_MONTHLY_LIMIT=25` (решение владельца от 12.11.2026, чтобы участники тестирования регистрировались сами); раздел «[Чтение Adata](#чтение-adata-imbc-07-ext-02)» описывает состояние по умолчанию — предел `0`, и этот выкат строку не убирает. Каждая приёмочная регистрация этапа 1, дошедшая до установки пароля, запускает платное чтение по БИН из формы: одну единицу квоты заказчика (3 000 БИН в месяц), даже если БИН вымышленный. Перед приёмкой с вымышленными БИН оператор выбирает одно из двух: либо временно ставит предел `0` (строка `ADATA_MONTHLY_LIMIT=0` в серверной `.env`, `sudo docker compose -f compose.yaml -f compose.azure.yaml up -d worker`, `ps worker` — `healthy`) и возвращает прежнее значение после приёмки тем же способом, либо осознанно тратит квоту. Попытки, закрытые пределом, получают `quota_exhausted` без запроса и ставятся снова при следующем входе, поэтому после возврата предела их расходуют следующие вошедшие производители с Draft-профилем. Значение токена `ADATA_API_TOKEN` не выводить: серверную `.env` не печатать, команды из раздела «Токен не печатать» не выполнять. Записать, каким был предел до и после.

### Что делает выкат

Шаги одинаковы для `./infrastructure/azure/deploy.sh redeploy` и для [конвейера](#конвейер-развёртывания): оба запускают на VM `infrastructure/azure/vm-deploy.sh`. Отдельной команды для перехода нет.

1. **Compose** (`up -d --build --wait`, шаг `compose-up`). Одноразовый сервис `migrate` выполняет `node dist/database/migrate.js`: применяет миграции, которых нет в базе, — на стенде с `0000`–`0005` это `0006_spec_v13_contract` и следующие миграции выката. Переноса данных больше нет: строка «Перенос v1.3: …» не печатается, в конце — «Миграции применены».
2. Затем, при `SEED_DEMO=true`, `seed.js` создаёт недостающие демо-данные; демо-наблюдатель — `observer@observer.local`, прежний адрес seed больше не переименовывает.
3. `api` и `worker` новой версии стартуют только после успешного `migrate` (`service_completed_successfully`).
4. Шаг `realm-sync`: `sync-realm.py --theme imbc` обновляет только настройки realm и клиента BFF; пользователей Keycloak он не переименовывает.
5. Готовность HTTPS/API и отказ закрытых маршрутов, как при любом выкате.

**Блокировки.** `0006` меняет тип колонок `user_accounts`, `organizations`, `manufacturer_profiles` и `catalog_visible` и берёт на них исключительные блокировки. Они держатся, пока не зафиксируется вся пачка миграций выката (`0006`–`0008`). Всё это время запросы прежнего `api`, который ещё работает, к этим таблицам ждут. Возможна взаимоблокировка с транзакцией прежнего `api`: PostgreSQL прервёт одну из них. Если жертвой окажется `migrate`, пачка откатится целиком, `migrate` завершится ошибкой, новые `api` и `worker` не стартуют, а прежний `api` продолжит работать — выкат не удался безопасно, и его можно повторить. Ручной выкат не удаляет на VM файлы, удалённые из репозитория (раздел «Обновление приложения»): оставшийся `apps/api/src/database/backfill.ts` собирается, но ничем не вызывается.

### Проверка после выката

```bash
./infrastructure/azure/deploy.sh ssh
cd ${HOME}/imbc-platform
sudo docker compose -f compose.yaml -f compose.azure.yaml logs migrate </dev/null | grep 'Миграции применены'
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
  select enum_range(null::role) as role, enum_range(null::organization_type) as organization_type,
         enum_range(null::update_status) as update_status, to_regclass('external_checks') as external_checks,
         to_regclass('nda_versions') as nda_versions, to_regclass('nda_acceptances') as nda_acceptances,
         to_regtype('check_status') as check_status;" </dev/null
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
  select email, role from user_accounts where lower(email) in ('spectator@spectator.local', 'observer@observer.local');" </dev/null
```

Ожидается: в `role` — `{manufacturer,expert,administrator,director,operator,observer}`, в `organization_type` — `{manufacturer,operator,observer,imbc}`, в `update_status` — `{active,outdated,unresponsive}`, четыре последние колонки пусты; третий запрос возвращает одну строку `observer@observer.local | observer`.

Неактивность (AUTH-07): аккаунт `inactive` без `inactive_since` никогда не вернётся новым паролем — код таких не создаёт, ожидается `0`:

```bash
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
  select count(*) from user_accounts where state = 'inactive' and inactive_since is null;" </dev/null
```

Первые переходы в `inactive` на стенде случатся не раньше 09.02.2027: аккаунты не старше 09.11.2026. С этого дня задание `inactivity-reset` шлёт письма сброса на настоящие адреса аккаунтов через почтовый отправитель стенда (адреса `.local` остаются в Mailpit).

Ожидаемый вход: `observer@observer.local` с прежним паролем демо-аккаунтов (`KEYCLOAK_DEV_USER_PASSWORD`) и кодом `000000` открывает `/dashboard`; страница компании не показывает focal point.

**Проверки этапа 1** (регистрация, организации, аккаунты). Все команды, кроме `curl`, — на VM в `${HOME}/imbc-platform`.

1. Организации NCOC, TCO и KPO есть и отмечены major operator (`0008`) — три строки, в каждой `t`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select name, type, is_major_operator from organizations where type = 'operator' and name in ('NCOC', 'TCO', 'KPO') order by name;" </dev/null
   ```

   Ожидается: `KPO|operator|t`, `NCOC|operator|t`, `TCO|operator|t`.

2. Версия NDA 1 есть и текущая (её создаёт seed при `SEED_DEMO=true`, если таблица пуста):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select version_number, is_current from nda_version order by version_number;" </dev/null
   ```

   Ожидается одна строка `1|t`; другая — разобрать до приёмки регистрации: без текущей версии принять NDA при регистрации нельзя (`nda_unavailable`).

3. У роли приложения на журнале принятия NDA только `SELECT` и `INSERT` (`applyAppRoleGrants`, append-only):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c '\dp nda_acceptance' </dev/null
   ```

   В столбце прав у `imbc_app` — `ar` (`a` — INSERT, `r` — SELECT): `imbc_app=ar/imbc`. Букв `w` (UPDATE) и `d` (DELETE) нет.

4. Консоль аккаунта Keycloak снаружи закрыта: `/kc/realms/<realm>/account` и `/kc/realms/<realm>/account/` отвечают 404 (Caddy; `realm` стенда — `imbc`). Команда — с локальной машины, не с VM; третья строка — контроль: страница OIDC остаётся открытой:

   ```bash
   for path in account account/ .well-known/openid-configuration; do
     curl -sS -o /dev/null -w "%{http_code} /kc/realms/imbc/$path\n" "https://${DEV_HOST}/kc/realms/imbc/$path"
   done
   ```

   Ожидается `404`, `404` и `200`.

5. Контейнер `nginx` (он стоит за Caddy на `127.0.0.1:8080`) в состоянии `Up`, а не `Restarting`: файл `infrastructure/nginx/nginx.conf` с ошибкой синтаксиса (например, `;` в шаблоне `location` без кавычек) не даёт ему стартовать, и контейнер уходит в перезапуск:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml ps nginx </dev/null
   ```

   В столбце `STATUS` — `Up …`; `Restarting (…)` — выкат не принят: `sudo docker compose -f compose.yaml -f compose.azure.yaml logs --tail 20 nginx` покажет `[emerg]` с номером строки.

### Файлы, которых нет в выкатываемом коммите

`deploy.sh redeploy` дополняет каталог приложения и ничего в нём не удаляет. Сборка образа (`tsc` по всему `src`) подхватывает файлы, оставшиеся от прежних выкатов. Поэтому перед выкатом дерева, в котором части файлов VM нет (откат, выкат другой ветки), эти файлы удаляют на VM. Удаляются файлы, добавленные после целевого коммита, — по всем коммитам, которые выкатывались на VM. Защищённых файлов (`.env*`, relay-секрет) в списке быть не может: Git их не отслеживает.

Развёрнутые коммиты записывает `vm-deploy.sh`: `.deployed-source-commit` (последний успешный `deploy.sh redeploy`), `.deployed-revision` (конвейер), `.synced-revision` (что синхронизировано на диск, `<sha> pipeline|local`) в `${HOME}/imbc-platform`, а также имена журналов `/var/log/imbc-deploy/deploy-<время>-<режим>-<sha12>-<pid>.log` (последние 20). Список строится локально, в чистом checkout репозитория с актуальными ветками (`git fetch`), из корня:

```bash
TARGET=   # целевой коммит, например TARGET=d6ea422
(
  set -eo pipefail
  : "${TARGET:?задайте целевой коммит}"
  ssh -i "$SSH_KEY" "${ADMIN_USER}@${DEV_HOST}" 'cd ${HOME}/imbc-platform && cat .deployed-source-commit .deployed-revision .synced-revision 2>/dev/null; sudo ls /var/log/imbc-deploy/' </dev/null \
    | sed -nE 's/^([0-9a-f]{7,40})( .*)?$/\1/p; s/^deploy-[0-9TZ]+-[a-z]+-([0-9a-f]{7,40})-[0-9]+\.log$/\1/p' | sort -u > /tmp/imbc-revs.txt
  cat /tmp/imbc-revs.txt
  while read -r rev; do
    git rev-parse -q --verify "$rev^{commit}" >/dev/null || { echo "нет в локальном репозитории: $rev" >&2; continue; }
    git diff --name-only --no-renames --diff-filter=A "$TARGET" "$rev"
  done < /tmp/imbc-revs.txt | sort -u > /tmp/imbc-added.txt
  wc -l < /tmp/imbc-added.txt
)
```

Блок выполняется в подоболочке `( set -eo pipefail; … )`: при вставке в терминал пустой `TARGET` или сбой `ssh` останавливают его на первой же строке, а не только печатают ошибку и идут дальше, к списку, построенному по пустому значению. `TARGET` остаётся в вашей оболочке — он нужен следующей команде.

Строка «нет в локальном репозитории» означает, что коммит не получен (`git fetch` нужной ветки). На стенде к этому списку должны попасть `8c748ea` и выкатываемый сейчас коммит ветки стенда. Просмотрите `/tmp/imbc-added.txt` и удалите эти файлы на VM:

```bash
ssh -i "$SSH_KEY" "${ADMIN_USER}@${DEV_HOST}" 'cd ${HOME}/imbc-platform && sudo xargs -d "\n" rm -f -- && echo rm-ok' < /tmp/imbc-added.txt
```

Если журналы старше последних 20 выкатов уже удалены, а целевой коммит содержит режим `preview`, сверьте результат: `./infrastructure/azure/deploy.sh preview <целевой коммит>` (коммит должен быть отправлен в GitHub) сравнивает дерево VM с целевым и печатает в строках `*deleting` всё, что осталось лишним, с теми же правилами защиты.

### Откат

GitHub Actions на аккаунте владельца заблокирован (раздел «Конвейер развёртывания»), поэтому любой откат делается вручную: чистый checkout целевого коммита (`git switch --detach <коммит>`, `git status --short` пуст) → удаление лишних файлов на VM («[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)», `TARGET` — целевой коммит) → `./infrastructure/azure/deploy.sh redeploy` из этого checkout → последняя строка `IMBC_DEPLOY_RESULT=ok`.

**После `0006` — на версию v1.3 до contract** (любой коммит, начиная с `851660b`; на стенде — `8c748ea` ветки `demo/prototype-cabinets`). Схема назад не откатывается и не нужна: код этих версий не пишет удалённых значений, его `backfillSpecV13()` сравнивает текст (`type::text = 'spectator'`) и на базе после `0006` ничего не меняет, Drizzle не применяет миграций старше последней применённой, а удалённые таблицы каркаса этот код не читает. Порядок — ручной, описанный выше; серверную `.env` менять не нужно, эти версии принимают роль `observer`. `migrate` прежней версии снова выдаёт роли приложения UPDATE и DELETE на `nda_acceptance` (его список прав не знает об отзыве для этой таблицы); следующий выкат этого релиза снимает их снова.

**После `0006` — на версию до v1.3** (`d6ea422`). Только восстановлением резервной копии `${HOME}/backup-before-0006.dump` (шаги 5–6 «До выката»): типам базы нужны прежние значения, а `0006` их удалила. Всё, что записано после копии, теряется. Копия восстанавливается в новую базу; живая база `imbc` не удаляется, пока замена не проверена и прежняя версия не выкачена. Команды — в `${HOME}/imbc-platform` на VM; база Keycloak `keycloak` и роли кластера не затрагиваются.

1. Остановить новую версию:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml stop api worker </dev/null && echo stop-ok
   ```

2. Восстановить копию в новую базу `imbc_restore` и проверить её: те же два числа, что записаны при пробном восстановлении (шаг 6 «До выката»), и прежние значения в типе `role` (`spectator` есть — это копия до `0006`):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres createdb -U imbc -O imbc imbc_restore </dev/null && echo createdb-ok
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_restore -U imbc -d imbc_restore --exit-on-error --single-transaction < ${HOME}/backup-before-0006.dump && echo restore-ok
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc_restore -At -v ON_ERROR_STOP=1 -c "
     select (select count(*) from user_accounts) || ' user_accounts, ' || (select count(*) from manufacturer_profiles)
       || ' manufacturer_profiles, role ' || enum_range(null::role)::text;" </dev/null
   ```

3. Выдать роли приложения `imbc_app` то, что ей выдают `infrastructure/postgres/init.sql` и `migrate.ts`. Права на уровне базы копия `-Fc` не содержит; права на схемы и таблицы в копии есть, но выдаются повторно, чтобы не зависеть от этого:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc_restore -v ON_ERROR_STOP=1 \
     -c 'GRANT CONNECT, CREATE ON DATABASE imbc_restore TO imbc_app' \
     -c 'GRANT USAGE ON SCHEMA public TO imbc_app' \
     -c 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO imbc_app' \
     -c 'REVOKE UPDATE, DELETE, TRUNCATE ON audit_entries FROM imbc_app' </dev/null && echo grants-ok
   ```

   Права на базу переходят вместе с ней при переименовании.

4. Убедиться, что к `imbc` никто не подключён (ожидается `0`), и поменять базы местами. Переименование выполняется из служебной базы `postgres`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d postgres -At -v ON_ERROR_STOP=1 -c "
     select count(*) from pg_stat_activity where datname = 'imbc';" </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d postgres -v ON_ERROR_STOP=1 \
     -c 'ALTER DATABASE imbc RENAME TO imbc_after_0006' \
     -c 'ALTER DATABASE imbc_restore RENAME TO imbc' </dev/null && echo swap-ok
   ```

   Если подключения есть, посмотрите, чьи они (`select pid, usename, application_name, state from pg_stat_activity where datname = 'imbc'`), и остановите их источник. Если первое переименование прошло, а второе нет, `swap-ok` не печатается: верните базу командой `ALTER DATABASE imbc_after_0006 RENAME TO imbc` и разберитесь. После `swap-ok` новую версию не запускать: её `migrate` применил бы `0006` к восстановленной базе снова.

5. Сверить Keycloak с восстановленной базой. База Keycloak `keycloak` при восстановлении копии не откатывается: пользователи, созданные или изменённые после времени копии (регистрации, приглашения, смена почты-логина администратором), остаются в Keycloak без строк в базе платформы или с другим адресом. Повторная регистрация или приглашение с тем же адресом получат отказ «адрес занят», а почта-логин, сменённая после копии, не совпадёт со строкой `user_accounts`. Консоль `/kc/admin/` (IP из `ADMIN_ALLOWED_IPS`), realm `imbc`, Users: просмотрите пользователей, созданных или изменённых после времени копии (время файла — `ls -l --time-style=full-iso ${HOME}/backup-before-0006.dump`), и сравните с восстановленной базой:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
     -c 'select email, idp_subject from user_accounts order by email' </dev/null
   ```

   Пользователя без строки в базе удалите; у пользователя с другой почтой верните адрес из базы (email и username — `registrationEmailAsUsername`). На dev-стенде допустимо принять это расхождение без правки — тогда запишите в отчёт выката, какие адреса заняты только в Keycloak.

6. Дальше — шаги 2–6 подраздела ниже (шаг 1 уже выполнен): база в состоянии до `0006`, данные — v1.3, прежние значения снова есть в типах. Лишние файлы (шаг 5) считаются для `TARGET=d6ea422`.

7. Только после того, как прежняя версия выкачена и проверена (вход, данные), удалить базу после `0006`. До этого она — полная копия данных на момент отката, и обратный путь — остановить `api` и `worker` и переименовать базы обратно:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres dropdb -U imbc imbc_after_0006 </dev/null && echo dropdb-ok
   ```

#### Откат на версию до v1.3 — только до выката 0006

Откат на версию до v1.3 (последний такой коммит этой ветки — `d6ea422`; его код в `apps`, `packages`, `infrastructure` и `compose.yaml` совпадает с концом ветки `azure-dev-deployment`, `71a2df5`) делается только вручную: эти коммиты старше конвейера. Схема не откатывается: до `0006` прежние значения `spectator` и `inactive` остаются в типах, поэтому прежняя версия работает с этой базой, если вернуть ей данные и адрес демо-наблюдателя. Откат на стенде не выполнялся; порядок ниже выведен из кода.

Почему порядок именно такой:

- Прежняя версия сама ничего не возвращает. Её `migrate.js` не содержит переноса данных, а `sync-realm.py` пользователей не трогает: в версии `d6ea422` нет ни `LEGACY_DEMO_USERS`, ни переименования, скрипт обновляет только настройки realm и клиента.
- Прежний seed выполняется внутри самого выката: сервис `migrate` запускает `migrate.js && seed.js` (`compose.yaml`). Он вставляет `spectator@spectator.local` с `onConflictDoNothing`. Если к этому моменту адрес не возвращён, появляется второй аккаунт (`invited`, без `idp_subject`), и обратный `UPDATE` адреса упадёт на уникальном индексе `user_accounts_email_uq` (`lower(email)`).
- Вход сверяет адрес: прежняя версия находит аккаунт по `idp_subject` и пускает, только если его email совпадает с email в Keycloak (`findAccountForLogin`). Поэтому адрес меняется и в `user_accounts`, и в Keycloak.
- Значения перечислений лучше вернуть до выката, остановив `api` и `worker` новой версии. Новая версия не знает `spectator` и `inactive`, прежняя — `observer` и `unresponsive`: роль читается из `user_accounts` при каждом запросе, и для неизвестной роли запрос завершается ошибкой 500. С остановленными `api` и `worker` до конца выката API не отвечает вовсе, зато ни одна версия не видит чужих значений.
- Ручной выкат дополняет каталог приложения и файлов не удаляет (раздел «Обновление приложения»). Сборка `api` прежней версии (`tsc` по всему `src`) подхватила бы оставшиеся новые модули (`modules/reviews`, `modules/admin` и другие). Они импортируют из `@imbc/contracts` то, чего в прежней версии нет, и сборка остановится. Поэтому файлы, добавленные после целевого коммита, удаляются до выката.

Шаги:

1. Остановить новую версию: `sudo docker compose -f compose.yaml -f compose.azure.yaml stop api worker </dev/null` в `${HOME}/imbc-platform`.
2. Вернуть данные одной транзакцией. Значения и колонки — как в схеме `d6ea422` (`organizations.type`, `user_accounts.role`, `manufacturer_profiles.update_status`, `catalog_visible.update_status`); в типах базы есть и прежние, и новые значения:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 --single-transaction \
     -c "UPDATE user_accounts SET email = 'spectator@spectator.local'
           WHERE lower(email) = 'observer@observer.local'
             AND NOT EXISTS (SELECT 1 FROM user_accounts WHERE lower(email) = 'spectator@spectator.local')" \
     -c "UPDATE organizations SET type = 'spectator' WHERE type::text = 'observer'" \
     -c "UPDATE user_accounts SET role = 'spectator' WHERE role::text = 'observer'" \
     -c "UPDATE manufacturer_profiles SET update_status = 'inactive' WHERE update_status::text = 'unresponsive'" \
     -c "UPDATE catalog_visible SET update_status = 'inactive' WHERE update_status::text = 'unresponsive'" \
     </dev/null && echo revert-ok
   ```

   `--single-transaction` объединяет все `-c` в одну транзакцию; psql печатает число строк каждого `UPDATE`, `revert-ok` — только после фиксации. Первый `UPDATE` должен изменить одну строку; если он изменил 0 строк, а аккаунт `spectator@spectator.local` уже есть, см. «Если второй аккаунт всё же появился».
3. Переименовать пользователя Keycloak обратно: консоль `/kc/admin/` (IP из `ADMIN_ALLOWED_IPS`), realm `imbc`, Users, `observer@observer.local`. Email заменить на `spectator@spectator.local`. В realm включено `registrationEmailAsUsername`, поэтому username должен смениться вместе с email; после сохранения проверьте оба поля. Это обратный вызов к тому, что делал `sync-realm.py` версий v1.3 до contract: `kcadm.sh update users/<id> -s username=… -s email=…`. id и пароль пользователя не меняются.
4. Серверная `.env`: если пара демо-наблюдателя в `DEV_FIXED_OTP_ACCOUNTS` уже переписана на `"role":"observer"`, вернуть `"role":"spectator"`. Прежняя версия не знает роли `observer`, и `api` с такой `.env` не запустится. UUID в паре менять не нужно.
5. Удалить на VM файлы, добавленные после целевого коммита, — по всем коммитам, которые выкатывались на VM (на стенде — и `8c748ea` с прототипом, и откатываемая голова ветки стенда): «[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)» с `TARGET=d6ea422`. Развёрнутые коммиты берутся из маркеров и журналов на VM, а не из записанного в runbook SHA.

6. Выкатить прежнюю версию: `./infrastructure/azure/deploy.sh redeploy` из checkout `d6ea422`. Прежний seed найдёт `spectator@spectator.local` и второго аккаунта не создаст. Строки демо-компаний в `catalog_visible` он перезапишет со статусом `active`.

**Сеансы при откате не отзываются.** Обратный `UPDATE` не меняет `auth_version`, а роль читается из `user_accounts` на каждом запросе. Открытые сеансы и доверенные устройства наблюдателя остаются действительными и после выката прежней версии работают с ролью `spectator`. Закрыть их можно отдельно: `DELETE FROM sessions WHERE user_id = '<UUID аккаунта>'`.

**Если второй аккаунт всё же появился** (прежнюю версию выкатили до шага 2): у дубля адрес `spectator@spectator.local`, состояние `invited`, `idp_subject` и `last_sign_in_at` пусты, `created_at` — время выката. Исходный аккаунт по-прежнему `observer@observer.local`, и именно его UUID стоит в `DEV_FIXED_OTP_ACCOUNTS`. Проверить:

```sql
SELECT id, email, role, state, idp_subject, last_sign_in_at, created_at
FROM user_accounts WHERE lower(email) IN ('spectator@spectator.local', 'observer@observer.local');
```

Удалить только дубль. Условие ниже не даст удалить аккаунт, который уже входил. Сеансы, доверенные устройства, файлы и подписки выгрузок удалились бы каскадом, но у аккаунта, который ни разу не входил, их нет; остальные внешние ключи на `user_accounts` без каскада и остановят удаление, если на дубль что-то ссылается. Затем выполнить шаг 2 и шаг 3:

```sql
DELETE FROM user_accounts
WHERE lower(email) = 'spectator@spectator.local' AND state = 'invited'
  AND idp_subject IS NULL AND last_sign_in_at IS NULL;
```

После `0006` этот подраздел применяется только после восстановления копии (см. «После `0006` — на версию до v1.3» выше).

## Справочники, файлы и уведомления (этап 2)

Этап 2 — миграции `0009_stage2_foundation` и `0010_stage2_reference_data`, двенадцать справочников с загрузкой значений из файлов репозитория, файлы с проверкой ClamAV и образец оргструктуры, журнал писем `notification` с диспетчером `notify`, тема писем Keycloak `imbc` (план — `docs/superpowers/plans/2026-11-13-stage-2-dictionaries-files-notifications.md`). **Состояние на 14.11.2026: этап выкачен на стенд — `335ef02` ветки стенда `demo/prototype-cabinets` (слияние `feat/stage-2-foundation` `8ea71cb` и правка меню прототипа), `IMBC_DEPLOY_RESULT=ok`; запись — [verification-2026-11-14.md](verification-2026-11-14.md).** Раздел написан по коду и схеме ветки и сверен с кодом `c0e7e2e` и `8ea71cb`; на стенде 14.11.2026 выполнены шаги «До выката» (число миграций и очереди прежней версии, переопределения писем в Keycloak, резервная копия с пробным восстановлением, список лишних файлов) и все одиннадцать пунктов «Проверок после выката этапа 2» — в тексте они помечены «на стенде 14.11.2026»; значения не повторяются, они в записи проверки. Где в тексте сказано «на стенде не наблюдался», это по-прежнему так: ветки сбоев (`55P03`, «`clamav` не стал healthy»), откат, приёмка со входом и часть «Посмотреть при первом выкате». Что проверялось на живых системах локально и что нет — отмечено.

Миграции этапа только добавляют (`0009` — `CREATE TYPE`, `CREATE TABLE`, индексы и внешние ключи; `0010` — `INSERT … ON CONFLICT DO NOTHING`), поэтому код откатывается на этап 1 без восстановления базы (NFR-06); таблицы, которые читает или пишет прежняя версия, остаются до отдельного релиза contract («[Релиз contract этапа 2 (0011)](#релиз-contract-этапа-2-0011)» ниже).

### До выката этапа 2

Команды — в `${HOME}/imbc-platform` на VM (`./infrastructure/azure/deploy.sh ssh`); формат тот же, что в разделе «[Релиз contract (0006)](#релиз-contract-0006)»: блоки можно вставлять целиком, у каждой `docker compose exec -T` стоит `</dev/null`.

1. **Что выкатывается.** Выкат — из ветки стенда `demo/prototype-cabinets`, в которую влита ветка этапа (как при выкате этапа 1: прототип остаётся в дереве, ручной выкат файлов на VM не удаляет). При слиянии `feat/stage-2-foundation` в `demo/prototype-cabinets` конфликтуют два файла (проверено `git merge-tree` для `306b58e` и `c0e7e2e`; остальное сливается само):
   - `apps/api/src/database/migrate.ts` — порядок должен быть: миграции Drizzle (`applyMigrations` из `./migrator.js`, на одном соединении с `lock_timeout`) → при `PROTOTYPE_CABINETS=true` `createPrototypeTable(pool)` → `applyAppRoleGrants(pool, appRole)` → строка «Миграции применены» → `loadReferenceDirectory(…, 'release')` (таблица прототипа создаётся до выдачи прав, чтобы `GRANT` её захватил, а справочники грузятся после прав);
   - `apps/web/src/components/ui/tabs.tsx` — add/add: компонент добавлен в обеих ветках, берётся версия ветки этапа (выдача реестра `base-nova`, `pnpm dlx shadcn@4.23.0 add tabs` из `apps/web`), версия прототипа не остаётся.

   Дубль меню: в прототипе администратора есть свой пункт «Справочники» — в `apps/web/src/prototype/administrator/index.tsx` убирается `item("references", "menu.references", BookOpenIcon)` (и ставший ненужным импорт `BookOpenIcon`), как раньше пункт «Организации и аккаунты» в `306b58e`: настоящая страница — `/references`, маршрут и экран прототипа остаются по прямому адресу `/proto/administrator/references`; в тесте меню (`apps/web/test/prototype/administrator/access.test.tsx`) убирается «Reference lists» из списка пунктов и уменьшается число пунктов, ключ `menu.references` удаляется, если он больше нигде не используется (образец правки — `git show 306b58e`). Смысловой конфликт без текстового: тест `apps/web/test/ui-kit.test.tsx` требует, чтобы каждый `buttonVariants(` вне `components/ui` был обёрнут в `cn(` (иначе у ссылки-кнопки `outline` пропадает рамка), а прототип звал его без `cn(` в 11 файлах — `gate`, `administrator/organizations`, `director/dossier-page`, `expert/{dossier-page, manufacturer-requests-page, tab-operators}`, `manufacturer/section-page`, `operator/{company-card, export, manufacturers, parts}` под `apps/web/src/prototype`; вызовы обёртываются в `cn(` с импортом `cn`. На выкате 14.11.2026 так и сделано: слияние — `38b5e01`, правка меню — `335ef02`. До выката в чистом checkout слитой ветки проходят `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build` и `docker compose config -q` (с оверлеем Azure — `PUBLIC_HOST=<хост> docker compose -f compose.yaml -f compose.azure.yaml config -q`: без `PUBLIC_HOST` оверлей не собирается). Этап 2 не удаляет файлов ветки этапа 1 (`git diff --diff-filter=D --name-only f453d39..<коммит>` пуст), но список «[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)» всё равно проходят: он строится по маркерам на VM.

2. **На стенде этап 1 и девять миграций** (после выката их будет 11):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from drizzle.__drizzle_migrations;" </dev/null
   ```

   Ожидается `9`. Другое число — стенд не на этапе 1: выяснить, что выкачено (`.deployed-source-commit`, `.deployed-revision`), и не продолжать.

3. **Очереди прежней версии пусты.** Новый worker не обслуживает `scan-file` и `send-notification` (их маршруты удалены), задание, оставшееся в них, не будет выполнено. Прежний код ничего в них не ставил, поэтому строк быть не должно:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select name, state, count(*) from pgboss.job where name in ('scan-file', 'send-notification') group by name, state;" </dev/null
   ```

   Ожидается пустой вывод. Строки в состояниях `created`, `retry`, `active` — выкат отложить и разобрать, чьи это задания.

4. **Ящик IMBC задан.** Письма для IMBC (NOT-04 и далее, этапы 5–9) идут только на ящик, который администратор задал на `/admin/accounts`; не задан — письма нет, worker пишет предупреждение «ящик IMBC не задан» без адреса (раздел 8.2 спецификации, вопрос 52). Адрес не печатается:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select (notification_mailbox is not null and btrim(notification_mailbox) <> '') as mailbox_set from organizations where type = 'imbc';" </dev/null
   ```

   Ожидается `t`. `f` — задать ящик под администратором до приёмки (на выкат это не влияет; ящик на стенде не задан — [проверка выката этапа 1](verification-2026-11-13.md), на 14.11.2026 по-прежнему не задан — [запись проверки](verification-2026-11-14.md)).

5. **В Keycloak нет ручных «Realm overrides»** для писем: консоль `/kc/admin/` (IP из `ADMIN_ALLOWED_IPS`), realm `imbc`, Realm settings → Localization → Realm overrides; для языков kk, ru и en фильтр по `executeActions`, `passwordReset`, `emailVerification`, `requiredAction`, `linkExpirationFormatter` должен быть пуст: переопределения накладываются поверх темы писем `imbc` и вернули бы старые тексты. В репозитории таких переопределений нет; на стенде проверено 14.11.2026 (чтение через `kcadm` в контейнере Keycloak): для kk, ru и en переопределений нет, интернационализация включена ([запись проверки](verification-2026-11-14.md)).

6. **Резервная копия** — общий порядок, как перед `0006`; для отката этапа она не нужна (миграции только добавляют). Проверьте место на диске (`df -h /`: пересобираются образы, в том числе Keycloak с темой) и снимите копию:

   ```bash
   umask 077
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_dump -U imbc -d imbc -Fc </dev/null > ${HOME}/backup-before-0009.dump && echo dump-ok
   ls -lh ${HOME}/backup-before-0009.dump
   ```

   Без `dump-ok` дальше не идти. Пробное восстановление — шаг 6 релиза `0006` с именем файла `backup-before-0009.dump`. Удалить копию можно, когда она больше не нужна; копия перед релизом contract (`0011`) обязательна — после него возврата кодом нет.

7. **Образ ClamAV.** `clamav/clamav:1.4` не имеет сборки под arm64: на VM (`Standard_D4as_v5`, amd64) это не важно, а на Mac с Apple Silicon контейнер идёт только под эмуляцией (`platform: linux/amd64`, локальная настройка вне репозитория) — важно для локальной проверки.

### Что делает выкат этапа 2

Шаги одинаковы для `./infrastructure/azure/deploy.sh redeploy` и для [конвейера](#конвейер-развёртывания) (оба запускают `infrastructure/azure/vm-deploy.sh`).

1. **Compose** (`up -d --build --remove-orphans --wait --wait-timeout 600`):
   - одноразовый `migrate` применяет `0009` и `0010` (в `drizzle.__drizzle_migrations` — 11 строк) на соединении с `lock_timeout` 10 с (если прежние `api` и `worker` держат открытую транзакцию записи, выкат падает с `55P03` — ветка «Если `migrate` упал с `55P03`» ниже), выдаёт права роли приложения одной транзакцией (`notification` — только добавление; `notification_rule` и `dictionary` — только чтение; сбой посередине ничего не меняет) и загружает `apps/api/reference-data/release`: в журнале по строке «Справочники: <код> +N (+M переводов), пропущено удалённых: K» — при первой загрузке `legal_form +3 (+9 переводов), пропущено удалённых: 0`, `commodity_group +5 (+15 переводов)`, `contact_role +3 (+9 переводов)`, `certificate_type +10 (+30 переводов)`, `document_type +4 (+12 переводов)` (у каждой — `, пропущено удалённых: 0`); `K` — число значений файла, которые не загружены, потому что администратор их удалил (счётчик печатается всегда; на первом выкате этапа 2 удалённых нет);
   - затем при `SEED_DEMO=true` (на стенде так) `seed` грузит временные значения `provisional`, строки «Справочники (временные): <код> +N (+M переводов), пропущено удалённых: K»: `region +9`, `oked +4`, `tn_ved +4`, `kpved +2`, `commodity_type +5`, `process +3`, `equipment_type +2` (у каждого переводов столько же, сколько значений: в файлах одно название). Без `SEED_DEMO` эти семь списков остаются пустыми — как в продакшене. Повторный выкат везде показывает `+0 (+0 переводов)`;
   - новые `api` и `worker` стартуют только после успешного `migrate`; `worker` создаёт очереди `file-scan` (политика `exclusive`), `file-scan-sweep`, `notify` и расписание `file-scan-sweep` (`*/15 * * * *`, Asia/Almaty); очереди `scan-file` и `send-notification` остаются в `pgboss.queue` без обработчиков;
   - **`clamav` пересоздаётся**: в его конфигурации появился том с `infrastructure/clamav/clamd.conf` (файл монтируется только для чтения и заменяет файл образа целиком: `AlertExceedsMax yes`, `MaxScanSize 1024M`, `MaxFileSize 512M`, `MaxScanTime 120000`, `StreamMaxLength 100M`). После старта контейнер заново поднимает clamd на сигнатурах из тома `clamav-db`; пока он не здоров (проверка здоровья даёт `start_period` 300 секунд), проверка файлов недоступна, задания `file-scan` повторяются (до 5 раз с нарастающей паузой), остальное подберёт зачистка `file-scan-sweep`. `--wait` ждёт, пока `clamav` станет `healthy`, — если не станет за 600 секунд, выкат объявлен неудачным (ветка «Если `clamav` не стал healthy» ниже). До выката на стенде работали настройки образа (проверка 13.11.2026 командой `clamconf`, только чтение: `StreamMaxLength` 104857600, `MaxFileSize` 104857600, `MaxScanSize` 419430400, `AlertExceedsMax` выключен);
   - `keycloak` пересобирается (в образ входит JAR темы с новой темой писем `imbc`) и пересоздаётся, `api` и `worker` — тоже: вход и письма пароля недоступны на время старта Keycloak.
2. **`realm-sync`**: `sync-realm.py --theme imbc` ставит realm-настройку `emailTheme` = `imbc` (аргумент `--email-theme` по умолчанию `imbc`; значение из серверной `.env` не читается); в журнале выката строка `Updated realm settings: …` с `emailTheme` в списке.
3. Готовность HTTPS/API и отказ закрытых маршрутов — как при любом выкате.

**Окно выката.** Пока прежний `worker` не остановлен, блокировка входа, обработанная им, пишется в `notifications_sent`: новый код сверяет NOT-03 и с этой таблицей, но прежний код журнала `notification` не знает, поэтому при гонке в окне в минуты NOT-03 может уйти дважды. Письма, записанные прежней версией до `0010`, перенесены в `notification` и дубля не дают.

**Если `migrate` упал с `55P03`.** Мигратор ждёт блокировку не дольше 10 с (`MIGRATION_LOCK_TIMEOUT`, `lock_timeout` его соединения): внешние ключи `0009` берут на `user_accounts` и `organizations` блокировку, несовместимую с записью, и открытая транзакция записи прежних `api` и `worker` дольше 10 с делает ожидание невозможным. Это безопасный отказ выката, а не зависание: пачка миграций откатилась целиком (в `drizzle.__drizzle_migrations` по-прежнему 9 строк), новые `api` и `worker` не стартуют (`service_completed_successfully`), прежние работают на прежней схеме. Выглядит так: последняя строка выката `IMBC_DEPLOY_RESULT=failed step=compose-up`, контейнер `migrate` завершился с кодом 1, в его журнале ошибка `canceling statement due to lock timeout` с `code: '55P03'` (Drizzle печатает её как `cause` строки `Failed query: …`). Что делать: найти долгую транзакцию и повторить выкат.

```bash
cd ${HOME}/imbc-platform
sudo docker compose -f compose.yaml -f compose.azure.yaml logs --tail 40 migrate </dev/null
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
  select pid, usename, application_name, state, now() - xact_start as xact_age
  from pg_stat_activity
  where datname = 'imbc' and xact_start is not null and pid <> pg_backend_pid()
  order by xact_start;" </dev/null
```

Вторая команда печатает открытые транзакции базы `imbc` по возрасту: источник — строка со `state` `idle in transaction` или долгий запрос записи в `user_accounts` и `organizations`. Дождаться, пока она завершится (или выяснить, чья она), и повторить `./infrastructure/azure/deploy.sh redeploy`: миграции применяются заново с начала, повтор безопасен. Вывод этой ветки на стенде не наблюдался: она описана по коду и по тесту `apps/api/test/migrate.integration.test.ts`.

**Если `clamav` не стал healthy.** Выкат идёт с `up -d --build --remove-orphans --wait --wait-timeout 600`, а `clamav` пересоздаётся с новым `clamd.conf` и заново загружает сигнатуры. Если за 600 секунд он не стал `healthy` (ошибка разбора `clamd.conf`, нехватка памяти, долгая загрузка сигнатур), `--wait` вернёт ошибку и выкат будет объявлен неудачным — `IMBC_DEPLOY_RESULT=failed step=compose-up`, — хотя `migrate` прошёл и остальные сервисы подняты (`api` и `worker` от `clamav` не зависят). Шаги после `compose-up` — `caddy-reload`, `realm-sync` (`emailTheme` realm), `readiness`, `route-check` и маркер выката — в этом случае не выполнены. Посмотреть, что с контейнером:

```bash
cd ${HOME}/imbc-platform
sudo docker compose -f compose.yaml -f compose.azure.yaml ps -a clamav </dev/null
sudo docker compose -f compose.yaml -f compose.azure.yaml logs --tail 50 clamav </dev/null
free -h
```

- `Up … (health: starting)` или `(unhealthy)` и в журнале загрузка сигнатур — подождать и повторять `ps clamav` (проверка здоровья продолжается и после `unhealthy`: при первом успешном ответе clamd статус станет `healthy`). Сигнатуры лежат в томе `clamav-db` и между выкатами сохраняются, поэтому загрузка обычно короткая; на пустом томе — минуты.
- `Restarting` и в журнале сообщение clamd о разборе `/etc/clamav/clamd.conf` с номером строки — ошибка конфигурации: поправить `infrastructure/clamav/clamd.conf` (правка на VM временная — настоящую внести в репозиторий и выкатить, иначе следующая синхронизация вернёт файл репозитория) и пересоздать контейнер, потому что файл смонтирован как файл:

  ```bash
  sudo docker compose -f compose.yaml -f compose.azure.yaml up -d --force-recreate --no-deps clamav
  ```

- Контейнер перезапускается без сообщений об ошибке или в `ps -a` код выхода 137 — вероятна нехватка памяти: `free -h` и `sudo docker stats --no-stream` покажут, кто её держит.

Когда `ps clamav` показывает `healthy`, а последняя строка выката была `failed step=compose-up`, повторить `./infrastructure/azure/deploy.sh redeploy` из того же чистого checkout: он идемпотентен (повторный `migrate` и загрузка справочников ничего не меняют — `+0 (+0 переводов), пропущено удалённых: 0`, неизменившиеся контейнеры не пересоздаются), выполнит оставшиеся шаги и запишет маркер. **Файлы за это время не теряются**: загруженная версия остаётся `pending`, задания `file-scan` повторяются (до 5 раз с нарастающей паузой), затем версию снова ставит в очередь зачистка `file-scan-sweep` раз в 15 минут; недоступность clamd (отказ соединения, ответ не OK и не FOUND) — ошибка задания, а не «чистый» и не `rejected`. В это время страница `/references` показывает у нового образца «Проверяется антивирусом».

**Файлы, смонтированные как файл** (`nginx.conf`, `clamd.conf`): выкат пересоздаёт контейнер, только если изменилась его конфигурация в Compose; правка одного файла контейнер не пересоздаёт (на выкате этапа 1 `nginx` до ручного пересоздания работал на прежнем `nginx.conf` — [проверка выката](verification-2026-11-13.md)). После правки любого из них: `sudo docker compose -f compose.yaml -f compose.azure.yaml up -d --force-recreate --no-deps <сервис>`. На этом выкате:

- `clamd.conf` — новая строка тома у `clamav`, поэтому `clamav` пересоздаётся самим выкатом;
- **`nginx.conf` изменён** (одна строка: `X-Content-Type-Options` добавляется, только если upstream его не прислал), а конфигурация `nginx` в Compose нет — контейнер сам не пересоздаётся и до ручного пересоздания работает на прежнем файле. На Azure он стоит вне пути запросов (Caddy проксирует сервисы напрямую), поэтому снаружи расхождение не видно, только на `127.0.0.1:8080`. После выката пересоздать его: `sudo docker compose -f compose.yaml -f compose.azure.yaml up -d --force-recreate --no-deps nginx`, затем `ps nginx` — `Up` (шаг 11 «Проверок после выката этапа 2»; на выкате 14.11.2026 пересоздан вручную);
- `Caddyfile` лежит в каталоге, смонтированном целиком (`./infrastructure/azure:/etc/caddy`), и перечитывается шагом выката `caddy-reload` (`caddy reload`); контейнер не пересоздаётся. В нём изменена одна строка — `?X-Content-Type-Options "nosniff"` (значение по умолчанию: пишется, только если ответ приложения его не принёс). Файл проверен `caddy validate` в образе `caddy:2.10.2-alpine` (тот же, что на стенде) на коммитах `c0e7e2e` и `335ef02`, а на стенде 14.11.2026 `caddy reload` прошёл. Если Caddy отклонит файл (например, при будущей правке), `caddy reload` вернёт ошибку, выкат остановится на шаге `caddy-reload`, а Caddy продолжит работать на прежней конфигурации.

### Проверки после выката этапа 2

Команды — на VM в `${HOME}/imbc-platform` (`curl` для порта 9000 — на VM). Расхождение с ожидаемым выводом — выкат не принят: разобраться до приёмки. Все одиннадцать пунктов выполнены на стенде 14.11.2026 и совпали с ожидаемым — значения в [записи проверки](verification-2026-11-14.md), здесь не повторяются.

1. Миграции и загрузка справочников. «Миграции применены» и строки «Справочники: …» — в журнале одноразового `migrate`; в базе 11 миграций:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs migrate </dev/null | grep -E 'Миграции применены|Справочники'
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from drizzle.__drizzle_migrations;" </dev/null
   ```

   Ожидается: на стенде с прототипом кабинетов (`PROTOTYPE_CABINETS=true`) перед этим — строка «Таблица prototype_state готова» (её печатает код ветки стенда), затем «Миграции применены», пять строк «Справочники: …, пропущено удалённых: 0» (значения — в разделе «Что делает выкат этапа 2») и семь «Справочники (временные): …, пропущено удалённых: 0»; число `11`. На повторном выкате `K` в «пропущено удалённых» — число значений, которые администратор удалил на `/references`; ненулевое число там не ошибка.

2. Двенадцать справочников и число действующих значений в каждом:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select d.code, count(e.id) filter (where e.retired_at is null) as active
     from dictionary d left join dictionary_entry e on e.dictionary_id = d.id
     group by d.code order by d.code;" </dev/null
   ```

   Ожидается 12 строк `код|число`:

   ```text
   certificate_type|10
   commodity_group|5
   commodity_type|5
   contact_role|3
   document_type|4
   equipment_type|2
   kpved|2
   legal_form|3
   oked|4
   process|3
   region|9
   tn_ved|4
   ```

   Списки спецификации — `legal_form` 3, `commodity_group` 5, `contact_role` 3, `certificate_type` 10, `document_type` 4 — есть всегда; `region` 9, `oked` 4, `tn_ved` 4, `kpved` 2, `commodity_type` 5, `process` 3, `equipment_type` 2 — только на стенде с `seed` (без него в этих семи строках `0`).

3. Семнадцать правил писем:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from notification_rule;" </dev/null
   ```

   Ожидается `17`.

4. Перенос прежнего журнала: в `notification` есть каждое письмо, которое записала прежняя версия. Третье число — строки `notifications_sent` с кодом правила, которых нет в `notification` по `dedup_key`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select (select count(*) from notifications_sent) as legacy,
            (select count(*) from notification where rule_code = 'NOT-03') as journal_not03,
            (select count(*) from notifications_sent s
              where s.code in (select code from notification_rule)
                and not exists (select 1 from notification n
                  where n.dedup_key = s.code || E'\n' || s.dedupe_key || E'\n' || lower(s.recipient))) as not_moved;" </dev/null
   ```

   Ожидается `not_moved` = `0`: это опорное условие, оно верно всегда. Равенство `legacy` = `journal_not03` верно только в момент выката — прежняя версия писала в журнал только NOT-03, и перенос идёт строка в строку; после первого же письма NOT-03 новой версии `journal_not03` станет больше (новые письма пишутся только в `notification`), и расхождение при этом не ошибка.

5. Права роли приложения на новые таблицы:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 \
     -c '\dp notification' -c '\dp notification_rule' -c '\dp dictionary' -c '\dp dictionary_entry' </dev/null
   ```

   В столбце прав у `imbc_app`: `notification` — `imbc_app=ar/imbc` (только `a` — INSERT и `r` — SELECT; букв `w` и `d` нет); `notification_rule` и `dictionary` — `imbc_app=r/imbc` (только чтение); `dictionary_entry` — `imbc_app=arwd/imbc` (значения ведёт администратор через API). На стенде 14.11.2026 права проверены не через `\dp`, а запросом к `information_schema.role_table_grants` (`grantee = 'imbc_app'`): `notification`, `audit_entries`, `nda_acceptance` — INSERT и SELECT; `notification_rule`, `dictionary` — SELECT; `dictionary_entry`, `prototype_state` — полные права; результат тот же.

6. Очереди и расписание:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
     -c "select name, policy, retry_limit from pgboss.queue where name in ('file-scan', 'file-scan-sweep', 'notify') order by name" \
     -c "select name, cron, timezone from pgboss.schedule where name = 'file-scan-sweep'" </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs worker </dev/null | grep 'очередей'
   ```

   Ожидается `file-scan|exclusive|5`, `file-scan-sweep|standard|5`, `notify|standard|10`, затем `file-scan-sweep|*/15 * * * *|Asia/Almaty` и строка журнала worker `очередей: 19, расписаний: 10 (Asia/Almaty)` (на одну очередь больше, чем у этапа 1: `file-scan`, `file-scan-sweep`, `notify` вместо `scan-file` и `send-notification`).

7. ClamAV здоров и работает с настройками платформы:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml ps clamav </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T clamav clamconf </dev/null | grep -E 'AlertExceedsMax|MaxScanSize|MaxFileSize|StreamMaxLength|MaxScanTime'
   ```

   В `STATUS` — `healthy` (после пересоздания — через несколько минут). В выводе `clamconf`: `AlertExceedsMax` — `yes`, `MaxScanSize` — `1073741824`, `MaxFileSize` — `536870912`, `StreamMaxLength` — `104857600`, `MaxScanTime` — `120000` (оформление строк зависит от `clamconf`, сверяются значения; на живом clamd с этим файлом значения подтверждены 13.11.2026 локально и 14.11.2026 на стенде, где `clamav` стал `healthy` примерно через минуту после пересоздания). `StreamMaxLength` не меньше 26 214 400 байт (25 МБ): меньше — проверка файла ответит «INSTREAM size limit exceeded» и версия не пройдёт скан.

8. Realm и тема писем:

   ```bash
   sudo sh -c 'grep -h "Updated realm settings" "$(ls -t /var/log/imbc-deploy/deploy-*.log | head -1)"'
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs keycloak </dev/null | grep -c 'Failed to find EMAIL theme'
   ```

   Первая команда печатает строку со списком настроек, в нём есть `emailTheme`; вторая — `0` (нет строк «Failed to find EMAIL theme imbc»). Значение проверяется в консоли `/kc/admin/` (IP из `ADMIN_ALLOWED_IPS`): realm `imbc` → Realm settings → Themes → Email theme = `imbc`.

9. Хранилище файлов закрыто (NFR-09): порт S3 не опубликован, анонимный запрос бакета не проходит:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://127.0.0.1:9000/
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T api node -e "fetch('http://rustfs:9000/imbc-files/').then((r) => console.log(r.status))" </dev/null
   ```

   Первая команда — `000` (нет соединения: порт 9000 не опубликован, в `compose.azure.yaml` у `rustfs` только `127.0.0.1:9001`); вторая — `403` (анонимный запрос к закрытому бакету; на стенде 14.11.2026 наблюдались именно `000` и `403` — любой ответ, кроме `200`, означает, что бакет не открыт анонимно, а `200` — остановка выката).

10. Сервисы `api`, `worker`, `keycloak`, `postgres`, `valkey`, `clamav`, `mailpit` — `healthy`, в журналах `api` и `worker` нет ошибок и нет адресов Adata; `nginx` — `Up` (раздел «Проверка после выката», «Проверки этапа 1», шаг 5):

    ```bash
    sudo docker compose -f compose.yaml -f compose.azure.yaml ps </dev/null
    ```

11. Заголовок `X-Content-Type-Options` приходит одной строкой (у ответов API его ставит приложение, edge добавляет только ответу без него). Сначала на VM пересоздать `nginx` (выкат его не пересоздаёт, раздел «Что делает выкат этапа 2», «Файлы, смонтированные как файл») и проверить его:

    ```bash
    sudo docker compose -f compose.yaml -f compose.azure.yaml up -d --force-recreate --no-deps nginx && echo nginx-ok
    curl -sI http://127.0.0.1:8080/api/health/ready | grep -ci '^x-content-type-options'
    ```

    Затем с локальной машины — три адреса через Caddy (API, web, Keycloak):

    ```bash
    for path in api/health/ready '' kc/realms/imbc/.well-known/openid-configuration; do
      printf '/%s: ' "$path"
      curl -sI "https://${DEV_HOST}/$path" | grep -ci '^x-content-type-options'
    done
    ```

    Ожидается `nginx-ok` и `1` в каждой из четырёх строк. `2` — второй источник не убран (`nginx` не пересоздан или Caddy не перечитал `Caddyfile`), `0` — заголовка нет вовсе (ответ без заголовка и `?X-Content-Type-Options` в Caddy не сработал). Если `HEAD` отвечает `405`, взять `curl -s -o /dev/null -D - <адрес>`. На стенде 14.11.2026 заголовок приходил одной строкой и через nginx, и через Caddy на всех проверенных адресах.

### Посмотреть при первом выкате этапа 2

Это не критерии приёмки, а наблюдения, которые по коду не предсказать: значения записать в проверку выката (`verification-<дата>.md`). На выкате 14.11.2026 ([запись](verification-2026-11-14.md)) наблюдалось только то, что видно без входа, — отмечено у пунктов; шаги 2, 3 и 6 требуют входа и на стенде не наблюдались.

1. **Длительность `migrate`.** Миграции, загрузка `release` и `seed` идут в одном контейнере; время старта и конца:

   ```bash
   sudo docker inspect --format '{{.State.StartedAt}} -> {{.State.FinishedAt}}' "$(sudo docker compose -f compose.yaml -f compose.azure.yaml ps -a -q migrate </dev/null)"
   ```

   Ожидаются секунды: миграции только добавляют таблицы и вставляют строки; предел ожидания блокировки — 10 с (ветка `55P03` выше). В записи проверки 14.11.2026 длительность не названа — значение остаётся записать.

2. **Настоящий файл 20–25 МБ через Caddy** — по одному PDF и XLSX. Под `admin@imbc.local` загрузить образец на `/references` (Caddy принимает тело до 30 МБ и ждёт ответ API до 120 с); файл — настоящий документ, сохранённый Word, Excel или сканером, а не набор нулей (такой архив ведёт себя в clamd иначе). Время до `passed` — по строкам версий:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
     select byte_size, detected_media_type, scan_state, scanned_at - uploaded_at as scan_time
     from file_version order by uploaded_at desc limit 5;" </dev/null
   ```

   Ожидается `passed`, `scan_time` — до минуты (так сказано и на экране). Загрузка не прошла (`413`, `502`, `504`) — записать код и размер. `rejected` с сигнатурой `Heuristics.Limits.Exceeded.MaxScanTime` — проверка не уложилась в 120 с (сигнатура — запрос «Файлы» в разделе «Обслуживание после этапа 2»): записать размер и время, настройки без решения владельца не менять. `415 file_structure_unsupported` у XLSX из выгрузки Apache POI или 1С — ожидаемый отказ для ZIP64, причина — в журнале `api` (`File upload: ZIP structure not accepted`). Загруженный образец становится текущим для производителя и директора: записать, какой файл остался текущим.

3. **Копирование карантин → рабочий бакет на RustFS стенда.** На локальном RustFS оно работает (образец дошёл до «Текущий образец»); на стенде это то же `passed` файла из шага 2: версия, у которой копирование не прошло, остаётся `pending`, задание `file-scan` повторяется, а в `output` задания — `object storage copy failed: <класс ошибки>`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
     select state, count(*), max(output->>'message') from pgboss.job where name = 'file-scan' group by state;" </dev/null
   ```

   Ожидается только `completed`.

4. **Время до `healthy` у `clamav`.** Во время выката во втором сеансе SSH: `watch -n 15 "sudo docker compose -f compose.yaml -f compose.azure.yaml ps clamav"`; в момент появления `(healthy)` в `STATUS` видно `Up <время>` — это и есть время до `healthy`; потолок — `--wait-timeout 600`, а `start_period` проверки здоровья — 300 с. На стенде 14.11.2026 `clamav` стал `healthy` примерно через минуту после пересоздания.

5. **Localization realm.** Консоль `/kc/admin/` (IP из `ADMIN_ALLOWED_IPS`), realm `imbc`, Realm settings → Localization: интернационализация включена, поддерживаются `kk`, `ru`, `en`, язык по умолчанию — `kk` (так задано в `imbc-realm.json`; realm импортирован один раз, `sync-realm.py` эти поля не синхронизирует). У пользователей, которым Keycloak шлёт письма, должен быть атрибут `locale` (в карточке пользователя — язык): регистрация и приглашение создают пользователя с ним; у созданного иначе (например, вручную в консоли) он может быть пуст, и письму достанется язык по умолчанию. Проще всего проверить письмом: регистрация на адрес `*.local` с языком `en` — тема и текст NOT-01 в Mailpit (`/dev-mail/`) на английском. На стенде 14.11.2026 до выката проверено, что интернационализация включена и ручных переопределений писем нет; поддерживаемые языки, атрибут `locale` и письмо на стенде не наблюдались (письмо требует регистрации).

6. **Через час после выката — нет заданий `failed`** в `file-scan`, `notify` и `file-scan-sweep`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
     select name, state, count(*) from pgboss.job
     where name in ('file-scan', 'file-scan-sweep', 'notify') group by name, state order by name, state;" </dev/null
   ```

   Ожидается: нет строк `failed`; `file-scan-sweep` — `completed` (раз в 15 минут), `retry` не залипает.

### Приёмка этапа 2 на стенде

Выкат сделан 14.11.2026 (разрешён владельцем 13.11.2026; выкладки следующих этапов — снова по его слову), проверки выше выполнены; приёмка под ролями на самом стенде не проводилась — на Azure никто не входил. Сценарий — план этапа 2, раздел «Приёмка», шаги 2–7: справочники (`admin@imbc.local`, `/references`), директор (`director@imbc.local`), образец оргструктуры (PDF, файл с тестовой строкой EICAR, 409 для файла на проверке), права на файл (оператор — 403 и запись `file.read` `denied` с маршрутом, производитель — текущий образец), уведомления (NOT-03 и NOT-02 в журнале, язык письма), NOT-01 на казахском и английском. Входы демо-ролей — код `000000`; новые адреса — `*.local`, письма — в Mailpit (`/dev-mail/`); реальные адреса не используются (квота отправителя Azure мала). Регистрации приёмки, дошедшие до установки пароля, запускают платное чтение Adata (предел на стенде — 25, шаг 7 раздела «Релиз contract (0006)»): решить, временно ли ставить `ADATA_MONTHLY_LIMIT=0`, до начала. Результат — `docs/deployment/verification-<дата>.md`.

Записи аудита образца после сценария (маршрут отказа — в `object_id`, смена текущего — `diff` с идентификаторами файловых объектов, без имени файла):

```bash
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
  select action, outcome, object_type, object_id, diff from audit_entries
  where action in ('org_chart_sample.uploaded', 'org_chart_sample.current_changed', 'file.scan_rejected', 'file.read')
  order by at desc limit 12;" </dev/null
```

Ожидается: `org_chart_sample.current_changed` с `{from, to}` после каждого образца, прошедшего проверку (у первого `from` — `null`), `file.read` `denied` у оператора с `object_type = route` и `object_id = /api/v1/org-chart-sample/current` или `/api/v1/org-chart-sample/current/content`, `file.scan_rejected` у файла с тестовой строкой EICAR.

Правки итогового ревью веб-части (`f7c7e36`, `0677fd8`) закрыты тестами и проверены в браузере на локальном стенде из `335ef02` (1280 и 390 px, [запись проверки](verification-2026-11-14.md)); на самом стенде их стоит увидеть глазами при приёмке (kk, ru, en): диалог «Добавить значение» у типов сертификатов и документов — флажок «Обязательный тип» слева у подписи, пояснение под ней; диалог типа товара — первый пункт выбора «Без группы», он выбран по умолчанию, можно сохранить тип без группы; ссылки-кнопки с рамкой — «Сбросить пароль» на `/account`, «Мой аккаунт» на `/profile`; строка итога наверху `/references` после загрузки образца сама меняется с «загружен и проверяется» на «стал текущим» или «не прошёл проверку»; под отметкой «Проверяется антивирусом» — строка про минуту; на последней странице списка «Далее» бледная, но получает кольцо фокуса по Tab.

### Откат этапа 2

Откатывается код, схема не откатывается и не нужна: прежняя версия не читает новые таблицы, а читаемые ею скелетные таблицы остаются. Порядок — как в разделе «Откат» после «Релиз contract (0006)» (ручной откат на версию v1.3 до contract): чистый checkout целевого коммита (этап 1 — `306b58e`, ветка стенда), `git status --short` пуст → удаление лишних файлов на VM («[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)», `TARGET=306b58e`: сборка этапа 1 подхватила бы оставшиеся модули этапа 2 и остановилась) → `./infrastructure/azure/deploy.sh redeploy` → `IMBC_DEPLOY_RESULT=ok`. Что остаётся после отката:

- **Данные этапа 2** (справочники, значения, 17 правил, `notification`, `file_object`, `file_version`, `org_chart_sample`, байты в бакетах) лежат нетронутыми; при повторном выкате этапа 2 они используются как есть (загрузка `release` и `seed` идемпотентны).
- **Очереди.** Прежний worker снова обслуживает `scan-file` и `send-notification`; очереди `file-scan`, `file-scan-sweep` и `notify` остаются без обработчика, задания в них не выполняются. Перед откатом посмотреть, что в них ждёт:

  ```bash
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
    select name, state, count(*) from pgboss.job where name in ('file-scan', 'notify') group by name, state;" </dev/null
  ```

  Задание `notify` в `created`, `retry` или `active` — письмо не уйдёт; версия файла в `pending` останется непроверенной до повторного выката этапа 2.
- **Расписание `file-scan-sweep` остаётся.** Worker этапа 2 записал в `pgboss.schedule` строку `file-scan-sweep` (`*/15 * * * *`, Asia/Almaty; расписания создаёт `boss.schedule` при старте worker, `worker.module.ts`). После отката она не исчезает: планировщик pg-boss каждого worker читает все строки `pgboss.schedule`, а не только созданные им, поэтому worker этапа 1 каждые 15 минут ставит задание в очередь `file-scan-sweep`, которая осталась в `pgboss.queue` (у расписания на неё внешний ключ), а обработчика у него нет. Задания копятся в состоянии `created` и вреда не делают: их удаляет обслуживание pg-boss по сроку хранения очереди (14 суток по умолчанию), а при повторном выкате этапа 2 новый worker разберёт их зачисткой, которая идемпотентна. Снять расписание сразу, когда worker этапа 1 уже работает (иначе worker этапа 2 при старте создаёт его снова), и посчитать накопленное:

  ```bash
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1 -c "
    delete from pgboss.schedule where name = 'file-scan-sweep' and coalesce(key, '') = '' returning name, cron;" </dev/null
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
    select state, count(*) from pgboss.job where name = 'file-scan-sweep' group by state;" </dev/null
  ```

  Первая команда печатает удалённую строку (`file-scan-sweep`, `*/15 * * * *`) и `DELETE 1`; это тот же запрос, что выполняет `boss.unschedule('file-scan-sweep')` в установленном pg-boss 12.38 (`DELETE FROM <схема>.schedule WHERE name = $1 AND COALESCE(key, '') = $2`); схема очереди — `PGBOSS_SCHEMA`, по умолчанию `pgboss`. Повторный выкат этапа 2 создаёт расписание заново. На стенде это не выполнялось.
- **Права роли приложения.** `migrate` прежней версии снова выдаёт роли приложения UPDATE и DELETE на `notification`, `notification_rule` и `dictionary` (список прав этапа 1 не знает об их отзыве — по образцу оговорки для `nda_acceptance` при откате на версию до этапа 1, раздел «Откат» после «Релиз contract (0006)»): пока работает прежняя версия, она этих таблиц не читает и не пишет. Следующий выкат этапа 2 снимает права снова (шаг 5 «Проверок после выката этапа 2» показывает результат).
- **Письма.** Письма, отправленные новой версией, прежняя не знает (журнал `notification`, она читает и пишет `notifications_sent`): при откате возможен повтор NOT-03 по событиям последних минут (прежний worker читает события Keycloak окном пять минут).
- **Keycloak.** Realm-настройка `emailTheme` = `imbc` остаётся; если образ Keycloak откатывается на прежний (без темы `imbc` в JAR), по исходникам Keycloak 26.4 он пишет «Failed to find … theme … using built-in themes» и берёт тему по умолчанию: письма идут, но с исходными текстами Keycloak (казахские — с буквальными `\n\n`). `sync-realm.py` прежней версии `emailTheme` не меняет; на стенде этот путь не проверялся.
- **ClamAV.** Прежняя конфигурация Compose не монтирует `clamd.conf`: контейнер пересоздаётся с настройками образа.
- После релиза contract (`0011`) возврат кодом невозможен — только восстановление копии («[Релиз contract этапа 2 (0011)](#релиз-contract-этапа-2-0011)», «Откат после `0011`»).

### Обслуживание после этапа 2

- **Письма.** Задание `notify` в состоянии `failed` — письмо не ушло после 10 повторов (около 8,5 часа): письмо этого события не досылается. Постоянный отказ (нет правила, шаблона или подстановки, неверное задание, неготовая часть получателей) завершает задание сразу, без повторов: в журнале worker строка `error` «письмо не будет отправлено, без повторов» или «задание отклонено без повторов», а в `pgboss.job` задание `completed`, и причина лежит в его `output` — `{ rule, refused, reason }` (`refused` — `invalid_job` или `permanent_failure`; код правила и причина, без адресов и параметров). Итог обычной отправки там же — `{ sent, duplicates, skippedObservers, invalid, skipped }`. Состояние очереди, журнал и отказы за последние сутки:

  ```bash
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
    select state, count(*) from pgboss.job where name = 'notify' group by state;" </dev/null
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
    select id, completed_on, output from pgboss.job
    where name = 'notify' and state = 'completed' and output ? 'refused'
    order by completed_on desc;" </dev/null
  sudo docker compose -f compose.yaml -f compose.azure.yaml logs --since 24h worker </dev/null | grep -E 'notification NOT-[0-9]+:'
  ```

  Вторая команда в норме не печатает строк; схема очереди — `PGBOSS_SCHEMA` (по умолчанию `pgboss`). Предупреждение «ящик IMBC не задан» — шаг 4 «До выката этапа 2». Журнал писем `notification` только пополняется (у роли приложения нет UPDATE и DELETE), срок хранения не задан и ничто его не чистит — вопрос 56; адреса получателей в нём остаются.
- **Файлы.** Версии в `pending` дольше 15 минут — ClamAV недоступен или `worker` не работает (зачистка `file-scan-sweep` ставит их снова раз в 15 минут); отклонённые с сигнатурами `object_missing` и `checksum_mismatch` — признак проблемы хранилища, а не вируса (объекта нет в карантине или сумма не совпала спустя 15 минут повторов):

  ```bash
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
    -c "select count(*) from file_version where scan_state = 'pending' and uploaded_at < now() - interval '15 minutes'" \
    -c "select at, diff->>'signature' from audit_entries where action = 'file.scan_rejected' order by at desc limit 20" </dev/null
  ```

  Первое число должно быть `0`. Сигнатура `Heuristics.Limits.Exceeded…` — файл превысил предел проверки `clamd.conf` (отклонён намеренно); имя файла и ключ объекта в журналах и аудите не пишутся. Отказы загрузки DOCX и XLSX (`415 file_structure_unsupported`) видны в журнале `api` строкой `File upload: ZIP structure not accepted` с причиной `reason` и без имени файла: причин 22, три из них добавлены итоговой правкой — `directory_empty` (в каталоге архива нет записей), `content_types_missing` (нет `[Content_Types].xml` в корне) и `stored_sizes_mismatch` (у записи без сжатия размеры в каталоге различаются); клиент во всех случаях видит один код.
- **Бакет карантина.** Правило жизненного цикла для `imbc-quarantine` (удалять объекты без строк в `file_version`) не настроено: объект остаётся, если процесс упал между записью в хранилище и фиксацией транзакции. Если правило вводить, срок должен быть заметно больше возможного простоя ClamAV, иначе будет удалён объект версии, которая ещё ждёт скана. Консоль S3 — через туннель (раздел «Доступ и секреты»).
- **Справочники.** Временные значения `provisional` на стенде остаются после появления перечней IMBC: загрузка ничего не удаляет, администратор выводит их из оборота или удаляет на `/references`. Обратное правило: **значение, удалённое администратором, не вернёт ни один будущий файл `release`** — даже официальный перечень IMBC, в котором оно снова есть. Загрузка по аудиту (`dictionary.entry_deleted` этого справочника с этим кодом, без учёта регистра) пропускает такой код целиком и не догружает переводы к значению, созданному заново; число пропущенных значений — `пропущено удалённых: K` в журнале `migrate` и `seed`. Вернуть такое значение можно только вручную: создать его через форму администратора на `/references`. Поэтому после выката перечня IMBC `K` больше нуля — не ошибка, но каждое пропущенное значение стоит сверить с администратором.
- **Хранилище файлов: сроки.** Клиент S3 ограничивает соединение 5 с, простой сокета 30 с и путь до заголовков ответа 120 с, временный сбой повторяет сам (всего три попытки), поэтому зависшее хранилище даёт не вечное ожидание, а ошибку — у зависшего сервера через три попытки по 30 с плюс паузы (около полутора минут), при медленной отправке тела на загрузке — до трёх раз по 120 с: загрузка — `503 storage_unavailable` (журнал `api`: `File upload: quarantine storage unavailable`), скачивание — `503` (`File download: storage unavailable`) или обрыв ответа (`File download stream failed` / `Sample download stream failed` со сводкой `{ error: 'ObjectStorageError', operation: 'get', reason: 'TimeoutError' }`), проверка файла — ошибка задания `file-scan` (`output`: `object storage <операция> failed: TimeoutError`), версия остаётся `pending` и повторяется. Ключа объекта, бакета и имени файла в этих сообщениях нет. Причина — RustFS: `ps rustfs`, `logs --tail 50 rustfs`.
- **Скачивание.** Файл идёт потоком из хранилища, и простой сокета хранилища — те же 30 с. На Azure Caddy отдаёт ответ потоком без буфера, поэтому если клиент перестал читать скачиваемый файл дольше чем на 30 с (сон ноутбука, обрыв мобильной сети), чтение из хранилища останавливается, срабатывает таймаут, и сервер обрывает скачивание — в журнале `api` строка `File download stream failed`; пользователь повторяет скачивание. Локально через nginx (буферизация включена) этого нет. Это принятое поведение, а не дефект: срок не меняют без решения.

### Релиз contract этапа 2 (0011)

Поставка **R1** плана этапа 3а (`docs/superpowers/plans/2026-11-14-stage-3a-profile-foundation.md`, «Поставки, миграции и зависимости»): только ветка `feat/stage-3-r1-contract` — коммит задачи 1 (`7c7d11d`) и его правка после ревью: миграция `0011_stage2_contract` и удаление переходного кода этапа 2, раньше остальных задач этапа 3, отдельным выкатом по слову владельца. **После неё вернуться на этап 2 кодом нельзя — только восстановлением резервной копии** (раздел «Откат после `0011`» ниже): код этапа 2 читает удалённую таблицу `notifications_sent`. Выкат следующей поставки (R2, этап 3а: `0012`–`0015`) — только после того, как R1 выкачен на стенд и прошёл «Проверки после выката `0011`»; иначе R2 применит `0011` вместе со своими миграциями одним прогоном, и contract перестанет быть отдельным релизом. На стенде этот раздел ещё не выполнялся: он написан по коду, тестам `apps/api/test/migration-stage2-contract.integration.test.ts` и `queues.integration.test.ts` и по состоянию стенда на 14.11.2026 (11 миграций; `notifications_sent`, `notification`, `file_version`, `org_chart_sample` — по 0 строк; заданий в `scan-file` и `send-notification` нет).

**Что делает `0011`** — по порядку, одной транзакцией мигратора вместе с остальными миграциями выката (в R1 их нет):

0. `LOCK TABLE notifications_sent, dictionary_entries, dictionaries, file_versions, file_objects IN ACCESS EXCLUSIVE MODE` — до конца транзакции: перенос, проверка и удаление видят одни и те же строки. Начиная с этапа 2 в эти таблицы никто не пишет, блокировка обычно мгновенная; но прежний worker читает `notifications_sent` в транзакции письма NOT-03, которая держится и на время SMTP: такая транзакция дольше 10 с (`lock_timeout` мигратора) даёт безопасный отказ `55P03` до любой правки.
1. Повторный перенос писем `notifications_sent` → `notification` — тот же оператор, что третий в `0010` (`INSERT … ON CONFLICT (dedup_key) DO NOTHING`): письма, которые этап 1 записал после `0010`, в окне выката этапа 2.
2. Проверка (`DO $$ … RAISE EXCEPTION`): строка `notifications_sent` с кодом правила, которой нет в `notification` по `dedup_key`, — отказ `stage 2 contract: N notifications_sent rows not in notification`; строка в `dictionaries`, `dictionary_entries`, `file_objects` или `file_versions` — отказ `stage 2 contract: skeleton tables dictionaries, dictionary_entries, file_objects, file_versions are not empty (rows: a, b, c, d)` (числа строк — в том же порядке). Отказ откатывает всю пачку, в том числе перенос из шага 1: база остаётся как после `0010`. Строки `notifications_sent` с кодом вне семнадцати правил не переносятся (как в `0010`) и удаляются вместе с таблицей: писем по ним нет, повтора не будет.
3. Девять внешних ключей пустых колонок скелета (`certificates.file_id`, `documents.file_id`, `review_decisions.file_version_id`, `site_survey_records.report_file_id`, `due_diligence_records.report_file_id` и `enhanced_report_file_id`, `operator_visit_marks.file_id`, `forecast_versions.source_file_id`, `tech_spec_files.file_id`) переводятся со скелетных `file_objects` / `file_versions` на `file_object` / `file_version`. Колонки пусты: на скелетные таблицы, проверенные в шаге 2, ссылаться было нечему.
4. `DROP TABLE notifications_sent, dictionary_entries, dictionaries, file_versions, file_objects` и `DROP TYPE scan_state` (скелетное перечисление `pending, clean, infected, type_mismatch`) — без `CASCADE`: зависимость, о которой миграция не знает, останавливает её; затем `ALTER TYPE file_scan_state RENAME TO scan_state` — имя DBML ([DATA-07](../analyst/2026-11-13/specification-v1.4.md#data-07)). Колонка `file_version.scan_state`, её умолчание и частичный индекс `file_version_pending_idx` ссылаются на тип по OID: значения строк не меняются.
5. `org_chart_sample.is_current` — умолчание `false` (было `true`): вставка без колонки не делает текущим файл, не прошедший скан.

**Что уходит из кода.** Сверка NOT-03 с `notifications_sent` в `JobHandlers.recordLockout` и `MailService.sendOnce` (`sentByPreviousVersion`), схемы `notificationsSent`, `dictionaries`, `dictionaryEntries`, `fileObjects`, `fileVersions`, скелетный `scanState` (TS-имя `scanState` теперь у типа `scan_state` DBML, прежнее `fileScanState` удалено). Очереди этапа 1 `scan-file` и `send-notification` (обработчиков у них нет с этапа 2) worker удаляет сам при старте — `retireQueues` (`apps/api/src/jobs/queues.ts`), а не SQL по схеме pg-boss: очередь удаляется вместе с завершёнными заданиями, только если в ней нет заданий `created`, `retry`, `active`. Перечисления `contact_role` и `commodity_group` релиз не трогает (этапы 3 и 5).

**Что выкатывается на стенд.** Ветка стенда `demo/prototype-cabinets` (`335ef02` на 14.11.2026), в которую влита **ветка R1 `feat/stage-3-r1-contract`** (коммит задачи 1 и правка после ревью), а не голова ветки этапа `feat/stage-3-profile`: `git switch demo/prototype-cabinets && git merge --no-ff feat/stage-3-r1-contract`. Слияние приносит и документы-предки (план этапа 3, записи о выкате этапа 2) — только `docs/` и `README.md`. Конфликтов нет (проверено `git merge-tree` для `335ef02` и головы `feat/stage-3-r1-contract`): серверная часть ветки стенда отличается от этапа 2 (`git diff 8ea71cb 335ef02 --stat -- apps/api packages/contracts`) файлами `apps/api/src/app.module.ts`, `common/http.ts`, `config/env.ts`, `main.ts`, `database/migrate.ts`, `database/prototype-store.ts`, `modules/prototype/*`, тестами прототипа, `test/support/http.ts` и `packages/contracts/src/index.ts`, `prototype.ts` — ни одного из них R1 не меняет, а код прототипа не обращается к удалённым таблицам и типам. До выката в чистом checkout слитой ветки проходят `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build`, набор API с базой (`TEST_DATABASE_URL`, раздел 14 `README.md`) и `PUBLIC_HOST=<хост> docker compose -f compose.yaml -f compose.azure.yaml config -q`. Файлов ветки стенда R1 не удаляет, но список «[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)» всё равно проходят: он строится по маркерам на VM. Проверки R1 не требуют регистрации и квоту Adata не расходуют.

#### До выката 0011

Команды — в `${HOME}/imbc-platform` на VM (`./infrastructure/azure/deploy.sh ssh`), формат как в «[Релиз contract (0006)](#релиз-contract-0006)»: блоки можно вставлять целиком (у каждой `docker compose exec -T` без входного файла стоит `</dev/null`); если после `&&` нет строки `…-ok`, дальше не идти.

1. **На стенде этап 2 — 11 миграций; что выкачено сейчас:**

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from drizzle.__drizzle_migrations;" </dev/null
   cat .deployed-source-commit .deployed-revision 2>/dev/null
   ```

   Ожидается `11` и коммит ветки стенда (на 14.11.2026 — `335ef02`): запишите его — это цель отката («Откат после `0011`», шаг 6). Другое число — стенд не на этапе 2: выяснить, что выкачено, и не продолжать.

2. **Пять чисел** — те же проверки, что внутри миграции, чтобы не ждать её отказа:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select 'dictionaries' as t, count(*) from dictionaries
     union all select 'dictionary_entries', count(*) from dictionary_entries
     union all select 'file_objects', count(*) from file_objects
     union all select 'file_versions', count(*) from file_versions
     union all select 'not_moved', count(*) from notifications_sent s
       where s.code in (select code from notification_rule)
         and not exists (select 1 from notification n
           where n.dedup_key = s.code || E'\n' || s.dedupe_key || E'\n' || lower(s.recipient));" </dev/null
   ```

   Ожидается пять строк `имя|число`, первые четыре — `0` (на 14.11.2026 все пять — `0`). Не `0` в одной из четырёх скелетных таблиц — выкат не начинать: ни одна версия приложения их не заполняет, строку внесли руками; разобрать с владельцем, строки без решения не удалять (миграция остановится на них сама, см. «Если `migrate` завершился с ошибкой» ниже). `not_moved` может быть не `0` — эти письма миграция перенесёт сама.

   Что `0011` удалит без переноса — строки `notifications_sent` по кодам:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select s.code, count(*), s.code in (select code from notification_rule) as has_rule
     from notifications_sent s group by s.code order by s.code;" </dev/null
   ```

   Ожидается пустой вывод (на 14.11.2026 таблица пуста). Строки с `has_rule` = `t` миграция переносит в `notification`. Строки с `f` — код вне семнадцати правил `notification_rule`: они **не переносятся и миграцию не останавливают** — удаляются вместе с таблицей (так же их не переносила `0010`; писем по таким кодам платформа не шлёт, поэтому повтора не будет). Если такие строки есть — сказать владельцу до выката; после выката они остаются только в резервной копии шага 4.

3. **Очереди этапа 1 пусты:**

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
     -c "select name, state, count(*) from pgboss.job where name in ('scan-file', 'send-notification') group by 1, 2" \
     -c "select name from pgboss.queue where name in ('scan-file', 'send-notification') order by name" </dev/null
   ```

   Ожидается: первый запрос — пусто; второй — две строки `scan-file` и `send-notification` (их удалит новый worker). Строки первого запроса в состояниях `created`, `retry`, `active` — выкат не страшен (worker оставит такую очередь и предупредит, «Проверки после выката `0011`», шаг 5), но эти задания не выполнит ни одна версия: разобрать с владельцем до выката. `completed` и `failed` удаляются вместе с очередью.

4. **Резервная копия** — единственный путь назад после `0011`. `umask 077` — файл только для `imbc`; без `dump-ok` дальше не идти. Проверьте место на диске под копию и пробную базу (`df -h /`):

   ```bash
   umask 077
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_dump -U imbc -d imbc -Fc </dev/null > ${HOME}/backup-before-0011.dump && echo dump-ok
   ls -l --time-style=full-iso ${HOME}/backup-before-0011.dump
   ```

   Запишите время файла — по нему при откате сверяется Keycloak. Файл хранится на VM вне каталога приложения и Git; удалить его можно, когда R1 принят и откат больше не нужен.

5. **Пробное восстановление** в отдельную базу того же сервера — проверка копии и репетиция отката (оглавление `pg_restore --list` копию не проверяет):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres createdb -U imbc -O imbc imbc_restore_check </dev/null && echo createdb-ok
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_restore -U imbc -d imbc_restore_check --exit-on-error --single-transaction < ${HOME}/backup-before-0011.dump && echo restore-ok
   for db in imbc imbc_restore_check; do
     printf '%s: ' "$db"
     sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d "$db" -At -v ON_ERROR_STOP=1 -c "
       select (select count(*) from drizzle.__drizzle_migrations) || ' migrations, '
         || (select count(*) from user_accounts) || ' user_accounts, ' || (select count(*) from manufacturer_profiles)
         || ' manufacturer_profiles, ' || (select count(*) from notification) || ' notification, '
         || (select count(*) from file_version) || ' file_version, notifications_sent '
         || coalesce(to_regclass('notifications_sent')::text, 'missing');" </dev/null
   done
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres dropdb -U imbc imbc_restore_check </dev/null && echo dropdb-ok
   ```

   Ожидается `createdb-ok`, `restore-ok`, две одинаковые строки (`11 migrations, …, notifications_sent notifications_sent`) и `dropdb-ok`. Запишите числа — по ним проверяется восстановление при откате. Разошлись, а между копией и проверкой на стенде кто-то работал, — повторите шаги 4 и 5. Нет `restore-ok` — копия негодна: снять заново и не выкатывать, пока пробное восстановление не пройдёт. `dropdb` удаляет только пробную базу.

6. **Время выката и предупреждение.** Выкатывать, когда на стенде никто не загружает файлы (см. «Блокировки» ниже). Предупредить тех, кто показывает стенд: проверка NOT-03 после выката («Проверки после выката `0011`», шаг 7) блокирует вход демо-наблюдателя `observer@observer.local` на 15 минут; на это время его показ невозможен.

7. **Непосредственно перед выкатом** (минуты до `redeploy`, после шагов 1–6): прежние имена девяти внешних ключей на месте — именно их снимает `0011` (иначе отказ `42704`), — и нет транзакций старше нескольких секунд (иначе вероятен `55P03`):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
     -c "select conrelid::regclass, conname, confrelid::regclass from pg_constraint
         where contype = 'f' and confrelid in ('file_objects'::regclass, 'file_versions'::regclass)
         order by conrelid::regclass::text, conname" \
     -c "select pid, usename, application_name, state, now() - xact_start as xact_age from pg_stat_activity
         where datname = 'imbc' and xact_start is not null and pid <> pg_backend_pid()
           and now() - xact_start > interval '5 seconds' order by xact_start" </dev/null
   ```

   Ожидается ровно 10 строк первого запроса — девять ключей, которые снимает `0011`, и ключ скелета `file_versions` → `file_objects`, который уходит вместе с таблицами:

   ```text
   certificates|certificates_file_id_file_objects_id_fk|file_objects
   documents|documents_file_id_file_objects_id_fk|file_objects
   due_diligence_records|due_diligence_records_enhanced_report_file_id_file_objects_id_f|file_objects
   due_diligence_records|due_diligence_records_report_file_id_file_objects_id_fk|file_objects
   file_versions|file_versions_file_id_file_objects_id_fk|file_objects
   forecast_versions|forecast_versions_source_file_id_file_objects_id_fk|file_objects
   operator_visit_marks|operator_visit_marks_file_id_file_objects_id_fk|file_objects
   review_decisions|review_decisions_file_version_id_file_versions_id_fk|file_versions
   site_survey_records|site_survey_records_report_file_id_file_objects_id_fk|file_objects
   tech_spec_files|tech_spec_files_file_id_file_objects_id_fk|file_objects
   ```

   (третье имя усечено PostgreSQL до 63 байт — так оно и хранится). Другие имена или лишние строки — выкат не начинать: схема стенда отличается от `0010`. Второй запрос — пустой вывод; строки — подождать, пока транзакция завершится, или выяснить, чья она (`application_name`), и повторить запрос.

#### Что делает выкат 0011

**Запуск** — на локальной машине, из корня репозитория, с действующим `az login`: чистый checkout слитой ветки стенда (`git switch demo/prototype-cabinets`, HEAD — коммит слияния с веткой R1, `git status --short` пуст) → удаление лишних файлов на VM по «[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)» (`TARGET` — коммит слияния) → `./infrastructure/azure/deploy.sh redeploy` → последняя строка вывода `IMBC_DEPLOY_RESULT=ok revision=<коммит слияния>`. Любая другая последняя строка (`IMBC_DEPLOY_RESULT=failed step=<шаг>`) — выкат не завершён: для `step=compose-up` — «Если `migrate` завершился с ошибкой» ниже (сначала проверить, не `migrate` ли это), для остальных шагов — как при любом выкате (журнал `/var/log/imbc-deploy/`).

Шаги одинаковы для `./infrastructure/azure/deploy.sh redeploy` и для конвейера (оба запускают `infrastructure/azure/vm-deploy.sh`).

1. **Compose.** Одноразовый `migrate` применяет одну миграцию — `0011_stage2_contract` (в `drizzle.__drizzle_migrations` станет 12 строк) на соединении с `lock_timeout` 10 с, затем выдаёт права роли приложения (список прав не менялся), загружает `release` (`+0 (+0 переводов), пропущено удалённых: K` у каждого справочника) и при `SEED_DEMO=true` — `seed` (`+0`). В журнале `migrate` на стенде — «Таблица prototype_state готова» (код ветки стенда), «Миграции применены», строки «Справочники: …». Пересобираются и пересоздаются `api` и `worker` (новый образ), остальные сервисы — нет.
2. **Worker при старте** удаляет очереди этапа 1 и пишет в журнал строку `retired queues: scan-file, send-notification` (контекст `Queues`); затем, как раньше, `очередей: 19, расписаний: 10 (Asia/Almaty)`. Очередь с заданием `created`, `retry` или `active` остаётся — вместо неё в журнале предупреждение `retired queue kept: <очередь> has N jobs in created, retry or active` (без данных заданий); сбой самой уборки — строка `Queue database error` со сводкой, если отказала база, иначе ошибка как есть (например, `Queue <очередь> was not deleted: …` от pg-boss); старт worker он не останавливает, следующий старт повторит уборку, а оставшуюся очередь покажет запрос к `pgboss.queue` в шаге 5 проверок. На следующих стартах очередей уже нет, и строки `retired queues` не будет.
3. Готовность HTTPS/API и отказ закрытых маршрутов — как при любом выкате; realm не меняется.

**Окно выката.** Между фиксацией `0011` и заменой контейнеров прежние `api` и `worker` этапа 2 работают на новой схеме. Прежний worker на блокировке входа (NOT-03) обращается к удалённой `notifications_sent` и получает `relation "notifications_sent" does not exist` (`42P01`): задание опроса `keycloak-events` падает, не сдвинув курсор, — новый worker прочитает те же события; задание `notify` NOT-03 уходит в повтор — письмо отправит новый worker. Письмо не теряется и не дублируется: журнал один, `notification`. Это верно для обычного окна в секунды; если окно затянулось — `migrate` отказал после фиксации `0011` (случай `12` ниже), — задание NOT-03 может исчерпать повторы, и письмо этого события не уйдёт. Прежний `api` удалённых таблиц не читает; загрузка и скан файлов работают (тип переименован, его OID тот же). Ошибки `42P01` в журнале прежних контейнеров в эти секунды ожидаемы; в журнале новых их быть не должно (шаг 6 проверок).

**Блокировки.** До фиксации пачки `0011` держит:

- `ACCESS EXCLUSIVE` — на пяти удаляемых таблицах (с первого оператора), на восьми таблицах скелета, у которых меняется внешний ключ (`certificates`, `documents`, `review_decisions`, `site_survey_records`, `due_diligence_records`, `operator_visit_marks`, `forecast_versions`, `tech_spec_files`; `DROP CONSTRAINT`), и на `org_chart_sample` (`SET DEFAULT`). С ней несовместим любой доступ, и чтение тоже: прежний worker читает `notifications_sent` (письмо NOT-03) и `certificates` (задание `certificate-expiry` в 00:30), прежний `api` — `org_chart_sample` (текущий образец на `/references` и в кабинете).
- `SHARE ROW EXCLUSIVE` — на `file_object` и `file_version` (`ADD CONSTRAINT … REFERENCES`). Она несовместима с записью (`INSERT`, `UPDATE`, `DELETE`: загрузка файла, итог скана), но **не с чтением**: просмотр и скачивание файлов идут дальше.

Таблицы пусты, поэтому сама миграция идёт доли секунды; на это время запросы прежней версии к этим таблицам ждут. Открытая дольше 10 с транзакция прежней версии, которая держит конфликтующую блокировку (пишет в `file_object` / `file_version` или обращается к любой таблице первого списка), — безопасный отказ `55P03`: пачка откатилась, в журнале миграций 11 строк, прежние `api` и `worker` работают на прежней схеме; дальше — абзац «Если `migrate` упал с `55P03`» раздела «[Что делает выкат этапа 2](#что-делает-выкат-этапа-2)» (найти долгую транзакцию и повторить `redeploy`; в журнале миграций при этом 11 строк, а не 9).

**Если `migrate` завершился с ошибкой.** Признаки: последняя строка выката `IMBC_DEPLOY_RESULT=failed step=compose-up`, `ps -a migrate` — `Exited (1)`, новые `api` и `worker` не стартовали (`service_completed_successfully`), прежние `api` и `worker` этапа 2 продолжают работать. Контейнер `migrate` выполняет подряд: миграции одной транзакцией → на стенде таблицу прототипа (строка «Таблица prototype_state готова») → права роли приложения → строку «Миграции применены» → загрузку `release` (строки «Справочники: …») → `seed` (строки «Справочники (временные): …»). Поэтому первое, что выяснить, — **зафиксирована ли `0011`**:

```bash
cd ${HOME}/imbc-platform
sudo docker compose -f compose.yaml -f compose.azure.yaml ps -a migrate </dev/null
sudo docker compose -f compose.yaml -f compose.azure.yaml logs --tail 60 migrate </dev/null
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
  select count(*) from drizzle.__drizzle_migrations;" </dev/null
```

Решает число строк журнала миграций, а не строки журнала `migrate` («Миграции применены» печатается только после выдачи прав, и сбой таблицы прототипа или прав случается уже после фиксации, но до этой строки). Причина отказа — в журнале `migrate`: Drizzle печатает ошибку базы как `cause` строки `Failed query: …` с полем `code`.

*`11` — отказ до фиксации.* Пачка откатилась целиком, база такая же, как до выката; в журнале `migrate` нет «Таблица prototype_state готова» и «Миграции применены». Прежние `api` и `worker` работают на прежней схеме сколько угодно — спешить некуда. По коду ошибки:

- `55P03` (`canceling statement due to lock timeout`) — долгая транзакция прежней версии, абзац «Блокировки» выше; повторить `redeploy`.
- `40P01` (`deadlock detected`) — взаимоблокировка с транзакцией прежнего worker или `api`; PostgreSQL прервал транзакцию мигратора. Безопасно: повторить `redeploy`.
- `P0001` `stage 2 contract: skeleton tables … are not empty (rows: a, b, c, d)` — в скелетной таблице строка (числа — `dictionaries`, `dictionary_entries`, `file_objects`, `file_versions`). Разобрать с владельцем, чьи это строки (шаг 2 «До выката»); удалять их — только по его решению и после новой резервной копии. Повтор без этого упадёт так же.
- `P0001` `stage 2 contract: N notifications_sent rows not in notification` — перенос не записал письма: в базе есть то, чего нет в миграциях (триггер или правило на `notification`, `\d notification`). Разобрать; таблицу не удалять руками.
- `2BP01` (`cannot drop table … because other objects depend on it`) — на удаляемую таблицу ссылается объект, созданный не миграциями (представление, внешний ключ). `CASCADE` не добавлять: найти объект (`\d+ <таблица>`) и решить с владельцем.
- `42704` (`constraint "…" of relation "…" does not exist`) — имя прежнего ключа на стенде не то, что ждёт `0011` (шаг 7 «До выката»): сверить журнал миграций и `\d <таблица>`; не продолжать.
- `23503` на `ADD CONSTRAINT` (`insert or update on table … violates foreign key constraint`) — в ссылающейся таблице скелета нашлась строка со ссылкой, которой нет в `file_object` / `file_version`. Практически невозможно: прежние ключи вели в пустые `file_objects` / `file_versions`, проверенные блоком проверки. Пачка откатилась; найти строку (`select * from <таблица> where <колонка> is not null`) и разобрать с владельцем.

*`12` — отказ после фиксации.* `0011` применена и не откатывается; упал один из следующих шагов того же контейнера — таблица прототипа или права роли приложения (в журнале `migrate` нет «Миграции применены»), загрузка `release` или `seed` (строка есть, дальше ошибка). Новые `api` и `worker` не стартовали, а **прежние `api` и `worker` этапа 2 продолжают работать на новой схеме, пока не пройдёт выкат**:

- прежний `api` работает как обычно (удалённых таблиц он не читает; загрузка и скан файлов идут: тип `scan_state` — тот же OID);
- прежний worker на каждой блокировке входа падает с `42P01` (`relation "notifications_sent" does not exist`): задание `keycloak-events` раз в минуту завершается ошибкой, курсор опроса стоит, письма NOT-03 и записи аудита `auth.locked_out` о новых блокировках не появляются (смена пароля и создание профиля после установки пароля в том же опросе обрабатываются раньше блокировок и работают). Сами события Keycloak хранит 30 дней (`eventsExpiration`), и новый worker после выката прочитает их от стоящего курсора — письма придут с опозданием;
- задания `notify` с NOT-03, поставленные до фиксации и ещё не отправленные, у прежнего worker тоже падают с `42P01` и повторяются (10 раз с нарастающей паузой — около 8,5 часа), затем уходят в `failed` — **такое письмо потеряно**. Остальные письма (не NOT-03) уходят как обычно.

Что делать: по журналу `migrate` устранить причину и **как можно скорее** повторить `./infrastructure/azure/deploy.sh redeploy` из того же чистого checkout. Повтор безопасен: миграций для применения нет (12 из 12), таблица прототипа (`CREATE TABLE IF NOT EXISTS`), права, загрузка `release` и `seed` идемпотентны (`+0`). После успешного повтора — все «Проверки после выката `0011`» и отдельно задания NOT-03, которые успели упасть:

```bash
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
  select state, count(*) from pgboss.job
  where name = 'notify' and data->>'rule' = 'NOT-03' and created_on > now() - interval '1 day' group by state;" </dev/null
```

Строки `failed` — письма, которые не ушли: записать в отчёт выката. Если причину быстро не устранить (часы), — раздел «Откат после `0011`»: восстановленная копия возвращает базу этапа 2, и прежняя версия снова работает полностью.

#### Проверки после выката 0011

Команды — на VM в `${HOME}/imbc-platform`. Расхождение с ожидаемым — выкат не принят: разобраться до R2. Результаты записать в `docs/deployment/verification-<дата>.md`. Запросы разделов этапа 2, которые читают `notifications_sent` (шаг 4 «Проверок после выката этапа 2»), после `0011` не выполняются: таблицы нет.

1. **Миграции:**

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml ps -a migrate </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs migrate </dev/null | grep -E 'Миграции применены|Справочники'
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select count(*) from drizzle.__drizzle_migrations;" </dev/null
   ```

   Ожидается `Exited (0)` у `migrate`, «Миграции применены», строки «Справочники: … +0 (+0 переводов), пропущено удалённых: K» и `12`.

2. **Скелета нет, тип — по DBML** (`to_regclass` пуст — то же, что `\dt <таблица>` без результата):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
     -c "select to_regclass('notifications_sent'), to_regclass('dictionaries'), to_regclass('dictionary_entries'), to_regclass('file_objects'), to_regclass('file_versions')" \
     -c "select enum_range(null::scan_state)" \
     -c "select count(*) from pg_type where typname = 'file_scan_state'" </dev/null
   ```

   Ожидается `||||` (пять пустых значений), `{pending,passed,rejected}` и `0`.

3. **Внешние ключи на файлы** — девять переведённых и два прежних (`file_version`, `org_chart_sample`):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select conrelid::regclass, conname, confrelid::regclass from pg_constraint
     where contype = 'f' and confrelid in ('file_object'::regclass, 'file_version'::regclass)
     order by conrelid::regclass::text, conname;" </dev/null
   ```

   Ожидается ровно 11 строк:

   ```text
   certificates|certificates_file_id_file_object_id_fk|file_object
   documents|documents_file_id_file_object_id_fk|file_object
   due_diligence_records|due_diligence_records_enhanced_report_file_id_file_object_id_fk|file_object
   due_diligence_records|due_diligence_records_report_file_id_file_object_id_fk|file_object
   file_version|file_version_file_object_id_file_object_id_fk|file_object
   forecast_versions|forecast_versions_source_file_id_file_object_id_fk|file_object
   operator_visit_marks|operator_visit_marks_file_id_file_object_id_fk|file_object
   org_chart_sample|org_chart_sample_file_object_id_file_object_id_fk|file_object
   review_decisions|review_decisions_file_version_id_file_version_id_fk|file_version
   site_survey_records|site_survey_records_report_file_id_file_object_id_fk|file_object
   tech_spec_files|tech_spec_files_file_id_file_object_id_fk|file_object
   ```

4. **Умолчание образца:**

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select column_default from information_schema.columns where table_name = 'org_chart_sample' and column_name = 'is_current';" </dev/null
   ```

   Ожидается `false`.

5. **Очереди этапа 1 удалены:**

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs worker </dev/null | grep -E 'retired queue|очередей'
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select name from pgboss.queue where name in ('scan-file', 'send-notification');" </dev/null
   ```

   Ожидается строка `retired queues: scan-file, send-notification`, строка `очередей: 19, расписаний: 10 (Asia/Almaty)` и пустой вывод запроса. Вместо первой — `retired queue kept: …`: очередь осталась с живым заданием (шаг 3 «До выката»); её задания не выполнит ни одна версия. Решение — за владельцем; если задания не нужны: `delete from pgboss.job where name = '<очередь>' and state in ('created', 'retry', 'active')` и `sudo docker compose -f compose.yaml -f compose.azure.yaml restart worker` — при старте worker удалит очередь.

6. **Данные, сервисы, журналы и письма.** Числа — как записанные на шаге 5 «До выката» (если между копией и выкатом на стенде никто не работал; `notification` растёт с каждым письмом), сервисы `healthy`, в журналах новых `api` и `worker` нет обращений к удалённой таблице и ошибок `42P01`, у worker нет сбоя уборки очередей, задания писем не падают:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select (select count(*) from user_accounts) || ' user_accounts, ' || (select count(*) from manufacturer_profiles)
       || ' manufacturer_profiles, ' || (select count(*) from notification) || ' notification, '
       || (select count(*) from file_version) || ' file_version';" </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml ps </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs api worker </dev/null | grep -cE 'notifications_sent|42P01'
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs worker </dev/null | grep -cE 'Queue database error|was not deleted'
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 -c "
     select state, count(*) from pgboss.job
     where name = 'notify' and (created_on > now() - interval '30 minutes' or state = 'retry'
       or (state = 'failed' and completed_on > now() - interval '30 minutes'))
     group by state order by state;" </dev/null
   ```

   Ожидается: оба числа `grep -c` — `0` (журналы прежних контейнеров с ошибками окна выката ушли вместе с ними; `docker compose logs` показывает только новые); в состояниях заданий `notify` — только `completed` (или пусто, если писем не было). `retry` сразу после выката допустим, если задание упало у прежнего worker в окне выката: через несколько минут его выполнит новый worker, повторить запрос. `failed` — письмо не ушло: причина в `output` задания (раздел «Обслуживание после этапа 2», «Письма»), записать в отчёт выката.

7. **Одна блокировка входа — одно письмо NOT-03** (AUTH-04, NOT-18). На странице входа стенда 10–11 раз подряд ввести неверный пароль у `observer@observer.local` (демо-аккаунт; адрес `.local` — письмо в Mailpit, наружу не уходит). Keycloak заблокирует вход на 15 минут (`failureFactor` 10, `waitIncrementSeconds` 900); worker опрашивает события раз в минуту. Через 1–2 минуты:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -At -v ON_ERROR_STOP=1 \
     -c "select n.language, n.sent_at from notification n join user_accounts u on u.id = n.user_account_id
         where n.rule_code = 'NOT-03' and lower(u.email) = 'observer@observer.local' order by n.sent_at desc limit 3" \
     -c "select count(*) from audit_entries a join user_accounts u on u.id::text = a.object_id
         where a.action = 'auth.locked_out' and lower(u.email) = 'observer@observer.local' and a.at > now() - interval '10 minutes'" </dev/null
   ```

   Ожидается одна новая строка `NOT-03` (время — минуты назад, язык — язык аккаунта) и `1`; в Mailpit (`/dev-mail/`, IP из `ADMIN_ALLOWED_IPS`) — одно письмо о блокировке на этот адрес. Через две минуты повторить запрос — строк и записей аудита не прибавилось (следующий опрос событий повтора не даёт). Вход наблюдателя возвращается через 15 минут.

#### Откат после 0011

Только восстановлением `${HOME}/backup-before-0011.dump` — кодом на этап 2 не вернуться: его worker читает `notifications_sent`, которой нет, а `0011` назад не откатывается. Всё, что записано после копии, теряется: в том числе задания pg-boss (схема `pgboss` — в той же базе) и строки журнала писем, поэтому прежний worker, прочитав события Keycloak от курсора копии, может повторить NOT-03 по блокировкам, случившимся после копии. Копия восстанавливается в новую базу; живая база не удаляется, пока замена не проверена. База Keycloak `keycloak` и роли кластера не затрагиваются. Команды — в `${HOME}/imbc-platform` на VM.

1. Остановить новую версию:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml stop api worker </dev/null && echo stop-ok
   ```

2. Восстановить копию в `imbc_restore` и сверить с числами пробного восстановления (шаг 5 «До выката»): `11 migrations`, таблица `notifications_sent` есть:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres createdb -U imbc -O imbc imbc_restore </dev/null && echo createdb-ok
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres pg_restore -U imbc -d imbc_restore --exit-on-error --single-transaction < ${HOME}/backup-before-0011.dump && echo restore-ok
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc_restore -At -v ON_ERROR_STOP=1 -c "
     select (select count(*) from drizzle.__drizzle_migrations) || ' migrations, '
       || (select count(*) from user_accounts) || ' user_accounts, ' || (select count(*) from manufacturer_profiles)
       || ' manufacturer_profiles, ' || (select count(*) from notification) || ' notification, '
       || (select count(*) from file_version) || ' file_version, notifications_sent '
       || coalesce(to_regclass('notifications_sent')::text, 'missing');" </dev/null
   ```

3. Права на уровне базы копия `-Fc` не содержит (права на схемы и таблицы в ней есть, а `migrate` прежней версии выдаст их заново на шаге 6):

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc_restore -v ON_ERROR_STOP=1 \
     -c 'GRANT CONNECT, CREATE ON DATABASE imbc_restore TO imbc_app' \
     -c 'GRANT USAGE ON SCHEMA public TO imbc_app' </dev/null && echo grants-ok
   ```

4. Убедиться, что к `imbc` никто не подключён (ожидается `0`), и поменять базы местами из служебной базы `postgres`:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d postgres -At -v ON_ERROR_STOP=1 -c "
     select count(*) from pg_stat_activity where datname = 'imbc';" </dev/null
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d postgres -v ON_ERROR_STOP=1 \
     -c 'ALTER DATABASE imbc RENAME TO imbc_after_0011' \
     -c 'ALTER DATABASE imbc_restore RENAME TO imbc' </dev/null && echo swap-ok
   ```

   Подключения есть — посмотреть чьи (`select pid, usename, application_name, state from pg_stat_activity where datname = 'imbc'`) и остановить источник. Первое переименование прошло, второе нет (`swap-ok` не напечатан) — вернуть `ALTER DATABASE imbc_after_0011 RENAME TO imbc` и разобраться. После `swap-ok` версию R1 не запускать: её `migrate` применил бы `0011` к восстановленной базе снова.

5. Сверить Keycloak с восстановленной базой — как шаг 5 подраздела «После `0006` — на версию до v1.3» (раздел «Откат» перехода на v1.3), со временем файла `backup-before-0011.dump`: пользователи, созданные или изменённые после копии, остаются в Keycloak без строк в базе платформы или с другим адресом.

6. Выкатить прежнюю версию — коммит ветки стенда до слияния R1, записанный на шаге 1 «До выката» (на 14.11.2026 — `335ef02`): чистый checkout (`git switch --detach <коммит>`, `git status --short` пуст) → удаление лишних файлов на VM («[Файлы, которых нет в выкатываемом коммите](#файлы-которых-нет-в-выкатываемом-коммите)», `TARGET` — этот коммит) → `./infrastructure/azure/deploy.sh redeploy` → `IMBC_DEPLOY_RESULT=ok`. Миграций для применения у прежней версии нет (11 из 11), её `migrate` заново выдаёт права роли приложения.

7. Только после того, как прежняя версия выкачена и проверена (вход, данные), удалить базу после `0011`. До этого она — полная копия данных на момент отката, и обратный путь — остановить `api` и `worker` и переименовать базы обратно:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres dropdb -U imbc imbc_after_0011 </dev/null && echo dropdb-ok
   ```

**Дальше.** R2 (этап 3а) выкатывается только после «Проверок после выката `0011`» и записи их результата; до этого на стенд не выкатывается ничего новее ветки R1 `feat/stage-3-r1-contract`.

## Профиль производителя: часть 3а R2

Состояние 16.11.2026: R2 реализован только локально в `feat/stage-3-profile`: код задач 5–11 — `d73d6ee`, предыдущий checkpoint 1–4 — `db9a5f8`. Этот раздел описывает будущий выкат и его критерии; R1/R2 на Azure в этом запуске не устанавливались. Текущий источник — [v1.4 draft for sign-off](../analyst/2026-11-13/specification-v1.4.md). [Handoff](../handoff/2026-11-16-codex-continuation.md) содержит факты и незавершённые проверки; старые отчёты выката не являются отчётом R2.

### Состав и последовательность

1. Отдельный **R1** — contract этапа 2 `0011`, порядок и rollback в предыдущем разделе. До R2 должны быть завершены проверки этого выката на стенде.
2. **R2** — file safety/upload limits, `0012_file_rejection_reason`, `0013_profile_rename`, `0014_stage3_profile_model`, `0015_stage3_profile_data`, core/API и формы Main/Contacts. После применения всей схемы до 0015 в одноразовых проверках — 16 строк migration journal. Номер сам по себе не доказывает правильность базы: сверить имена/хеши миграций и текущую сборку.
3. **Contract этапа 3** — отдельная поставка 3в после retirement R1. Только там можно удалить compatibility view/legacy skeleton и переходные profile/source/freshness колонки. Код старого worker и всех readers проверяется до удаления.

R2 не открывает отправку профиля, пять остальных форм, SME workflow или LPS. Overview показывает семь секций: Main/Contacts доступны, Personnel/Products/Production/Certificates/Documents — «Скоро». Producer uploads в этих формах открываются частью 3б после файловой приёмки.

### Что меняют 0013–0015

- **0013:** `manufacturer_profiles` переименовывается в физическую `manufacturer_profile`; прежнее имя — простое автообновляемое `CREATE VIEW manufacturer_profiles AS SELECT * FROM manufacturer_profile`. Представление сохраняет прежние колонки, INSERT/ON CONFLICT/RETURNING/row lock/update пути R1; новые колонки 0014 не нужны прежнему коду. Внешние ключи сохраняют ссылки на ту же физическую таблицу, их имена и индексы приведены к новой схеме Drizzle.
- **Enum rename:** прежний `profile_section` переименовывается в `legacy_profile_section` до создания новой таблицы `profile_section`, поскольку enum и row type таблицы делят namespace PostgreSQL. Значения существующих legacy columns остаются; новая таблица использует `section_kind`. Точный R1 SQL и прежний onboarding не используют явного `::profile_section` cast и проверены после переименования.
- **0014:** 26 новых таблиц (55 → 81 в приложении), семь kinds, identity площадки/продукта/сертификата, composite tenant FK, dictionary FK и `revision_file_version`. Это профильный срез DBML, не реализация всех 101 логических таблиц. `completeness_percent` — numeric; прежний whole-percent `completeness_pct` сохранён для R1.
- **0015:** backfill только пустых рабочих legacy containers; main → main_information с сохранением автора/времени, старые строки не удаляются. Новый профиль, в том числе созданный R1 через view, получает семь секций от AFTER INSERT trigger. Frozen content/ownership/pointers защищены триггерами и deferrable constraints; pointed revisions удерживаются FOR SHARE. Роль приложения не имеет TRUNCATE.
- **Draft:** nullable editable fields допускают неполное сохранение; `saved_at`, `edit_version` и working pointer — технические метаданные. Источниковое название legal form хранится отдельно от nullable dictionary match; полный исходный OKED code/source_name не теряется. Reserved e_ondiris_record/certificate_expiry_schedule ссылки пока допускают только NULL и заменяются полноценными FK в соответствующих этапах.

Если legacy contacts/shareholders/product_lines/equipment_items/equipment_product_links/certificates/documents содержат business rows, либо legacy section_revisions имеют непустой JSON, frozen state/submitted metadata/номер не 1, либо profile_sections имеют verified/pending/confirmed/completed metadata — миграция останавливает весь upgrade с требованием отдельного history-preserving converter. Не очищать данные, не обходить проверку и не добавлять CASCADE. Проверить также нестандартные зависимости и блокирующие транзакции по общему preflight. Миграции Drizzle применяются транзакцией; итоговый журнал проверяется отдельно от успешности последующей выдачи прав/seed.

### Уже подтверждённая локальная совместимость

Task 5: 89/89 SQL-тестов на PostgreSQL 18.6, включая точные прежние R1 ON CONFLICT DO NOTHING/DO UPDATE/RETURNING/locks, tenant/pointer/frozen/reparenting/race проверки. Копия локальной базы после 0012 была восстановлена в одноразовую 55433: 23 профиля → 161 новая секция, counts/hashes старых profile/section/revision/file/version/notification rows 23/88/88/5/5/21 сохранены. Живой локальный стенд не менялся.

Исходный R1 `e22ce6b5b6d9aa67d8f5d1cf51aaa25769555304` собран оригинальным API Dockerfile и запущен на собственной одноразовой базе со схемой до 0015, текущими app-role grants и синтетическими `.local` сеансами. Прошли 17 HTTP-проверок и настоящий старый ManufacturerOnboardingService с конкурентными синтетическими password_set/sign_in: на каждый аккаунт один профиль, восемь legacy и семь новых секций, NDA acceptance и локальная попытка Adata. Внешних запросов/квоты/писем нет; контейнер/БД/роль удалены. Пароль/OIDC/provisioning, worker, реальные Adata/S3/ClamAV и инфраструктурная readiness этим probe не проверялись.

### HTTP и файловая граница

- `GET /api/v1/profiles/own/sections` и `GET/PUT /api/v1/profiles/own/sections/:kind` определяют профиль по организации сеанса. Main write — только `{website, companyPhone, contactEmail, sites}`; Contacts write — ordered contacts; envelope строго `{editVersion, data}`. BIN/login/legal/OKED/founders не принимаются в write.
- Общий JSON parser ограничен **2 MiB = 2 × 1024 × 1024 bytes** (`PROFILE_JSON_MAX_BYTES`). Превышение — 413 `request_too_large` до обработчика, malformed JSON — 400 `validation`; тело запроса не возвращается. Это транспортный бюджет, бизнес-лимита 50 контактов нет. Большие вставки выполняются пакетами, чтобы валидный HTTP draft не упёрся в предел bind parameters PostgreSQL.
- Email нормализуется trim/lowercase; телефон требует + или 00 и 7–15 цифр с международным кодом, допускает пробелы/скобки/точки/дефисы. Страна по национальному номеру не угадывается. Partial/null fields сохраняются; минимум три контакта и ровно один focal point — условия полноты.
- Verified save не выставляет legacy has_pending_changes и не попадает в старый R1 queue SQL; overview hasPendingChanges выводится из actual pending_revision_id, working changes отдельно. Полные readonly значения доступны фокусу/клавиатуре через Textarea с переносом, Input — при редактировании.
- Main читает уже сохранённый source snapshot без сетевого GET/PUT Adata и без producer confirmation. Время/недоступность источника показываются честно; первый save фиксирует источниковые сведения, frozen/COW legal snapshot не подменяется global latest. Полнота не зависит от наличия source legal. Дробная полнота хранится точно; отображение целым вниз. Main=100 и Contacts=100 при остальных нулевых обязательных секциях — 33%; Production в среднем не участвует.
- Upload limits: default четыре на процесс и два на аккаунт (`UPLOAD_CONCURRENCY`, `UPLOAD_CONCURRENCY_PER_ACCOUNT`), до multipart чтения; 503 `upload_busy`/429 `upload_parallel_limit`, Retry-After 5. После полного body disconnect не освобождает Buffer permit до завершения/ошибки обработчика.
- Любой PDF с /Encrypt, в том числе только permissions restrictions, и encrypted OOXML отклоняется до хранения. PDF filter остаётся ограниченным структурным фильтром; синтетические tests не заменяют настоящий Office/PDF corpus. Риски altChunk/нестандартных OLE/синхронного сложного разбора требуют отдельной приёмки, как зафиксировано в handoff.

### Frozen файлы: подготовленная граница 3в

Производителю доступен own preview latest своей организации; SME/директору нужен сохранённый owner правильного purpose. Frozen owner читает только `revision_file_version`, без timestamp или global-latest fallback. Pending/rejected версии не раскрывают содержание. Отсутствующий снимок закрывает чтение, даже если поздний scan новой версии стал PASSED.

`captureRevisionFileVersions` — подготовленный внутренний контракт, **HTTP submit ещё нет**. В 3в caller должен проверить права/полноту/submission requirements, заблокировать profile/section, вызвать capture в той же транзакции и затем freeze редакцию со сменой pointers. Capture блокирует revision и отсортированные file_object, читает latest версии отдельным statement после ожидания locks и принимает только уже PASSED. Конкурентная замена либо попадает в capture до freeze, либо ждёт его commit; поздняя замена/scan не меняет frozen evidence. Frozen-section DTO выбирает конкретную captured version; общий own-file preview не заменяет этот DTO. Copy-on-write не наследует `submission_requirement` и send snapshot как условия следующей отправки.

### До и после разрешённого выката R2

До выката: сохранить проверенный backup приложения/БД, записать фактический R1 source/image и миграционный журнал, восстановить копию в отдельную базу и прогнать 0012–0015 с проверкой сохранения legacy counts/hashes. Пройти общий typecheck/test/build/lint, PostgreSQL suites, requirements и оба Compose config. Закончить итоговое Astra-ревью, браузер 1280/390 px/клавиатура/три языка и настоящий Office/LibreOffice/Google Docs/PDF corpus. На 16 ноября локальные проверки завершены: 1651/1651 тест (API1149 с PG18.6, web332, contracts146, script24), typecheck/build/lint/generate/requirements/Compose/diff прошли, итоговое ревью GPT-6 Astra Approved; браузер production Vite preview + actual API/PG с fixture auth на 1280/390 px/en/ru/kk пройден. Generate: 81 tables/no changes; Compose config проверены с .env.example и PUBLIC_HOST=imbc.local для Azure — только модель конфигурации. Полный corpus и Azure-приёмка не закрыты; актуальные факты — handoff.

Выкат — из отдельно проверенного дерева стенда с сохранёнными прототипными файлами, по общему порядку этого runbook и по команде владельца. Использовать compose.yaml + compose.azure.yaml; .env/секреты/volumes сохраняются. `clamav` должен быть **пересоздан**, поскольку R2 меняет entrypoint и mounts: `infrastructure/clamav/imbc.ndb` копируется при старте в `/var/lib/clamav/imbc.ndb`. Обычный restart не подменяет смонтированный inode изменённого файла. После обновления clamd некоторое время недоступен; file-scan jobs повторяются.

После выката записать фактический verification report: schema/journal/app-role grants и health; обычный документ — OK, безопасный ZIP64 probe — `IMBC.Unverifiable.Zip64LocalHeader-…UNOFFICIAL FOUND`, конфигурация AlertEncryptedDoc/AlertEncryptedArchive и наличие imbc.ndb; encrypted/attachment refusal и scan reason; реальный 20–25 MB upload через Caddy/ClamAV/storage; process/account limits и disconnect; новый producer получает семь секций; Main/Contacts partial save/reopen/409/Verified Edit, completeness 33%, остальные «Скоро» и отсутствие submit; tenant/role/file refusals. Реальные адресаты почты требуют отдельного поручения; приёмочные аккаунты `.local`.

### Откат R2

До contract3в схема сохраняет R1 table/view/enum/API совместимость, что подтверждено локальными SQL/runtime проверками в указанной границе. Откат кода на проверенный R1 не откатывает БД и не удаляет новые секции/аудит/данные; прежний UI не предоставляет функции R2. Сохранить current app-role grants и frozen guards. На стенде перед принятием отката отдельно проверить старый worker, пароль/OIDC, прототип и инфраструктуру — локальный API probe этого не доказывает.

Не откатывать код дальше через `0011`: граница contract этапа 2 и восстановление backup описаны в разделе «Откат после 0011». Если новая база не совместима с нужным прежним кодом, либо после contract3в удалены view/legacy поля, нужен проверенный backup/restore в отдельную базу; не удалять рабочую базу и не переписывать migration journal. Восстановление исключает записи после backup и требует сверки Keycloak/pg-boss/почтовых событий по общему rollback порядку.

## Статус и логи на VM

После подключения по SSH:

```bash
cd ${HOME}/imbc-platform
sudo docker compose -f compose.yaml -f compose.azure.yaml ps -a
sudo docker compose -f compose.yaml -f compose.azure.yaml logs --tail 100 api worker caddy
sudo docker compose -f compose.yaml -f compose.azure.yaml logs --tail 100 keycloak migrate
sudo docker stats --no-stream
df -h /
```

Для всех операций на этом сервере указывайте оба файла Compose. Обычные команды `make up` и `docker compose up` используют базовую конфигурацию без Azure HTTPS-overlay и не заменяют приведённые команды.

Не включайте на `worker` отладку запросов Node (`NODE_DEBUG=fetch`/`undici`, подписчик diagnostics-channel или трассировку исходящих HTTP-запросов): она выводит в журнал контейнера адрес Adata вместе с токеном (EXT-02, NFR-10).

Проверка публичного API из любой сети:

```bash
curl --fail --show-error https://${DEV_HOST}/api/health/ready
```

### Задание `identity-sync`

Блокировка, разблокировка и смена почты-логина действуют в БД сразу (сеансы BFF завершены в той же транзакции); Keycloak догоняет их заданием `identity-sync` worker: включён ли пользователь, почта из БД и выход из сеансов IdP. Задание несёт только id аккаунта и всегда приводит Keycloak к текущей строке БД, поэтому повтор безопасен. Состояние очереди:

```bash
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
  select state, count(*) from pgboss.job where name = 'identity-sync' group by state;" </dev/null
```

`failed` — пять повторов не прошли (обычно Keycloak недоступен или клиент `imbc-admin-api` без `manage-users`). Пользователь, удалённый в Keycloak (404), задание не валит: оно завершается, в журнале worker — `identity-sync: user not found in Keycloak` с `accountId`. Решение администратора от этого не меняется: вход проверяет состояние в БД. Если в журнале API есть `Failed to enqueue identity-sync` (очередь была недоступна сразу после смены почты), задания нет вовсе — возьмите `accountId` из этой строки. В обоих случаях после восстановления поставьте задание для аккаунта заново (команда печатает только id задания):

```bash
sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T worker node --input-type=module -e "
import { PgBoss } from 'pg-boss';
const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schema: process.env.PGBOSS_SCHEMA ?? 'pgboss', supervise: false, schedule: false });
await boss.start();
console.log(await boss.send('identity-sync', { accountId: '<id>', logout: true }));
await boss.stop();"
```

В `output` неудачного задания — операция и статус Keycloak (`Keycloak update user: 503`, `Keycloak logout user: …`) или сетевая ошибка; почты нет ни в задании, ни в тексте ошибки.

Консоль аккаунта Keycloak закрыта на Caddy: `curl -s -o /dev/null -w '%{http_code}' https://<стенд>/kc/realms/imbc/account/` — `404`, а `…/kc/realms/imbc/.well-known/openid-configuration` — `200`.

Почту-логин сам пользователь в Keycloak не меняет (MAN-05). Проверка после развёртывания: в журнале шага `realm-sync` — строка `User profile: …`; войдите демо-производителем и откройте `https://<стенд>/kc/realms/imbc/protocol/openid-connect/auth?client_id=imbc-bff&response_type=code&scope=openid&redirect_uri=https://<стенд>/api/auth/callback&kc_action=UPDATE_PROFILE` — на странице профиля только имя и фамилия (необязательные), поля почты нет, подставленное поле `email` игнорируется. Установка пароля по ссылке NOT-01 (регистрация или приглашение) заканчивается страницей «Всё готово» без шага «Данные учётной записи». Профиль realm: консоль `/kc/admin/` → realm `imbc` → Realm settings → User profile → у `email` и `username` «Who can edit» — только Admin, у `firstName` и `lastName` «Required field» выключено.

## Чтение Adata (IMBC-07, EXT-02)

Каждое чтение — настоящий платный запрос: одна единица квоты заказчика (3 000 БИН в месяц). На стенде чтение **закрыто по умолчанию**: `ADATA_MONTHLY_LIMIT` в `compose.azure.yaml` — `0`, попытки заканчиваются `quota_exhausted` без запроса. Владелец открывает его на одно чтение строкой в серверной `.env` и закрывает сразу после — порядок ниже обязателен. Токен `ADATA_API_TOKEN` получает только сервис `worker`, из серверной `.env`; без него попытки заканчиваются `not_configured`.

### Что запускает чтение

Аккаунт с ролью `manufacturer`, у организации есть БИН, профиль `source = 'manual'`, `status = 'draft'`, попытки `profile_created` ещё нет. Чтение ставится при любом входе такого аккаунта и по событию пароля, которое увидел `keycloak-events`. Попытку в `quota_exhausted` или `not_configured` любой следующий вход и событие пароля ставят снова. Первый запуск `keycloak-events` после старта читает события с `auth_sync_state.checked_at` минус пять минут; если строки курсора нет — за 30 дней назад. Регистрация и повтор письма чтение не запускают.

Стенд публичный: зарегистрироваться с любым БИН с верным контрольным разрядом и задать пароль может кто угодно. Пока предел больше нуля, единицу израсходует первый такой производитель, а не обязательно владелец; 4-го числа (Asia/Almaty) начинается новый период, и при открытом пределе единица снова доступна.

### Токен не печатать

Не выполняйте `docker compose config` без `-q`, `docker inspect` контейнера `worker`, `docker compose exec worker env` и `printenv`: все они выводят значение токена.

### Перед выкатом

В серверной `.env` не должно быть строки `ADATA_MONTHLY_LIMIT`, иначе «закрыто по умолчанию» не действует. С 12.11.2026 на стенде это исключение сделано сознательно: владелец открыл чтение (`ADATA_MONTHLY_LIMIT=25`), и проверка ниже сегодня вернёт `1` — перед выкатом этапа 1 см. шаг 7 «До выката» в разделе «[Релиз contract (0006)](#релиз-contract-0006)».

```bash
cd ${HOME}/imbc-platform
sudo grep -c '^ADATA_MONTHLY_LIMIT=' .env
```

Ожидается `0` (команда печатает только число строк).

### Порядок одного чтения

Все команды — на VM в `${HOME}/imbc-platform` (`./infrastructure/azure/deploy.sh ssh`), в bash.

1. **Перед чтением** — непосредственно перед шагом 2. Проверить курсор событий и число производителей, которые займут единицу, как только чтение откроется:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
     select checked_at from auth_sync_state where name = 'keycloak-events';"
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
     select count(*) from user_accounts a
     join organizations o on o.id = a.organization_id
     join manufacturer_profiles p on p.organization_id = o.id
     where a.role = 'manufacturer' and o.bin is not null and p.source = 'manual' and p.status = 'draft'
       and not exists (
         select 1 from external_check c
         join external_check_attempt t on t.external_check_id = c.id
         where c.profile_id = p.id and c.connector = 'adata' and t.trigger = 'profile_created'
           and t.state not in ('quota_exhausted', 'not_configured', 'queued'));"
   ```

   Первый запрос показывает, с какого момента будут прочитаны события пароля (нет строки — 30 дней). Второй считает производителей с Draft-профилем без попытки или с попыткой `quota_exhausted`, `not_configured` или `queued` (такая ждёт повтора задания и возьмёт единицу сразу после открытия); каждый из них займёт единицу. Число должно быть **0** (аккаунт, который владелец зарегистрирует, ещё не существует). Если не 0 — не открывать, пока не решит владелец. Иначе можно только так: дождаться, чтобы с последнего события пароля этого производителя прошло больше шести минут (опрос `keycloak-events` перечитывает события на пять минут назад и сам поставил бы его попытку снова), и закрыть его попытку вручную. До выката этой версии таблиц `external_check` и `external_check_attempt` ещё нет, и второй запрос падает с «relation does not exist»: выполните его без части `and not exists (…)` — попыток ещё нет ни у одного профиля.

2. **Открыть.** Добавить в серверную `.env` строку `ADATA_MONTHLY_LIMIT=1` и пересоздать worker:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml up -d worker
   sudo docker compose -f compose.yaml -f compose.azure.yaml ps worker
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T worker node -e "console.log((process.env.ADATA_API_TOKEN ?? '').length)"
   ```

   `ps` должен показать `healthy`: неверное значение переменной останавливает worker при старте, а с ним отзыв сеансов при смене пароля и письма установки пароля. Последняя команда печатает только длину токена — она должна совпасть с известной владельцу; значение не выводится. Сразу после `ps` повторить второй запрос шага 1 — ожидается `0` — и без паузы перейти к шагу 3. Пересозданный с пределом 1 worker сам, без чьего-либо входа, перечитывает в `keycloak-events` события с `checked_at` минус пять минут и снова ставит каждую попытку в `quota_exhausted` / `not_configured`, чьё событие пароля попало в это окно.

3. **Чтение.** Владелец регистрируется с БИН, устанавливает пароль, входит и открывает `/profile`. Чтение длится до 2,5 минуты (Get Request, опрос до 120 секунд, последняя проверка). Пока состояние не конечное, не перезапускайте `worker` и не выкатывайте: рестарт во время первого запроса закрывает попытку как `unavailable` (`interrupted`), единица уже израсходована, а `unavailable` для профиля окончательно. Когда состояние конечное, до закрытия проверить журналы:

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml logs worker | grep 'adata attempt'
   t=$(sudo sed -n 's/^ADATA_API_TOKEN=//p' .env | tr -d '\r"'"'"' '); echo "длина ${#t}"; [ ${#t} -ge 20 ] && sudo docker compose -f compose.yaml -f compose.azure.yaml logs --no-color worker api | grep -cF -f <(printf '%s\n' "$t"); unset t
   ```

   Порядок важен: `docker compose logs` показывает только текущий контейнер, а шаг 4 пересоздаёт worker — после него обе проверки смотрели бы журнал контейнера, который к Adata не обращался, и были бы ложно чистыми. Ожидается строка `adata attempt <id>: received`. Вторая команда убирает из значения кавычки, `\r` и пробелы, печатает только длину (она должна совпасть с известной владельцу), при длине меньше 20 не запускается, а образец передаёт через дескриптор файла — его нет ни в списке процессов, ни в истории; ожидаемый результат — `0`. Форму токена в %-кодировке эта проверка не находит: её проверяет тест утечки задания (`apps/api/test/adata-prefill.integration.test.ts`). БИН, значения ответа и адрес Adata в журнал не пишутся.

4. **Закрыть.** После `received` (или любого конечного состояния) и проверок журнала удалить строку `ADATA_MONTHLY_LIMIT=1` из серверной `.env` — вернётся предел по умолчанию 0 — и снова выполнить `sudo docker compose -f compose.yaml -f compose.azure.yaml up -d worker` и `sudo docker compose -f compose.yaml -f compose.azure.yaml ps worker` (`healthy`). Иначе 4-го числа единица снова станет доступна и её израсходует следующий вошедший производитель с Draft-профилем без решения владельца.

5. **Проверки после чтения.**

   ```bash
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
     select period_start, used from adata_allowance;"
   sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -c "
     select t.id, o.bin, t.state, t.failure, t.requested_at, t.request_sent_at, t.completed_at
     from external_check_attempt t
     join external_check c on c.id = t.external_check_id
     join organizations o on o.id = c.organization_id
     where t.request_sent_at is not null;"
   ```

   Ожидается: `used = 1`, одна попытка с `request_sent_at`, `state = received` и БИН владельца — видно, на чей БИН ушла единица.

### Предел и периоды

Период сбрасывается 4-го числа (Asia/Almaty). При пределе 0 ни один вход и ни одно событие ничего не расходуют. Больше одного чтения за раз — только решением владельца: строка `ADATA_MONTHLY_LIMIT=<n>` (не больше 3000) в серверной `.env` и `sudo docker compose -f compose.yaml -f compose.azure.yaml up -d worker`. Попытки в `quota_exhausted` и `not_configured` ставятся снова при следующем входе, поэтому открытый предел расходуют следующие вошедшие производители с Draft-профилем; после чтения предел закрывается, как в шаге 4.

### Повтор неудачного чтения

`unavailable` для профиля окончательно, а БИН на платформе уникален: повтор — второй платный запрос по тому же БИН, только по новому явному «да» владельца. Вернуть попытку:

```sql
UPDATE external_check_attempt
SET state = 'not_configured', request_sent_at = NULL, poll_token = NULL, failure = NULL, completed_at = now()
WHERE id = '<id>' AND state = 'unavailable';
```

Следующий вход владельца ставит её снова (`requeued`); задание берёт её только в `queued` с `request_sent_at IS NULL`. В текущем периоде единица уже израсходована: откройте предел на единицу больше `used` из `adata_allowance` (например `ADATA_MONTHLY_LIMIT=2` при `used = 1`) по шагам 1–5; шаг 1 покажет `1` — эту самую попытку, других быть не должно.

### Ручное восстановление попытки

Если pg-boss исчерпал повторы задания `adata-prefill` (четыре сбоя собственной БД подряд), попытка может остаться в `queued` или `polling`, и задания для неё больше нет; вход и событие пароля такую попытку не трогают. Найти:

```sql
SELECT id, state, request_sent_at, poll_token IS NOT NULL AS has_poll_token, requested_at
FROM external_check_attempt
WHERE trigger = 'profile_created' AND state IN ('queued', 'polling')
  AND requested_at < now() - interval '15 minutes';
```

- `queued`, `request_sent_at IS NULL` — запроса не было; следующий вход поставит попытку снова:

  ```sql
  UPDATE external_check_attempt SET state = 'not_configured', completed_at = now()
  WHERE id = '<id>' AND state = 'queued' AND request_sent_at IS NULL;
  ```

- `polling` без `poll_token` — ответа нет, единица израсходована:

  ```sql
  UPDATE external_check_attempt SET state = 'unavailable', failure = 'interrupted', completed_at = now()
  WHERE id = '<id>' AND state = 'polling' AND poll_token IS NULL;
  ```

- `polling` с `poll_token` — поставить задание заново: одна проверка по сохранённому токену, без Get Request. Команда печатает только id задания:

  ```bash
  sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T worker node --input-type=module -e "
  import { PgBoss } from 'pg-boss';
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schema: process.env.PGBOSS_SCHEMA ?? 'pgboss', supervise: false, schedule: false });
  await boss.start();
  console.log(await boss.send('adata-prefill', { attemptId: '<id>' }));
  await boss.stop();"
  ```

SQL выполняется через `sudo docker compose -f compose.yaml -f compose.azure.yaml exec -T postgres psql -U imbc -d imbc -v ON_ERROR_STOP=1`.

## Временная остановка и стоимость

Ориентир при непрерывной работе — около **165 USD в месяц** за VM, диск 128 ГБ и статический публичный IP по розничным тарифам Azure. Переменные расходы, в том числе исходящий трафик и доставка почты ACS, в эту оценку не включены. Кредиты и скидки применяются согласно условиям подписки; её фактическая стоимость и остаток кредитов здесь не проверены.

Чтобы остановить среду и прекратить оплату вычислений, выполните локально:

```bash
az vm deallocate -g imbc-dev-rg -n imbc-dev
```

При состоянии `VM deallocated` вычисления не тарифицируются; диск и статический IP продолжают оплачиваться. Данные и серверная `.env` сохраняются. Остановка только гостевой ОС или контейнеров не освобождает вычислительный ресурс Azure.

Возобновить работу:

```bash
az vm start -g imbc-dev-rg -n imbc-dev
./infrastructure/azure/deploy.sh up
```

Второй шаг обновляет SSH-доступ для текущего IP, разворачивает текущий код и проверяет готовность. Для обычной остановки удаление контейнеров, Docker volumes или resource group не требуется.

## Реальная почта

Azure Email Service `imbc-dev-email`, Communication Service `imbc-dev-acs` и управляемый Azure-домен находятся в той же resource group. API и Keycloak отправляют SMTP в Mailpit; Mailpit v1.33.1 пересылает настоящие адреса через `smtp.azurecomm.net:587` с STARTTLS. Демо-адреса `.local` и другие зарезервированные тестовые домены остаются в Mailpit. Получение первого тестового письма во входящих подтверждено пользователем.

Relay-секрет хранится только на VM: `infrastructure/mailpit/.env.smtp-relay.yaml` (0600). Переменные `.env`: `MAILPIT_RELAY_CONFIG=/etc/mailpit/.env.smtp-relay.yaml`, `MAILPIT_RELAY_ALL=true`. Файл исключён из Git, Docker-контекста и загрузки исходников. Пароль принадлежит выделенному Entra-приложению `imbc-dev-smtp`; права ограничены созданным Communication Service. Секрет выдан на один год, его необходимо заменить до истечения.

У временного Azure-managed домена лимит 5 писем в минуту и 10 в час на подписку. Автоматические тесты используйте с `.local`; перед активным приглашением пользователей подключите собственный домен.

## Компоненты UI и MCP

В Codex настроен официальный MCP `shadcn`, запускаемый через `npx -y shadcn@latest mcp --cwd <repository>/apps/web`. Сервер проверен настоящими вызовами tools/list, поиска и чтения компонентов. Если MCP отсутствует в списке инструментов уже открытого чата, он загрузится при следующем запуске клиента; сервер также доступен обычным MCP-клиентам через STDIO.

Формы приложения используют shadcn/ui; видимые экраны идентификации для всех ролей собираются отдельно из React + Keycloakify + shadcn/ui в `infrastructure/keycloak/identity` и входят в образ `imbc/keycloak:dev`. Стандартные формы провайдера пользователю не показываются. Начальный вход ведёт через BFF на собственную форму IMBC; успешный выход возвращает на подтверждение `/login?logged_out=1`.

Источники: [shadcn MCP](https://ui.shadcn.com/docs/mcp), [Codex MCP](https://developers.openai.com/codex/mcp/), [ACS SMTP](https://learn.microsoft.com/en-us/azure/communication-services/quickstarts/email/send-email-smtp/smtp-authentication), [Mailpit relay](https://mailpit.axllent.org/docs/configuration/smtp-relay/).

Автоматические проверки ветки `feat/spec-v1.3-contracts` на 12.11.2026: 206 тестов API (из них 80 на отдельной PostgreSQL 18), 87 contracts и 185 web; подробности — README, раздел 14. Они не подтверждают прохождение браузерных сценариев конкретного развёртывания. Объём дальнейшей работы и критерии приёмки по ролям — в [development-roadmap.md](../development-roadmap.md).

Результаты приёмки работающего стенда: [verification-2026-11-10.md](verification-2026-11-10.md).

<a id="тестовый-администратор-с-фиксированным-кодом"></a>

## Демо-аккаунты с фиксированным кодом

На текущем dev-стенде OTP `000000` без отправки письма доступен семи аккаунтам. UI для всех ролей прямо сообщает: «Тестовый аккаунт: код 000000. Письмо не отправляется».

| Аккаунт | Ожидаемая роль в конфигурации | Источник настройки |
|---|---|---|
| `expert@imbc.local` | `expert` | `DEV_FIXED_OTP_ACCOUNTS` |
| `admin@imbc.local` | `administrator` | `DEV_FIXED_OTP_ACCOUNTS` |
| `director@imbc.local` | `director` | `DEV_FIXED_OTP_ACCOUNTS` |
| `operator@operator.local` | `operator` | `DEV_FIXED_OTP_ACCOUNTS` |
| `observer@observer.local` | `observer` | `DEV_FIXED_OTP_ACCOUNTS` |
| `manufacturer@demo.local` | `manufacturer` | `DEV_FIXED_OTP_ACCOUNTS` |
| `test-admin@imbc.local` | `administrator` | совместимый `DEV_FIXED_OTP_USER_ID` |

Пароли остаются прежними и обязательными. Начальный пароль seed-аккаунтов хранится в `KEYCLOAK_DEV_USER_PASSWORD` серверной `.env`; пароль отдельного тестового администратора — в локальном файле владельца `~/.config/imbc/test-admin-access.md` (0600), вне Git. Права ролей, принятие ответственности, сроки сеанса, лимит пяти попыток, срок кода 10 минут и пауза повторного запроса 60 секунд сохраняются. Стартовая страница после входа: оператор, наблюдатель и директор — `/dashboard` (OPR-31), SME — `/reviews`, производитель — `/profile`, администраторы — `/admin/accounts` (стартовые страницы SME и администратора — решение для демо, спецификация их не задаёт). Каталог, dashboard и профиль производителя администраторам недоступны. Администратор на `/admin/accounts` видит организации и аккаунты и выполняет действия (этап 1): создаёт организацию оператора или наблюдателя и отмечает major operator, приглашает пользователя и повторяет приглашение, блокирует и разблокирует аккаунт, меняет роль сотрудника IMBC и почту-логин производителя, задаёт ящик IMBC (ADM-01, ADM-02, ADM-03, ADM-05, GEN-05).

Исключение включается явными серверными настройками. Формат примера ниже требует подстановки настоящих UUID из `user_accounts`; email вместо UUID не подходит:

```dotenv
DEPLOYMENT_ENV=development
DEV_FIXED_OTP_ENABLED=true
DEV_FIXED_OTP_ACCOUNTS='[{"id":"<UUID expert@imbc.local>","role":"expert"},{"id":"<UUID admin@imbc.local>","role":"administrator"},{"id":"<UUID director@imbc.local>","role":"director"},{"id":"<UUID operator@operator.local>","role":"operator"},{"id":"<UUID observer@observer.local>","role":"observer"},{"id":"<UUID manufacturer@demo.local>","role":"manufacturer"}]'
DEV_FIXED_OTP_USER_ID=<UUID test-admin@imbc.local>
```

Прежнее имя роли `"role":"spectator"` с релиза contract (`0006`) отклоняется при старте: перед его выкатом пару демо-наблюдателя переписывают на `"role":"observer"`, UUID не меняется (см. [релиз contract](#релиз-contract-0006)).

По умолчанию tier — `production`, флаг выключен, `DEV_FIXED_OTP_ACCOUNTS=[]`. Список содержит объекты строго с полями `id` и `role`. Неверный JSON, недопустимые UUID/роли, повтор UUID и совпадение UUID из списка с legacy-настройкой отклоняются при старте даже при выключенном флаге. Включённый флаг требует `development` и хотя бы одну запись в списке или legacy UUID. `DEV_FIXED_OTP_USER_ID` остаётся совместимым способом разрешить отдельного администратора и не даёт исключения другим ролям. `NODE_ENV=production` означает оптимизированную сборку и не заменяет явный deployment tier.

При выдаче и проверке OTP сервер требует точное совпадение UUID и текущей роли с разрешённой парой. Выбор не зависит от email, домена `.local` или самого наличия роли: остальные аккаунты, включая новых производителей, получают случайные коды по почте. Включение `SEED_DEMO` само по себе список не заполняет и фиксированный OTP не разрешает.

Для отключения всего исключения задайте `DEV_FIXED_OTP_ENABLED=false`. Для отдельного seed-аккаунта удалите его пару из `DEV_FIXED_OTP_ACCOUNTS`; для отдельного тестового администратора очистите `DEV_FIXED_OTP_USER_ID`. Если после удаления не осталось разрешённых аккаунтов, также выключите флаг. Примените окружение пересозданием API/worker с обоими Compose-файлами или через `redeploy`. Удаление разрешения, выключение флага либо несовпадение текущей и ожидаемой роли делает уже выданный фиксированный код недействительным.

Отключение фиксированного OTP не блокирует аккаунты и не отзывает уже созданные сеансы или доверенные устройства. Для полного прекращения доступа администратор блокирует аккаунт на `/admin/accounts` (ADM-02): блокировка завершает открытые сеансы и снимает доверие к устройствам аккаунта.
