# Передача Release 2 в Argo CD с ручной синхронизацией

[Генератор](../../infrastructure/kubernetes/scripts/prepare-manual-argo-handoff.py)
готовит файлы для ревью владельцами IMBC. Он читает локальные Git-объекты и
квитанции, не подключается к GitLab, реестру, Kubernetes или Argo CD. Команда
не устанавливает проект, не синхронизирует приложение и не выдаёт допуск
к production.

## Что входит в приложение

В утверждённом GitOps-репозитории должен быть отдельный, плоский каталог
`releases/imbc/production/<release-id>/manifests`. Только обычные `*.json`
файлы, по одному уже отрендеренному Kubernetes ресурсу на файл. Нет вложенных
каталогов, ссылок, Kustomize, Helm, Jsonnet или генерации манифестов из внешних
источников. Файлы берутся по точному полному коммиту GitOps и проверяются
независимо от рабочей копии. Исходный Git SHA приложения берётся из
квитанции образов; он может отличаться от SHA GitOps. Ссылки на preview,
ветки, имена тегов и неопределённые alias назначения не принимаются.

| Кто управляет | Объекты и обязанности |
| --- | --- |
| Ручной Argo AppProject | Только namespace `imbc-production`: Deployment API, worker, web и отдельного STR BFF с renderer; private ClusterIP Services; именные NetworkPolicy, PDB, ServiceAccount `imbc-workload` без выдачи токена и ConfigMap `imbc-config` без секретов. В режиме `bundled-keycloak` добавляются Keycloak Deployment и private Service, с внешним PostgreSQL. При `external-realm` отдельный владелец подтверждает существующую identity realm. |
| Владелец платформы | Namespace, регистрация точного Kubernetes endpoint в Argo, AppProject-scoped repository/cluster credentials, bootstrap/RBAC, выдача/ротация секретов из Vault/OpenBao, ExternalSecrets/SecretStores/CRD, внешний PostgreSQL, Valkey и S3, ACL, логирование, мониторинг, TLS/DNS и ingress/edge. Подтверждает, что остальные политики сети не ослабляют изоляцию STR. |
| Владелец миграции и восстановления | Точный журнал и отдельный миграционный допуск, остановка writers при необходимости, matched backup/restore и cutover. Kubernetes Job миграции и Compose Docker file-cutover не входят в AppProject и не заменяются Argo hooks. Версия старта приложения и журнал должны совпасть перед ручным sync. |

Workload ссылается на утверждённый registry path и immutable manifest digest
по каждой роли, включая общую сборку API/worker и отдельный renderer.
Указана целевая архитектура нод. У STR BFF и рендера есть отдельный под,
в котором рендер запускается штатным launcher и ссылается на точный
Localhost seccomp профиль, подтверждённый в целевой квитанции. Проверки
в этом генераторе сверяют часть этих настроек статически; они не заменяют
[проверку изоляции рендера](kubernetes-str-renderer-qualification.md)
на каждой реальной группе нод, проверку роли edge и fallback при отказе.

## Входы для офлайн-проверки

Использовать независимо утверждённый HTTPS URL выделенного GitOps-репозитория
с окончанием `.git` и локальную копию с ровно таким fetch URL в `origin`.
URL не содержит credentials, query, портов или псевдонимов. Kubernetes
destination — один согласованный HTTPS API endpoint и `imbc-production`;
endpoint без cluster alias/встроенного `kubernetes.default.svc`. Argo namespace
должен отличаться от namespace приложения. Credentials настраиваются владельцем
Argo вне этого пакета.

Чтобы измерить точный каталог для предварительного ревью:

```sh
python3 -I infrastructure/kubernetes/scripts/prepare-manual-argo-handoff.py bundle-pin \
  --repo "$LOCAL_GITOPS_CHECKOUT" --repository-url "$APPROVED_GITOPS_URL" \
  --release-commit "$APPROVED_GITOPS_COMMIT" --bundle-path "$APPROVED_BUNDLE_PATH"
```

Размеры ограничены: 40 файлов, 128 КиБ на manifest, 768 КиБ на входную
JSON-квитанцию. `bundleSha256` — SHA-256 склейки записей по отсортированным
именам; каждая запись содержит ASCII filename, нулевой байт, lowercase SHA-256
точных байтов Git blob и перевод строки. `bundle-pin` измеряет дерево, но
ещё не проверяет Kubernetes объекты и не утверждает его на выкат. Зафиксировать
хеш в закрытом согласовании независимо от процесса генерации пакета.

Оба режима отклоняют любую запись `.gitattributes` в утверждённом коммите
в корне GitOps-репозитория, в каждом предке каталога манифестов и в самом
каталоге. Манифесты должны лежать в одном плоском каталоге без подкаталогов.
Так правила `ident`, переводы строк, перекодировка или checkout-фильтры,
заданные в этом дереве, не смогут изменить байты после измерения Git blob.

Шаблон утверждаемого файла; значения в угловых скобках намеренно не проходят
проверку:

```json
{
  "version": 1,
  "environment": "production",
  "repositoryUrl": "<approved https origin ending in .git>",
  "releaseCommit": "<40 hex GitOps commit>",
  "sourceSha": "<40 hex application source commit>",
  "bundlePath": "releases/imbc/production/<approved-release-id>/manifests",
  "bundleSha256": "<sha256 from independently reviewed bundle measurement>",
  "platform": "linux/amd64",
  "destination": {
    "server": "<approved https Kubernetes API server>",
    "namespace": "imbc-production"
  },
  "argoNamespace": "<approved Argo control namespace>",
  "registryPath": "<approved registry host and repository root ending with /imbc>",
  "identityMode": "external-realm",
  "verification": {
    "ociIntegritySha256": "<sha256 of reviewed oci-static-integrity receipt>",
    "liveAcceptanceSha256": "<sha256 of reviewed imbc-live-acceptance receipt>"
  }
}
```

Нужны две отдельные квитанции:

- **OCI integrity** — неизменённый `oci-static-integrity` от независимого
  OCI verifier, Release 2 (подготовлен в ветке верификатора OCI). Совпадают
  исходный SHA, платформа, все семь ролей и хеш журнала. Для API, worker и
  migrator совпадает весь digest-набор. Самой квитанции сборки кандидатов
  недостаточно. При смене утверждённого рубежа `0060_forecast_imbc_staff_read`
  обновить профиль выпуска и заново согласовать статическую проверку.
- **Live acceptance** — операторская квитанция версии `1` с
  `kind: "imbc-live-acceptance"`. Повторить все 11 полей области из approval
  (`environment`…`identityMode`, без `version` и `verification`), добавить
  `ociIntegritySha256`, `journalSha256`, `rendererSeccompSha256` и объект `gates`.
  `rendererSeccompSha256` — SHA-256 производного Localhost профиля, который
  владелец реально сверил на нодах. Каждое поле `gates` ниже содержит
  SHA-256 отдельного принятого закрытого свидетельства, а не лог или секрет.
  Составлять квитанцию только после проверки фактов и владельцев по этому
  SHA, образам, назначению и платформе.

| Поле `gates` | Что должен принять владелец |
| --- | --- |
| `strictSchema` | Точные отрендеренные манифесты, схема целевой версии, прошедшие положительные и отрицательные проверки. |
| `publishedImagesAndNodePlatform` | Фактически доступные по согласованным digest образы и квалификация их на этой платформе. Генератор ничего не публикует. |
| `clusterBootstrapAndAdmission` | Назначение, namespace, RBAC, Pod Security и платформа доставки, контроль неподходящего workload и отказ неподходящей политики. |
| `externalServicesAndSecrets` | Реальные внешние сервисы, доступ к данным, роли/ротация, проверка identity и почты на разрешённых получателях. |
| `migrationAndMatchedRestore` | Сверенный журнал, допуск и восстановление согласованного набора данных, владелец окна и план отката. |
| `strIsolationAndEdge` | Штатный PNG, отказ обходных сетевых путей, допуск профиля на реальных нодах и точный маршрут edge. |
| `uatLoadAndOperations` | Приёмка IMBC, SLO/load, мониторинг, операторы и порядок открытия трафика. |

Хеши доказывают соответствие выбранным файлам. Генератор не видит
приватные свидетельства и не подтверждает правдивость их содержания;
независимые владельцы сверяют их и согласуют SHA-256 итогового approval
по утверждённому каналу. Нет файла или положительной приёмки — нет пакета
для передачи. Не создавать квитанции из синтетических тестов.

```sh
python3 -I infrastructure/kubernetes/scripts/prepare-manual-argo-handoff.py prepare \
  --repo "$LOCAL_GITOPS_CHECKOUT" --approval "$APPROVED_SCOPE_FILE" \
  --approval-sha256 "$APPROVED_SCOPE_SHA256" --oci-receipt "$OCI_INTEGRITY_RECEIPT" \
  --live-receipt "$ACCEPTED_PLATFORM_RECEIPT" --output "$NEW_PRIVATE_HANDOFF_DIR"
```

## Разделение установки и ручного допуска

Каталог результата содержит три файла:

- `argo-control-plane.json`: AppProject и Application. Их устанавливает
  владелец Argo, не сам Application. Только одна точная пара
  repo/destination, project-scoped cluster, namespaced allowlist, нет
  cluster-scoped видов и ролей. У Application исходники только по commit/path,
  отсутствуют automated sync, self-heal, prune, создание namespace и
  финализатор каскадного удаления.
- `platform-admission-bootstrap.json`: отдельно проверяемые Kubernetes
  ValidatingAdmissionPolicy и bindings только для названного Application,
  AppProject, и Applications, пытающихся воспользоваться этим проектом
  в Argo namespace. AppProject сам по себе не умеет ограничить путь и
  Git revision операции. Эти правила фиксируют source/destination/project,
  запрещают sourceHydrator, подмену источника/commit и прямую передачу
  манифестов в sync operation, а также автоматический sync, prune, force,
  выбор ресурсов, делегирование destination service accounts через проект
  и удаление защищённых control-plane объектов.
  Это cluster-scoped bootstrap вне разрешений Workload Application.
- `handoff-receipt.json`: пины входов и хеши двух отдельных файлов,
  без приватных значений профилей, документов или секретов.
  `syncAuthorized` и `deployed` всегда `false`.

До любой синхронизации владелец платформы сверяет с фактическими
Kubernetes, Argo CD и установленными Argo CRD: проверяет server-side
admission/type-checking CEL и отсутствие ошибок типов; на изолированном
контуре подтверждает, что точный Application/Project создаются, а штатная
ручная полная операция на закреплённом SHA принимается. Отдельно отвергаются
подмена repo/path/commit/destination (включая sync API override), другая
Application с тем же проектом, `operation.sync.manifests` с хотя бы одним
манифестом, любой `spec.sourceHydrator`, непустой
`AppProject.spec.destinationServiceAccounts`, prune/force и прямой доступ
без роли. Для положительного теста использовать полную ручную операцию
с `operation.sync.revision`, равным точному release SHA, `prune: false`
и без inline manifests или смены источника.

На том же контуре проверить применяемую конфигурацию выделенного
repo-server: `.git/info/attributes`, системные и глобальные атрибуты,
`core.attributesFile`, нормализацию через `core.autocrlf`, фильтры/LFS
и расширения рендера. Они не должны менять содержимое. Для точных
repo/commit/path сверить имена и хеши файлов реального checkout
с `bundleSha256` по описанному выше формату, затем сверить инвентарь
и содержимое реально отрендеренных Argo объектов с утверждёнными JSON
(сравнивать содержимое объектов после разбора JSON/YAML). Проверить, что
Argo CD/operator не обходит admission и не использует более широкие
destination credentials. Локальная проверка Git blob не выдаёт
доказательство ни одной из этих проверок целевого контура.

Операторы выпуска получают отдельно утверждённый Argo RBAC `get/sync`
только для точного Application; без `update`, `override`, `delete`,
изменения проекта или App-of-Apps. Добавить явные отказы для rollbacks
через изменение revision или local manifests. Утвердить независимым
лицом точный GitOps bundle и оба handoff-файла, отдельным шагом подтвердить
окно ручной синхронизации и postflight до открытия трафика. Изменение
GitOps SHA, пути, назначения, образов или требуемой версии потребует
нового пакета и повторной приёмки; применение старых ресурсов методом
rollback не откатывает миграции или данные.

Изолированные тесты (локальный Git, обратные сценарии, без сети):

```sh
python3 -B -m unittest discover -s infrastructure/kubernetes/test -p 'test_manual_argo_handoff.py'
```
