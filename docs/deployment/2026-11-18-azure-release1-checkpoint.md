# Azure dev · согласованная точка восстановления Compose Release 1

**Текущее решение: выкат закрыт.** Это инструкция для согласованного окна, не разрешение на его запуск. Последнее локально сохранённое наблюдение: публичный `imbc-dev` обслуживает Compose-проект `imbc` через Caddy, readiness 200; исходный маркер `335ef02ba5ce1436a3e184c8f20729a08a9f3707`, 11 сверенных записей 0000–0010. Активный K3s `imbc-dev` имеет собственные PostgreSQL и RustFS и 20 сверенных записей 0000–0019. Эти наблюдения не доказывают отсутствие пересечения путей записи. В сохранённой инвентаризации PostgreSQL приложения и Keycloak занимали примерно 26,1 и 13,6 МиБ; свободно было около 85,5 ГиБ. Полный размер RustFS и возможность восстановить фактическую копию пока не подтверждены.

Использовать [карточку решения](azure-release1-checkpoint.template.json). Её рабочий экземпляр, приватные журналы, ACL, архивация и контрольные суммы данных остаются в утверждённом закрытом месте. В общий отчёт — только статус, агрегаты, время, хеши артефактов и ответственные; без DSN, env, содержимого дампов и ключей объектов.

### Что подтвердил повторный осмотр

18 ноября в 08:44 UTC виртуальная машина работала, K3s был активен. Для тома Compose RustFS под `/data` измерено 266 240 байт на диске и 31 965 байт видимого объёма; на файловой системе оставалось 87 538 МиБ. Доступны `pg_dump` 18.6 и GNU tar 1.35. Объём замерен на работающем томе для планирования, без копирования и без проверки полноты объектов. Размер старых локальных образов и остальных частей комплекта измеряется отдельно.

Повторный SSH с закреплённым ключом хоста завершился по таймауту; текущий исходящий IPv4 отсутствует в единственном разрешённом префиксе правила SSH. В `imbc-dev-rg` нет Storage Account или подключённого диска вне OS disk. Повтор в 10:11 UTC сохранил тот же результат; сайт, readiness и OIDC — HTTP 200. Правила сети не менялись. Для вывоза комплекта нужен авторизованный SSH-оператор и зашифрованное место вне VM либо предоставленный IMBC закрытый канал хранения. Run Command применяется только к узкому осмотру без содержимого копии, ключей и конфигурации.

После завершения [локальной регрессии Release 1](../handoff/2026-11-18-release1-regression.md)
в 13:57 UTC VM была запущена; сайт, readiness и discovery OIDC снова дали
HTTP 200, SSH с закреплённым ключом хоста снова завершился по таймауту.
Проверка точного `18f2d30` с синтетическими настройками: штатная пара
`compose.yaml` и `compose.azure.yaml` прошла `config --quiet` со всеми
профилями, guard обновления — 29/29 офлайн, настройки realm — 14/14 офлайн,
синтаксис `vm-deploy.sh` проверен. Сервер, правила сети и данные не менялись.

Позднее админ-канал подтвердили временным правилом NSG одного IPv4 `/32` и
закреплённым ключом хоста. Пробный SSH с `sudo -n` и
[передача тестового шифротекста с VM](/private/tmp/imbc-azure-gpg-transport-rvn6g4lo/transport-receipt.json)
прошли. Правило удалено, прежние правила функционально идентичны. На VM
для теста был только публичный ключ; закрытый ключ хранится вне VM.
[Архитектурная записка](2026-11-18-architecture-dev-production.md)
фиксирует выбор закрытого канала без новых Azure-ресурсов. Сервисы не
останавливали, данные и настройки приложения не копировали.
Повторное наблюдение в 17:45 UTC подтвердило активный K3s, `pg_dump` 18.6,
GNU tar 1.35, 266 240 байт выделенного объёма Compose RustFS и 87 534 МиБ
свободного места. Публичные маршруты сайта, readiness и OIDC отвечали 200.

Повторить осмотр с авторизованной машины можно по [скрипту наблюдения](../../infrastructure/azure/observe-release1-checkpoint.sh):

```bash
az vm run-command invoke -g imbc-dev-rg -n imbc-dev --command-id RunShellScript \
  --scripts @infrastructure/azure/observe-release1-checkpoint.sh \
  --only-show-errors --query 'value[].message' -o json
```

## 1. До окна: закрепить границу и назначить владельцев

[Осмотр границ работающих контуров](../../infrastructure/azure/observe-release1-runtime-boundaries.sh)
запускается на `imbc-dev` тем же Azure Run Command с другим путём `--scripts`.
Он проверяет служащий маркер Compose и привязку к локальным томам,
сверяет PVC PostgreSQL и RustFS в `imbc-dev` с привязанными PV и проверяет
раздельность наблюдаемых каталогов. Значения конфигурации, данные и
секреты в ответ не попадают. Хеши привязок помогают повторить осмотр,
но не заменяют закрытый журнал точных ID и путей из пункта 3.
Флаги `cutoverAuthorized=false` и `pointInTime=false` фиксируют границу осмотра.

До окна разрешено убедиться, что закрытый канал принимает реальные данные
стенда без их вывода в журнал. В этой проверке Azure dev последовательно
выгрузил `imbc` и `keycloak` и список ролей без паролей. Компоненты
зашифрованы на VM открытым ключом, проверены получателем, а PostgreSQL 18
прочитал оба custom-архива до конца без соединения с БД или исполнения SQL.
Временное правило SSH удалено, изначальные правила сверены. Это онлайн-снимки
отдельных баз: writers и K3s продолжали работать, RustFS не захватывался.
Эти снимки нельзя использовать как точку отката, даже если они отдельно
успешно восстановятся.

1. Назначить ответственных за Compose, K3s, резервное хранение и решение о восстановлении. Согласовать окно, остановку/возврат обоих контуров, время проверки восстановления и предельное время отката. Проверить разрешённый админ-канал и путь передачи **бинарного зашифрованного** комплекта в закрытое хранилище. [Проверка SSH и зашифрованной передачи](2026-11-18-architecture-dev-production.md) выполнена на синтетическом файле; реальный комплект предстоит получить в окне. Вывод Run Command, Slack и Git не являются каналом перемещения копии.
2. Работать только на подтверждённой VM `imbc-dev` в `imbc-dev-rg`, с Linux boot ID и Docker через `unix:///run/docker.sock`. Живой каталог `/home/imbc/imbc-platform`; исходники R1 — отдельный сверенный staged архив. В Compose использовать **оба** `compose.yaml` и `compose.azure.yaml`, `--project-name imbc` и действующую серверную конфигурацию, без `compose.dev.yaml`. Проверять конфигурацию `config --quiet`; метаданные процессов и томов получать только узкими format-запросами.
3. До остановки записать точные full IDs/содержимое образа (не тег) API, worker, PostgreSQL, Keycloak, RustFS, Caddy и служебных работ; сохранить старые исходники, их фактический хеш, bind mounts/оверрайды и рестарт-политики. Маркер SHA сам по себе не описывает старые файлы, оставшиеся после `rsync`. Связать PostgreSQL system ID, volume/mount, приложения `imbc` и его PgBoss schemas, базу Keycloak `keycloak` в том же кластере, и точный RustFS volume `/data`, bucket bindings для private / legacy / exports. Фактические имена проверять, не подменять значениями по умолчанию. Для K3s отдельно записать control plane/namespace/controller/PVC/volume identities, журнал и пути к данным; сверить непересечение физических источников.
4. Подтвердить ёмкость независимо для захвата и восстановления: замерить полный набор томов RustFS, обе базы и старые образы, свободное место и inode на **своём** целевом FS, запас для распаковки и испытания. Выделить ограниченное по правам зашифрованное место, переживающее потерю диска VM; проверить чтение/расшифрование оператором восстановления. Ничего не размещать на PVC K3s или в serving volumes. При неизвестном размере, полном томе или непроверенном получателе — стоп.

## 2. Окно: закрыть запись и получить точный checkpoint

1. Запретить новые запуски deploy/CI, timers/cron, мигратора, очередей, seed, realm sync, `file-cutover`, `buckets`/`rustfs-perms` и ручных средств записи. На время захвата удерживать штатный `/run/imbc-deploy.lock` (тот же `flock`); перед будущим запуском `vm-deploy.sh` передать ему lock, сохранив внешние барьеры. Закрыть публичный и внутренний доступ **на запись**: Caddy/nginx в maintenance, API/BFF/Keycloak/OIDC admin и прямые PG/RustFS клиенты, обработчики файлов и ещё действующие upload URLs, внешние callbacks и провайдеры. Инвентаризация и нулевой счётчик сессий не закрывают вход сами. Не удалять старые контейнеры или тома.
2. Владелец K3s выполняет свой согласованный порядок остановки и блокирует рестарты контроллеров, агентов и оставшихся runtime tasks. При активном K3s/RKE2 точный guard `6d60e6c` отказывает (`other_runtime_cohort_requires_controlled_cutover`) **до** обновления. Отдельные namespace/volume и отсутствие Ingress не разрешают обход. Если нельзя согласовать остановку K3s, оставьте стек нетронутым до принятого отдельного механизма доказуемой непрерывной изоляции. Не останавливать K3s без его владельца; не удалять PVC, cluster manifests или node data.
3. На VM запустить **сверенный** guard из staged архива: `sudo python3 "$STAGE/infrastructure/azure/check-file-deploy-state.py" --host-quiescent capture`. Нужна строка `IMBC_HOST_QUIESCENCE=observed scope=kubernetes_runtime_only`, связанная в журнале с VM, boot ID, локальным engine и хешем скрипта/архива. `systemctl inactive` не исключает оставшиеся pod/CRI shims. Наблюдение одноразовое: повторить `prepare`, `reconcile`, `final`, `postflight` в соответствующих фазах и заново при изменении boot/runtime, контейнера, mount, edge или автоматики. Это проверка Kubernetes runtime, а не письменный допуск к PostgreSQL/RustFS.
4. По точным ID штатно прекратить Compose API/worker и Keycloak, остановить все остальные writers. У старых API и worker наблюдать `exited`, `Pid=0`, `Running=false`, `Restarting=false`, `RestartPolicy=no`. Записать исходные политики для восстановления. Проверить локальный PostgreSQL после закрепления ID по [штатному запросу guard](#источники): `clients=0`, `prepared=0` в `imbc` и `keycloak`; отдельно сверить, что нет стороннего администратора/импортёра или логического подписчика в инвентаризации. PostgreSQL оставить доступным только авторизованному локальному захвату. Дождаться прекращения/закрытия всех S3 writes и остановить RustFS; сверить тот же ID, volume и отсутствие записывающего процесса, включая helper-контейнеры. С этого момента зафиксировать `T0` и сохранять барьеры до принятия решения. Срыв барьера — признать комплект несогласованным, повторить с новым checkpoint ID.

## 3. Что именно положить в комплект `T0`

- `app.dump` и `keycloak.dump` — PostgreSQL 18 custom dump со схемой, владельцами/ACL, extensions, Drizzle и PgBoss. `globals.sql` — роли и membership через `pg_dumpall --globals-only --no-role-passwords`; штатные пароли ролей восстанавливают из **того же** запечатанного конфигурационного комплекта, без аргументов/логов с секретами. Нестандартный tablespace или replication subscription требует отдельного проверенного плана. Отдельный realm export не восстанавливает IdP и не заменяет дамп его базы.
- `rustfs.tar` — холодная копия **всего** подтверждённого data volume с hidden metadata, владельцами, режимами, ACL/xattrs и данными private / legacy / exports, включая версии и delete markers, если они есть. Для нескольких data mount или внешнего backend остановиться до утверждённой инструкции для их совместной копии. Не использовать `s3 sync` как единственную копию и не приравнивать ETag к SHA-256. Закрытый S3/DB census снять после закрытия входных writers и завершения начатых операций, непосредственно перед остановкой RustFS. Учесть внутренние lifecycle/GC и незавершённые multipart; если между census и холодной копией возможны необъяснённые изменения, не принимать точку без согласованного метода сравнения.
- Старые source/config/bind mounts и immutable images (доступность по digest либо приватные image archives); серверные `.env` и relay/config — отдельные запечатанные части с тем же ID. Если фактически используются внешние ключи шифрования или другие внешние зависимости восстановления — проверить их доступ владельцу восстановления. Зафиксировать Caddy config/TLS volumes, если их меняют в этом окне; Mailpit хранит коды/ссылки и может сохраняться отдельно только по решению владельца. Valkey в Compose настроен без AOF/snapshots, не является частью точки бизнес-данных; при восстановлении с пустым кешем подтвердить политику сессий/лимитов. Не делать откат диска VM ради Compose: на этом диске живёт другой контур K3s.

Пример ручного захвата **только после допуска**, из root shell на VM (`set -Eeuo pipefail`, `umask 077`, никакого `set -x`). `$SECURE_DIR` — новый закрытый каталог на проверенном зашифрованном FS; `$COMPOSE_PG_ID`, `$COMPOSE_RUSTFS_ID` и `$RUSTFS_VOLUME` — закреплённые идентификаторы; `$TAR_HELPER_IMAGE` — локально доступный доверенный образ по digest с GNU tar. Каждый `.part` становится готовым именем только после успешного завершения команды.

```bash
set +x
set -Eeuo pipefail
umask 077
set -o noclobber
D=(docker --host unix:///run/docker.sock)
: "${COMPOSE_PG_ID:?}" "${COMPOSE_RUSTFS_ID:?}" "${RUSTFS_VOLUME:?}" "${SECURE_DIR:?}" "${TAR_HELPER_IMAGE:?}"
[[ -d "$SECURE_DIR" && ! -L "$SECURE_DIR" ]]
[[ "$COMPOSE_PG_ID" =~ ^[[:xdigit:]]{64}$ && "$COMPOSE_RUSTFS_ID" =~ ^[[:xdigit:]]{64}$ ]]
[[ "$TAR_HELPER_IMAGE" =~ @sha256:[[:xdigit:]]{64}$ ]]
for artifact in app.dump keycloak.dump globals.sql rustfs.tar; do
  [[ ! -e "$SECURE_DIR/$artifact" && ! -L "$SECURE_DIR/$artifact" ]]
  [[ ! -e "$SECURE_DIR/$artifact.part" && ! -L "$SECURE_DIR/$artifact.part" ]]
done
state='{{.State.Running}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}'
[[ "$("${D[@]}" inspect --type container --format "$state" "$COMPOSE_PG_ID")" == 'true|imbc|postgres' ]]
[[ "$("${D[@]}" inspect --type container --format "$state" "$COMPOSE_RUSTFS_ID")" == 'false|imbc|rustfs' ]]
mount='{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "volume")}}{{println .Name}}{{end}}{{end}}'
[[ "$("${D[@]}" inspect --type container --format "$mount" "$COMPOSE_RUSTFS_ID")" == "$RUSTFS_VOLUME" ]]
[[ "$("${D[@]}" volume inspect --format '{{.Driver}}' "$RUSTFS_VOLUME")" == local ]]
pg_checkpoint() {
  "${D[@]}" exec -i "${COMPOSE_PG_ID:?}" sh -ceu '
    unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGPASSFILE
    export PGPASSWORD="$POSTGRES_PASSWORD"
    tool=$1; shift
    exec "$tool" --host /var/run/postgresql --port 5432 --username "$POSTGRES_USER" --no-password "$@"
  ' sh "$@"
}
pg_checkpoint pg_dump --format=custom --dbname=imbc </dev/null >"${SECURE_DIR:?}/app.dump.part"
mv -- "$SECURE_DIR/app.dump.part" "$SECURE_DIR/app.dump"
pg_checkpoint pg_dump --format=custom --dbname=keycloak </dev/null >"$SECURE_DIR/keycloak.dump.part"
mv -- "$SECURE_DIR/keycloak.dump.part" "$SECURE_DIR/keycloak.dump"
pg_checkpoint pg_dumpall --globals-only --no-role-passwords </dev/null >"$SECURE_DIR/globals.sql.part"
mv -- "$SECURE_DIR/globals.sql.part" "$SECURE_DIR/globals.sql"
"${D[@]}" run --rm --pull=never --network none --read-only --entrypoint tar \
  --mount "type=volume,source=${RUSTFS_VOLUME:?},target=/checkpoint-source,readonly,volume-nocopy" "${TAR_HELPER_IMAGE:?}" \
  --numeric-owner --acls --xattrs --xattrs-include='*' --sparse -C /checkpoint-source -cpf - . >"$SECURE_DIR/rustfs.tar.part"
mv -- "$SECURE_DIR/rustfs.tar.part" "$SECURE_DIR/rustfs.tar"
```

Сформировать внутренний манифест `{checkpoint_id,T0,component,bytes,SHA-256}` для каждого файла, плюс привязки источников и снимок счётчиков. Не смешивать компоненты разных checkpoint IDs. Запечатать комплект, передать по разрешённому каналу, повторно сверить bytes/SHA-256 после передачи; запись на тот же OS-диск без независимой копии не является годным checkpoint. Проверить наблюдения по writers и guard после захвата.

## 4. Испытание восстановления и решение

1. Восстановить **этот** комплект в новый независимый PostgreSQL 18 cluster / RustFS volume и приватную сеть без публичных портов и egress. Проверить новые IDs и явное отсутствие ссылок на живые тома или K3s. Создать отдельный пустой том и запустить исходный PostgreSQL 18 image digest в самостоятельном контейнере с `POSTGRES_DB=postgres`, без Compose init mount и любых скриптов подготовки платформы. Зафиксировать имя начальной роли источника (`pg_roles.oid = 10`) при захвате и использовать **то же имя начальной роли** для `POSTGRES_USER` новой цели. До restore проверить OID 10, отсутствие обеих баз `imbc`/`keycloak` и всех прочих ролей из globals. Если условия нарушены, заменить только изолированную цель. Имя совпадает, system ID нового кластера должен отличаться. PostgreSQL 18 сохраняет `GRANTED BY` для членства в ролях; новый кластер с другим начальным администратором может отказать в воспроизведении прав, выданных от исходного grantor.

   Оставить `globals.sql` неизменным. [Вспомогательный скрипт](../../infrastructure/azure/derive-checkpoint-globals.py) для стандартного простого имени исключает только одну `CREATE ROLE` для уже созданной начальной роли; он сверяет наличие соответствующего `ALTER ROLE … WITH SUPERUSER` и сохраняет все остальные байты, включая `GRANTED BY` и опции членства. При отказе скрипта остановить восстановление для проверки дампа. Записать хеши исходного `globals.sql` и отдельного `globals.restore.sql` в закрытый журнал.

   ```bash
   python3 infrastructure/azure/derive-checkpoint-globals.py --source-bootstrap "$SOURCE_BOOTSTRAP" \
     "$SECURE_DIR/globals.sql" "$SECURE_DIR/globals.restore.sql"
   ```

   Выполнять применение globals, восстановление паролей из запечатанного комплекта и `pg_restore` только через один закреплённый локальный путь. Начальная роль новой цели получает исходный пароль из запечатанной конфигурации при запуске; файл повторной установки задаёт пароли остальных ролей. `$SOURCE_PG_ID` и `$SOURCE_PG_SYSTEM_ID` уже получены от живого источника; `$RESTORE_PG_ID` и `$RESTORE_PG_SYSTEM_ID` сверены для пустой цели. Пример из отдельной Bash-сессии с `set -Eeuo pipefail`, без трассировки:

   ```bash
   restore_pg() {
     [[ "$#" == 1 ]] || return 1
     local phase=$1
     [[ "$phase" == sql || "$phase" == dump ]] || return 1
     [[ "$RESTORE_PG_ID" =~ ^[[:xdigit:]]{64}$ && "$SOURCE_PG_ID" =~ ^[[:xdigit:]]{64}$ && "$RESTORE_PG_ID" != "$SOURCE_PG_ID" ]] || return 1
     [[ "$RESTORE_PG_SYSTEM_ID" =~ ^[0-9]+$ && "$SOURCE_PG_SYSTEM_ID" =~ ^[0-9]+$ && "$RESTORE_PG_SYSTEM_ID" != "$SOURCE_PG_SYSTEM_ID" ]] || return 1
     docker --host unix:///run/docker.sock exec -i "$RESTORE_PG_ID" sh -ceu '
       expected=$1; bootstrap=$2; phase=$3
       unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGPASSFILE
       [ "$POSTGRES_USER" = "$bootstrap" ] && [ "$POSTGRES_DB" = postgres ] || exit 1
       export PGPASSWORD="$POSTGRES_PASSWORD"
       actual=$(psql -X -qAt --set=ON_ERROR_STOP=1 --host /var/run/postgresql --port 5432 \
         --username "$bootstrap" --no-password --dbname=postgres \
         --command="SELECT system_identifier::text FROM pg_control_system()" </dev/null)
       [ "$actual" = "$expected" ] || exit 1
       case "$phase" in
         sql) exec psql -X --set=ON_ERROR_STOP=1 --host /var/run/postgresql --port 5432 \
           --username "$bootstrap" --no-password --dbname=postgres ;;
         dump) exec pg_restore --exit-on-error --create --host /var/run/postgresql --port 5432 \
           --username "$bootstrap" --no-password --dbname=postgres ;;
         *) exit 1 ;;
       esac
     ' sh "$RESTORE_PG_SYSTEM_ID" "$SOURCE_BOOTSTRAP" "$phase"
   }
   restore_pg sql <"$SECURE_DIR/globals.restore.sql"
   # Здесь применить утверждённый закрытый файл установки паролей через тот же restore_pg sql.
   restore_pg dump <"$SECURE_DIR/app.dump"
   restore_pg dump <"$SECURE_DIR/keycloak.dump"
   ```

   Не применять `--no-owner`, `--no-acl` или `--clean` на живой цели. Сверить владельцев, ACL и grantor/опции членства, 11 хешей/`created_at` 0000–0010 и бизнес-данные. `pg_restore --list` недостаточно.
2. В пустой независимый RustFS volume восстановить проверенный tar, сохранив numeric owner/ACL/xattrs; запустить **прежний** RustFS image digest без привязки к старому volume. Сравнить файловый/объектный census, bucket policy и метаданные версий. Сверить реестр старых файлов с длиной и SHA-256 фактических байтов для private/legacy/export; предпочтительно по всем объектам со статусом доступного. Если объём требует выборки — сохранить отбор, покрытие и диагностику несверенных объектов; неизвестные/пропавшие обслуживаемые файлы — стоп. Хранить детальные ключи и сверку внутри закрытого отчёта. Независимо сверить роли/ACL приложения, бизнес-счётчики, архивацию PgBoss, IdP realm/клиент/redirects и выбранные агрегаты пользователей, anonymous S3 denial и проверку закрытого локального маршрута. Не пускать внешнюю почту (только `.local` в Mailpit), не включать callbacks, seed, migrator, realm sync или внешних провайдеров на восстановленной копии. При поднятии старого IdP дать ему восстановленную БД и не подменять её fresh import.
3. Записать `restore_pass`, SHA комплекта, результат и длительность (реальное время восстановления), ожидаемый RPO `T0`, тест старой сборки на восстановленной паре PostgreSQL/Keycloak/RustFS. Без воспроизведённого восстановления фактического комплекта, доступного оператора K3s, подтверждённой недоступности сторонних writers, совпадения полной цепочки и проверки допустимых потерь — **не начинать DDL**. Синтетическая репетиция 0010→0043 показала путь миграций, но не проверила эти реальные данные и IdP.
4. Только после допуска — штатные `prepare` / `reconcile` / `final` 0032–0033, затем принятый Compose R1 0040/0043 и реальный postflight до открытия трафика. На 0010 обычный guard указывает `controlled_file_cutover_required`; host-only квитанция не заменяет штатный допуск. До открытия подтвердить exact journal, работоспособность API/worker/Keycloak, приватность файлов, IMBC login и права, маршруты Caddy. Восстановление K3s/его здоровья и автоматик — отдельно его владельцем, после обязательных проверок закрытого окна Compose.

**Откат.** До любых изменений, только если подтверждены старый журнал 0010, прежние роли/очереди/IdP/объекты, неизменность маршрутов и отсутствие частичного обновления — вернуть прежние процессы/политики по закреплённым ID. После `prepare`, зафиксированной 0011/0033/0040 или неизвестного результата держать старых writers и трафик выключенными: либо подтверждённое исправление вперёд, либо согласованное переключение **всех трёх компонентов** на восстановленный `T0` со старой сборкой. Переключение тегов не возвращает удалённые таблицы, grants, очередь и объекты. Повреждённые/новые тома оставить для разбора. Если запись уже возобновлялась, сначала отдельно решить судьбу изменений после `T0` с владельцем; при неполном комплекте или неподтверждённом восстановлении сохранить maintenance.

## 5. Потеря связи с рабочей машиной

Сервер держит окно: один отдельный процесс обслуживается systemd,
имеет предельное время работы, закрытый журнал на VM и не привязан к
SSH-сессии. Повторное подключение читает состояние того же процесса, а
не запускает его снова. В read-only репетиции отдельный процесс на
`imbc-dev` проверил маркер Compose и состояние K3s уже после завершения
команды запуска; второй процесс systemd остановил по лимиту. Репетиция
не использовала код остановки сервисов, захвата или миграции.
[Квитанция репетиции](/private/tmp/imbc-r1-azure-control-rehearsal-GPYBEm/proof.json)
также сверяет с Git все 11 упорядоченных пар SHA и времени миграций до
`0010` с исходным `335ef02` и Release 1 `18f2d30`. Наблюдались
`scan_state` и `scanned_at`, отсутствовали таблица перехода,
`storage_verified_at` и `rejection_reason` (последний появляется в
`0012`), подготовленных транзакций для двух баз было ноль.
Это наблюдение до окна, без подтверждения остановки записи.

Перед запуском отдельно доказать, что блокирующие запись настройки
переживают завершение процесса и перезапуск VM. Ведущий процесс держит
штатный `/run/imbc-deploy.lock` до штатной передачи контролируемому
деплою. Блокировка освобождается при завершении процесса; она сама по
себе не хранит состояние окна и не удерживает запись закрытой.
В закрытом серверном журнале фиксировать момент закрытия записи, исходные
идентификаторы, SHA зашифрованного комплекта и результат восстановления.
**Перед первой командой, способной изменить схему или состояние файлового
перехода**, сохранить отдельную необратимую отметку начала: атомарно и с
записью файла и его каталога на диск. Истёкший таймер её не снимает.

| Что наблюдает оператор после восстановления связи | Действие |
| --- | --- |
| Тот же серверный процесс ещё идёт | Прочитать текущий шаг и срок. Не запускать параллельную команду. |
| Процесс остановлен до первой изменяющей команды, отметки нет, исходные контейнеры, тома, настройки барьера и точные 11 строк журнала повторно подтверждены | Владелец окна может вернуть старую сборку через согласованный порядок и smoke. Одного совпадения журнала недостаточно. |
| Есть отметка начала миграции, отличается форма схемы, изменился контур либо какой-то факт недоступен | Оставить запись закрытой. Владелец окна решает, продолжить с сохранённого шага или выполнить проверенное восстановление; старые writers не включаются автоматически. |

Истечение времени не разрешает развернуть второй процесс, вернуть
трафик или запустить старые контейнеры. Если подтверждённые данные
появились уже после открытия новой версии, откат требует отдельного
решения о сохранении этих записей.

## Источники

См. [порядок развёртывания Azure dev](azure-dev.md), [результаты локальной приёмки первого релиза](../handoff/2026-11-18-release1-regression.md) и `docs/deployment/2026-11-18-azure-compose-quiescence.md` в точном кандидате `6d60e6c` (guard и штатный SQL). Локальные результаты: [проверка двух контуров](/private/tmp/imbc-r1-azure-dev-cutover-plan-20261118-01/README.ru.md) и [репетиция 0010→0043](/private/tmp/imbc-r1-azure0010-rehearsal-20261118-01/proof/README.md).

[Результат репетиции двух PostgreSQL 18 баз и RustFS](2026-11-18-azure-release1-recovery-rehearsal.md) сохранён с контрольными суммами. Она прошла на вымышленных данных; checkpoint с реальными данными, фактическое восстановление и окно обновления на Azure остаются впереди.
