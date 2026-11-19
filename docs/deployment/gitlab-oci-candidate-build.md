# Опциональная сборка кандидатов OCI в GitLab IMBC

Это сборка для закрытой передачи пяти OCI-артефактов одной платформы. Job
`oci-build-candidate` не запускает контейнер приложения, не подключается к
Kubernetes/Azure, не публикует образы и не даёт разрешения на публикацию или выкат.
Реальный GitLab и его runner должны предоставить владельцы инфраструктуры IMBC.

| Артефакт | Источник и роль |
| --- | --- |
| `api.oci.tar` | `infrastructure/docker/api.Dockerfile`: API, worker, мигратор и сверка публикаций выбирают команду запуска; им подходит один образ. |
| `web.oci.tar` | `infrastructure/docker/web.Dockerfile`: сборка Vite и nginx. |
| `identity.oci.tar` | `infrastructure/keycloak/identity/Dockerfile` из собственного контекста: Keycloak с темой IMBC. Внешняя identity realm требует отдельного согласованного сценария. |
| `renderer.oci.tar` | `infrastructure/docker/technical-requirements-renderer.Dockerfile`: STR/KTRE, Poppler и шрифты. |
| `file-cutover.oci.tar` | `infrastructure/docker/file-cutover.Dockerfile`: Compose-утилита дополнительно устанавливает Docker CLI. Это отдельный контролируемый запуск, не Kubernetes мигратор. |

File-cutover строится последним через локальный именованный контекст BuildKit
`oci-layout://imbc-api-store@<проверенный OCI manifest digest API>`. Использования
плавающего тега либо реестра для API-базы нет. Проверка сверяет базовую OCI-метку
и совпадение digest начальных слоёв. Для всех пяти образов, включая API и
file-cutover, exporter получает `compression=gzip,force-compression=true`.
В BuildKit v0.35.0 это переводит слои zstd, uncompressed и eStargz в обычный
gzip; уже подходящий gzip сохраняет байты (принудительное переписывание времени
не включено). Даже при изменении поведения runtime любое изменение digest
унаследованного слоя приведёт к отказу. Все пять образов получают
`org.opencontainers.image.revision` с точным полным Git SHA. Штатные значения
аргументов Dockerfile сохраняют существующее использование Compose.

## Допуск на runner

1. Создать лишь закрытый проект IMBC на версии GitLab, поддерживающей
   `manual_confirmation` и `artifacts:access: maintainer`. Ограничить чтение
   job-артефактов, включая обычный API и доступ через токены других проектов.
   Сверить лимит размера: пять OCI-архивов превышают типовой лимит вложений.
   Не заменять закрытый канал публичным хранилищем или registry push.
2. Защитить теги `imbc-r2-oci-linux-amd64-*` и `imbc-r2-oci-linux-arm64-*`:
   право создания/изменения оставить группе поставки. Ограничить право запуска
   ручного job в GitLab; отключить произвольные pipeline/manual variables и
   debug trace. Разрешить запуск только из web pipeline на таком защищённом
   теге при `IMBC_ENABLE_VERIFICATION=true` и `IMBC_ENABLE_OCI_BUILD=true`.
   Tag указывает на точный проверенный Git-коммит, содержащий этот job;
   сборку нельзя приписать более раннему SHA, даже если код приложения совпал.
   Обычный `static-and-web` должен завершиться прежде, чем job сможет начаться.
3. Для каждой допущенной платформы использовать выделенный защищённый Shell
   runner данного проекта на **нативном** Linux этой платформы, от непривилегированного
   пользователя и без запуска untagged jobs. Метки: `imbc-protected-oci-build`
   плюс `oci-linux-amd64` или `oci-linux-arm64`. Не разделять UID, хост, BuildKit
   daemon, его socket/cache или рабочие каталоги с чужими job. Настроить limit
   concurrency=1 на runner; resource group в GitLab дополнительно сериализует
   job проекта. Нужны CPython ≥3.11, `/usr/bin/git`, место на staged source,
   все OCI layout, tar, BuildKit cache и GitLab упаковку и проверенные
   клиент/демон BuildKit. При аварии перед повторным использованием проверить
   отмену solve, очистку частного рабочего каталога и границы daemon.
4. Закрепить проверенное происхождение клиентской программы и демона BuildKit,
   их точные SHA-256 и живую версию/ревизию. Опции именованного OCI-контекста,
   OCI exporter `tar=false`, `debug info` и override
   `build-arg:BUILDKIT_SYNTAX` сверены с upstream BuildKit v0.35.0; совместимость
   реального бинарного комплекта и runtime проверить отдельно. Администратор
   должен запустить проверенный демон в rootless режиме из закреплённого
   файла. Скрипт сверяет файлы бинарников и заявленные версию/ревизию живого
   демона по его Unix socket, а не инспектирует запущенный executable.
   У socket только доступ владельца job; родительские каталоги не доступны
   для записи посторонним. Никаких Docker sockets, `--allow security.insecure`,
   секретных mounts, облачных токенов, runner credentials или доступа к
   продуктивным сетям. В рабочей среде независимо подтвердить ограничение
   egress: только согласованные источники баз/пакетов, без публикации.
5. Предоставить операторское разрешение до запуска, независимо от того, кто
   может нажать Play. Подготовить два root-owned файла, недоступных для записи
   runner и посторонним: `/etc/imbc/oci-build-approval.v1.json` и
   `/etc/imbc/oci-build-approval.v1.sha256`. Во втором — только подтверждённый
   по независимому каналу SHA-256 точных байтов первого в нижнем регистре.
   После job администратор снимает или заменяет разрешение для следующего
   SHA/платформы. Этим утверждают сборку кандидатов, а не их приёмку.

Шаблон первого файла (все digest и пути должны прийти от IMBC; placeholder
намеренно не проходит проверку):

```json
{
  "version": 1,
  "projectId": "<CI_PROJECT_ID as a string>",
  "sourceSha": "<full reviewed Git SHA>",
  "releaseTag": "imbc-r2-oci-linux-amd64-<approved label>",
  "platform": "linux/amd64",
  "toolchain": {
    "buildctlPath": "/opt/imbc/buildkit/bin/buildctl",
    "buildctlSha256": "<approved lowercase SHA-256>",
    "buildkitdPath": "/opt/imbc/buildkit/bin/buildkitd",
    "buildkitdSha256": "<approved lowercase SHA-256>",
    "buildkitSocket": "/run/user/1000/imbc/buildkit.sock",
    "buildkitVersion": "<approved vX.Y.Z>",
    "buildkitRevision": "<approved full Git SHA>"
  },
  "baseImages": {
    "dockerfile": "docker.io/docker/dockerfile:1.7@sha256:<approved digest>",
    "node": "docker.io/library/node:26-alpine@sha256:<approved digest>",
    "nginx": "docker.io/nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:<approved digest>",
    "identityNode": "docker.io/library/node:22-bookworm-slim@sha256:<approved digest>",
    "keycloak": "quay.io/keycloak/keycloak:26.8.2@sha256:<approved digest>",
    "identityRuntime": "docker.io/library/amazoncorretto:21.0.13-al2023-headless@sha256:<approved digest>",
    "rendererAlpine": "docker.io/library/alpine:3.24@sha256:<approved digest>"
  }
}
```

Для CI-сборки явным аргументом задаётся digest Dockerfile frontend, даже если
`# syntax=` в Compose Dockerfile содержит тег. Одобрять для баз точные
platform manifest digests и сверять их платформу независимо до запуска.
Для Identity Keycloak 26.8.2 используется как источник дистрибутива, а
Image runtime берётся из отдельного проверенного образа Corretto. Dockerfile
проверяет точную установленную сборку headless RPM, поскольку тег Corretto
не отражает номер исправляющего выпуска. При смене digest заново проверить
SBOM, системное хранилище сертификатов, холодный старт и вход.
API, web и renderer требуют `libcrypto3` и `libssl3` не ниже `3.5.9-r1`:
[Alpine SecDB](https://secdb.alpinelinux.org/v3.24/main.json) подтверждает
исправления в этой ревизии. File-cutover наследует точный образ API.
Renderer использует одну ветку Alpine 3.24 и `sqlite-libs` не ниже `3.53.4-r0`.
Это не закрывает проблемы, для которых [SQLite](https://sqlite.org/cves.html)
указывает `3.54.0`. Проверять установленные версии по SBOM каждого образа;
при смене ветки renderer также проверить запуск Node и преобразование
PDF в PNG через Poppler и штатный Unix-сокет.
Обычные apk, apt, Maven и транзитивные репозиторные зависимости пока
не образуют замороженный/воспроизводимый supply chain. Квитанция намеренно
содержит `dependencyClosureQualified: false`. Перед выпуском согласовать
подписанные снимки пакетов либо проверить реальный immutable образ и его
SBOM; для рендера это включает Poppler, font packages и ограничения доступа.
Даже при закрытом egress исходники пакетов и процедура сборки не заменяют
допуск фактического образа на целевом runtime.

## Получение и приёмка

Job переносит только обычные файлы, прочитанные из объектов точного
Git-коммита, в закрытый временный каталог. В набор могут входить отслеживаемые
файлы CI и документации этого коммита: корневой Docker context всё равно
подчиняется `.dockerignore` и точным `COPY` каждого Dockerfile. Счётчик
`trackedFiles` вычисляется из обработанного дерева, а не переносится из
предыдущей версии. Не переносится рабочая копия,
`.git`, неотслеживаемые файлы, Git credentials, конфиги пользователей и
кандидаты конфигураций с секретами. Бинарники получают очищенное окружение;
вывод сборки, содержимое слоёв, paths и переменные не попадают в журнал.
Квитанция появляется только после успешной проверки всех пяти layout.
Во временном результате OCI exporter BuildKit может оставить пустой
служебный каталог containerd `ingest/`: перед сверкой он удаляется только
если это обычный пустой каталог. Символьная ссылка или остатки незавершённой
записи вызывают отказ. GitLab не загружает частичные результаты.

Семь дней доступны `imbc-oci-candidate/images/*.oci.tar` и
`imbc-oci-candidate/build-receipt.json` лицам с утверждённым доступом.
Квитанция содержит привязку к SHA/платформе, число файлов источника,
режим сжатия, список использованных баз и инструментов, размер и SHA-256 **каждого tar**, отдельный manifest digest
**каждого образа**, связь file-cutover с API и карту ролей. Не считать
manifest digest и хеш tar взаимозаменяемыми.

После интеграции независимого офлайн-проверяющего
`scripts/release/verify-oci-bundle.py` (ветка с коммитом
`fd4fd214cd525bfc46e6a8bb1b9b901b0633af74`) запустить его на каталоге
`images/` и отдельно утверждённом файле разрешённых образов. Ожидаемый
SHA-256 этого файла передать проверяющему через доверенный канал. Этот checkout пока не включает тот
инструмент. Квитанция сборщика — исходный факт для ревью, а не разрешение;
файл pins не генерируется и не утверждается автоматически. Для worker и
migrator указывают артефакт/digest API, для renderer сохраняют отдельный.
Нужно проверить уровни доступа и отсутствие секретов в образах и сверить
пакет с точным порядком миграций. Оставшиеся проверки перечислены в
[Kubernetes handoff](kubernetes-production-handoff.md) и в
[квалификации изоляции STR](kubernetes-str-renderer-qualification.md).

Локальная проверка не запускает Docker или BuildKit:

```sh
python3 -B -m unittest discover -s infrastructure/gitlab/ci -p 'test_build_oci_candidate.py'
```

Операторская приёмка ещё требует проверки реального GitLab job и отказа
незащищённым ref/неподтверждённому разрешению, реальной сборки на каждой
выбранной платформе и отдельной офлайн приёмки получившихся образов.
