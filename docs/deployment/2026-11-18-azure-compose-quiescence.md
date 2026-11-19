# Azure dev: проверка окна для Compose на хосте с K3s

Публичную поставку обслуживает Compose-проект `imbc`. Наблюдение 18 ноября показало отдельный Kubernetes namespace: его API и worker используют собственные PostgreSQL и RustFS, а журнал базы совпадает с принятым префиксом до 0019. У публичного Compose исходная граница — 0010. Эти факты помогают выбрать целевой сервис, но не доказывают, что какой-либо CronJob, замещающий pod, прямой клиент, общий endpoint или провайдер не сможет писать в Compose на протяжении всего окна. При активном K3s/RKE2 guard по-прежнему отклоняет выкат. Условного исключения, основанного на именах, хешах миграций или пропуске проверки, нет.

Выбрать окно допустимо, только когда владелец K3s отдельно согласовал поддерживаемую остановку и восстановление его режима управления. Если такое окно нельзя получить, оставить Compose без изменений. Для сохранения работающего K3s нужен отдельный принятый механизм, который обеспечивает изоляцию в течение всей операции: закрывает Compose PG/хранилище от всех K3s клиентов, фиксирует доверенные входы записи, проверяет сетевые правила и restart authorities, обнаруживает изменения и повторно связывает текущий runtime с исходными physical stores на фазах перехода. Одной пассивной инвентаризации для этого недостаточно.

## Метаданные, которые проверяются до окна

Выполнять на Linux-хосте VM через разрешённый административный канал, из сверенного staged архива Release 1. Хранить результаты в закрытом журнале, наружу выводить только контрольные результаты. Переменные `STAGE` и `APP` — проверенные абсолютные пути к принятому архиву и живому Compose соответственно.

```bash
sudo systemctl show k3s.service k3s-agent.service rke2-server.service rke2-agent.service \
  -p LoadState -p ActiveState -p SubState -p MainPID -p UnitFileState
sudo cat /proc/sys/kernel/random/boot_id
sudo ss -H -ltnp '( sport = :80 or sport = :443 )'
sudo docker --host unix:///run/docker.sock ps -a --no-trunc --filter label=com.docker.compose.project=imbc \
  --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Image}} {{.Status}} {{.Ports}}'
sudo docker --host unix:///run/docker.sock compose --project-directory "$APP" --env-file "$APP/.env" \
  -f "$STAGE/compose.yaml" -f "$STAGE/compose.azure.yaml" config --quiet
```

Сопоставить 80/443 с точным Compose Caddy и отдельно проверить все внутренние записи и внешние callbacks: локальный nginx, BFF/Keycloak и прямые пути к БД или RustFS. Закрепить VM/boot ID, точные ID и исходные image IDs API/worker/Keycloak/Postgres/RustFS, source SHA, сеть, каждый backup endpoint, mount/PVC UID и app DB/PgBoss namespace. Проверить, что будущий профиль `file-cutover` нацелен на тот же Compose Postgres и RustFS с теми же бакетами. Пароли, полный Docker inspect/config, содержимое env, имена объектов и данные не печатать. Смена зависимости, VM boot или целевого volume обнуляет наблюдение.

## Допуск к резервной копии и к файловым фазам

1. Вместе с владельцами закрыть запись в Compose (включая IdP и объекты), закончить или отдельно учесть callbacks и фоновые запросы, отключить запускающие автоматики обоих стеков, до начала подтверждённого перехода не добавлять новых клиентов. По согласованному K3s регламенту приостановить управляющий процесс и все оставшиеся runtime-задачи. Не удалять PVC, mounted objects, cluster manifests или Docker volumes. После штатной остановки `systemctl` может показывать inactive при ещё живых pod; это не допуск.
2. Снова выполнить `systemctl show`. Без изменения инфраструктуры проверить отсутствие процесса и остаточных pod через подготовленный host-only режим:
   ```bash
   sudo python3 "$STAGE/infrastructure/azure/check-file-deploy-state.py" --host-quiescent capture
   ```
   Результат `IMBC_HOST_QUIESCENCE=observed scope=kubernetes_runtime_only` содержит фазу, время UTC, boot ID Linux, ID локального Docker и хеш скрипта. Guard и скрипт выката закрепляют `unix:///run/docker.sock`, игнорируя выбранный пользователем Docker context. На том же хосте guard сверяет PID namespace, процесс штатного `docker.service` и его UNIX listener до и после наблюдения. Остаточный Kubernetes cgroup/CRI shim, неизвестный namespace, недоступная инвентаризация или сменившийся Docker runtime — отказ. Результат не подтверждает отсутствие посторонних Compose writers, состояние PostgreSQL, доступность резервной копии или отсутствие будущего рестарта. В закрытом журнале связать полученную строку с VM resource ID и SHA staged архива, проверить наблюдение непосредственно перед действием и заново запускать с фазами `prepare`, `reconcile`, `final` и `postflight`. Нестандартный runtime и неучтённая автоматика требуют отдельной остановки и проверки.
3. После подтверждённой остановки снять состояния для захваченных старых **Compose** API и worker по их полным ID, проверив проект, роль и image ID. Они должны оставаться `Status=exited`, `Pid=0`, `Running=false`, `Restarting=false`, `RestartPolicy=no`; старые ID не удалять. Проверить приложения и Keycloak на том же Compose PG с нулём других клиентских сессий и подготовленных транзакций. Для этого только после сверки полного локального идентификатора PG контейнера:
   ```bash
   sudo docker --host unix:///run/docker.sock exec -i "$VERIFIED_COMPOSE_PG_ID" sh -ceu '
     unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGTARGETSESSIONATTRS PGPASSFILE
     export PGPASSWORD="$POSTGRES_PASSWORD"
     exec psql -X -qAt -v ON_ERROR_STOP=1 --no-password --host /var/run/postgresql --port 5432 \
       --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"
   ' <<'SQL'
   BEGIN READ ONLY;
   SET LOCAL statement_timeout='5s';
   SELECT 'clients', count(*) FROM pg_stat_activity
     WHERE pid<>pg_backend_pid() AND backend_type='client backend' AND datname IN (current_database(), 'keycloak');
   SELECT 'prepared', count(*) FROM pg_prepared_xacts WHERE database IN (current_database(), 'keycloak');
   ROLLBACK;
   SQL
   ```
   Здесь `keycloak` — имя базы из штатного Compose; если установленный IdP использует другую, сначала подтвердить его фактическую привязку и область проверки. Нулевые counts не заменяют настоящий сетевой/операторский запрет на новые подключения. Отдельно проверить отсутствие писателя в object store и недоверенного входа, включая связи из других проектов или хоста.
4. После этой точки собрать согласованный комплект **обеих** БД Compose, ролей/прав, RustFS private/legacy/export и состояния старых образов, конфигурации и IdP. Проверить восстановление копии в независимые закрытые цели, journal 0010, выборочные точные байты и соответствие bucket metadata реестру версий. Журналы могут содержать чувствительное и остаются на закрытом сервере; весь диск VM нельзя откатывать как Compose-only backup, потому что на нём есть K3s. Локальная репетиция на вымышленных данных — проверка метода, а не реальной резервной копии.
5. Дальше выполнять [переход 0032/0033](2026-11-16-no-scan-cutover.md) и [штатный выкат 0040/0043](2026-11-18-azure-catalog-cutover.md). На 0010 обычный release guard должен продолжать отказывать по `controlled_file_cutover_required`; host-only сигнал его не заменяет. Сверять физический scope DB/objects и оба старых ID перед каждой owner фазой: контейнер с инструментом не является универсальным подтверждением scope. Не открывать трафик до штатного postflight. После 0011/0033/0040 или неизвестного результата старый тег не восстанавливает схему и объекты; нужен проверенный согласованный restore либо исправление новой версии вперёд.

После запуска штатная синхронизация настроек Keycloak использует тот же локальный сокет. До первого вызова администрирования она сверяет полный идентификатор, активный контейнер и метки сервиса `imbc/keycloak`; настройки Docker-контекста пользователя приложения не учитываются.

Перед попыткой обслуживания составить короткое решение «переходим/отказываем» с указанием окна, проверенной копии, финального времени восстановления, ответственных и фактов, подтверждённых на целевом хосте. В этом регламенте команды только наблюдают; никаких переключений на Azure для его подготовки не выполнялось.
