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
  "version": 2,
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
    "liveAcceptanceSha256": "<sha256 of reviewed imbc-live-acceptance v2 receipt>",
    "securityDecisionSha256": "<sha256 of independently reviewed target security decision>"
  }
}
```

Нужны три отдельные квитанции:

- **OCI integrity** — неизменённый `oci-static-integrity` от независимого
  OCI verifier, Release 2 (подготовлен в ветке верификатора OCI). Совпадают
  исходный SHA, платформа, все семь ролей и хеш журнала. Для API, worker и
  migrator совпадает весь digest-набор. Самой квитанции сборки кандидатов
  недостаточно. При смене утверждённого рубежа `0060_forecast_imbc_staff_read`
  обновить профиль выпуска и заново согласовать статическую проверку.
- **Live acceptance** — операторская квитанция версии `2` с
  `kind: "imbc-live-acceptance"`. Повторить все 11 полей области из approval
  (`environment`…`identityMode`, без `version` и `verification`), добавить
  `ociIntegritySha256`, `journalSha256`, `rendererSeccompSha256`, `effectiveIdentity` и объект `gates`.
  `rendererSeccompSha256` — SHA-256 производного Localhost профиля, который
  владелец реально сверил на нодах. Каждое поле `gates` ниже содержит
  SHA-256 отдельного принятого закрытого свидетельства, а не лог или секрет.
  Составлять квитанцию только после проверки фактов и владельцев по этому
  SHA, образам, назначению и платформе.

- **Target security** — заключение уполномоченного владельца об опубликованных байтах, сырых результатах SCA и фактическом Identity. Схема и ограничения приведены в следующем разделе.

| Поле `gates` | Что должен принять владелец |
| --- | --- |
| `strictSchema` | Точные отрендеренные манифесты, схема целевой версии, прошедшие положительные и отрицательные проверки. |
| `publishedImagesAndNodePlatform` | Фактически доступные по согласованным digest образы и квалификация их на этой платформе. Генератор ничего не публикует. |
| `clusterBootstrapAndAdmission` | Назначение, namespace, RBAC, Pod Security и платформа доставки, контроль неподходящего workload и отказ неподходящей политики. |
| `externalServicesAndSecrets` | Реальные внешние сервисы, доступ к данным, роли/ротация, проверка identity и почты на разрешённых получателях. |
| `migrationAndMatchedRestore` | Сверенный журнал, допуск и восстановление согласованного набора данных, владелец окна и план отката. |
| `strIsolationAndEdge` | Штатный PNG, отказ обходных сетевых путей, допуск профиля на реальных нодах и точный маршрут edge. |
| `uatLoadAndOperations` | Приёмка IMBC, SLO/load, мониторинг, операторы и порядок открытия трафика. |

Хеши доказывают соответствие выбранным файлам. Генератор читает приложенные
свидетельства безопасности и не подтверждает правдивость удалённых наблюдений;
независимые владельцы сверяют их и согласуют SHA-256 итогового approval
по утверждённому каналу. Нет файла или положительной приёмки — нет пакета
для передачи. Не создавать квитанции из синтетических тестов.

```sh
python3 -I infrastructure/kubernetes/scripts/prepare-manual-argo-handoff.py prepare \
  --repo "$LOCAL_GITOPS_CHECKOUT" --approval "$APPROVED_SCOPE_FILE" \
  --approval-sha256 "$APPROVED_SCOPE_SHA256" --oci-receipt "$OCI_INTEGRITY_RECEIPT" \
  --live-receipt "$ACCEPTED_PLATFORM_RECEIPT" --security-decision "$TARGET_SECURITY_DECISION" \
  --security-evidence "$PRIVATE_CONTENT_ADDRESSED_EVIDENCE" --output "$NEW_PRIVATE_HANDOFF_DIR"
```

## Решение владельца безопасности для цели

Это правило упаковки релиза. [NFR-11 спецификации v1.4](../analyst/2026-11-16/specification-v1.4.ru.md)
описывает согласованный перечень контролей ASVS и способы приёмки: тест,
демонстрацию или ревью. Оно не обещает сертификацию ASVS Level 2, не вводит
антивирусную проверку и не разрешает внешнее тестирование на проникновение.

Подготовить три независимых входа: OCI integrity v1, live acceptance v2 и
решение безопасности. В live acceptance обязательное поле
`effectiveIdentity` содержит `issuer` (полный HTTPS issuer realm), `platform` этого Identity,
`manifestDigest`, `configDigest` и `providerInventorySha256`. Это фактически
обслуживающий цель Identity: при внешнем realm локальный Keycloak из OCI
комплекта его не заменяет. Для встроенного Keycloak оба digest совпадают с
OCI и платформа совпадает с платформой приложения. У внешнего сервиса платформа может отличаться. В утверждённом `imbc-config` указать этот `OIDC_ISSUER`; контейнерам
API, worker и STR BFF передать его явно, значением либо обязательным
`valueFrom.configMapKeyRef` с именем `imbc-config` и ключом `OIDC_ISSUER`.
Так последующий `envFrom` не сможет его подменить.

Полностью проверенный владельцем файл `--security-decision` имеет
`kind: imbc-target-security.v1`, `decision: reviewed-for-manual-handoff`,
все 11 полей целевой области из approval, `ociIntegritySha256`,
`liveAcceptanceSha256` и копию `effectiveIdentity`. Поля `publishedAt` и
`expiresAt` — UTC в формате `YYYY-MM-DDTHH:MM:SSZ`; решение действует
с момента публикации до срока, максимум 30 суток. Обязательны идентификатор
ответственного по безопасности `securityOwner` (3–64 строчных букв, цифр
и дефисов, начало — буква) и `ownerReviewSha256` исходной записи о ревью.
Независимый владелец сверяет полномочия и подлинность решения по согласованному
каналу: поле с именем и совпадение хеша сами по себе не удостоверяют личность.

В `--security-evidence` положить обычные файлы по SHA-256 их фактических байтов
(имя — только 64 строчных hex-символа, без расширения). Квитанции остаются
приватными. Предел — 64 МиБ на файл и 256 МиБ на весь набор. Сервер, registry и сканер не вызываются. Форматы вложений:

| Вход | Обязательные значения |
| --- | --- |
| `images` решения | Ровно `api`, `web`, `identity`, `renderer`, `file-cutover`, пять разных manifest. API, worker и migrator используют одни байты; file-cutover — отдельный операционный образ вне Argo workload. У каждой записи: `manifestDigest`, `configDigest`, `sbomSha256`, `rawScanSha256`, `publicationEvidenceSha256`, `highDispositions`. |
| Публикация | JSON `kind: imbc-image-publication.v1`: `role`, `destination`, `platform`, `repository` без тега, оба digest, `observedAt`, `registryEvidenceSha256` байтов независимого подтверждения публикации. Для внешнего Identity допустим другой настоящий registry/repository. |
| Инвентаризация Identity | JSON `kind: imbc-effective-identity-providers.v1`: `destination`, `platform`, `identityMode`, `issuer`, оба digest, `observedAt`, `servingReplicas` (положительное число), `allServingReplicasMatch: true`, `additionalProviderSha256` (массив digest дополнительных исполняемых providers) и `inspectionEvidenceSha256` свидетельства обследования всех обслуживающих realm экземпляров; разные digest или наборы providers не проходят. Владелец проверяет **эффективные** providers, включая mounts, плагины и SPI, а также состав установленной темы. Список только из архива локальной сборки не устанавливает состав внешнего сервиса. |
| Исходные отчёты | Syft JSON и Grype JSON относятся к одной конечной платформе, manifest и config. Нужны встроенные manifest/config и список пакетов; для Guava — locations и SHA-256 файлов. В Grype нужны результаты, время скана, действительная база с датой сборки. Возраст базы, публикации образа и инвентаризации providers — до 30 суток на момент решения. Сканы с только исправленными/неисправленными результатами, VEX, исключениями или отдельными скрытыми совпадениями не принимаются; разрешены пустые ignore rules или точные четыре стандартных правила kernel headers ранее проверенного Grype 0.122.1. |
| Строки High | Ключ `highDispositions` — SHA-256 UTF-8 JSON всей исходной записи Grype `matches[]`: ключи объектов отсортированы, без ASCII-экранирования Unicode и без пробелов между элементами. Значение: `{"disposition":"fixed-bytes" или "scoped-reviewed","evidenceSha256":"…"}`. Владелец обосновывает исправление в поставленных байтах или ограниченное по цели и сроку решение. При более высокой оценке связанного advisory применяется она; исходная гистограмма не меняется. Любой Critical, открытый High, пропущенная строка или лишняя запись блокируют упаковку. Все уровни и число строк остаются в результате вместе с пинами исходных отчётов. |
| `guava` решения | Обязательные поля: `advisory: CVE-2026-102554`, `disposition`, `identityManifestDigest`, `providerInventorySha256`, `jarSha256` (отсортированные уникальные SHA-256 фактических Guava JAR из SBOM), `evidenceSha256`, `expiresAt` (тот же срок, что у решения). Правило действует **даже если сканер не напечатал CVE**. Для Guava строка High под этим CVE или GHSA-xxph-c9ww-hj94 должна содержать то же решение и ту же ссылку на свидетельство. |

Для `fixed-bytes` нужны непустой список JAR, их реальные байты под
соответствующими SHA-256 и проверка исправления ответственным владельцем.
Точные прежние байты Guava 33.6.0-jre из e8f1692 не становятся исправленными
при переименовании, смене тега или новом отчёте. Для `scoped-reviewed`
необходимо явное решение этого владельца по **этому** Identity и его
инвентаризации с нулём дополнительных providers. Порог упаковки не удаляет
исходную High-строку и не выдаёт исключение сам. Предыдущее локальное
обследование e8f1692: 0 Critical, 28 High, из них Guava оставалась открытой;
закреплённый разбор: `git show 72493e7600c06a81bc47af011b3352d98b925227:docs/handoff/2026-11-19-release2-dependency-triage.md`.
Без нового решения для реальной цели передача остановлена.

В момент ручной синхронизации владельцы повторно проверяют время, опубликованные
digest, issuer и состав providers; смена поставленных байтов, конфигурации
или истечение срока требуют нового решения и approval. Пакет не подтверждает
удалённую реальность, не устанавливает политику в кластере и не разрешает sync.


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
