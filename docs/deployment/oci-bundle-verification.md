# Офлайн-проверка OCI-бандла IMBC

Проверка [пункта 1 Kubernetes handoff](kubernetes-production-handoff.md) связывает **уже собранные** артефакты с принятым коммитом, платформой и журналом SQL. Нужны Git, Python 3.10+ и локальные файлы. Утилита не запрашивает сеть, не вызывает Docker или реестр, не создаёт и не распаковывает бандл, не меняет среду.

| Роль | Что запрашивать у сборщика |
|---|---|
| `api`, `worker`, `migrator` | Один артефакт из `infrastructure/docker/api.Dockerfile`, один OCI manifest digest. Разные команды запуска не требуют разных образов. |
| `web` | Отдельный артефакт из `infrastructure/docker/web.Dockerfile`. |
| `identity` | Отдельный артефакт из `infrastructure/keycloak/identity/Dockerfile`, контекст `infrastructure/keycloak/identity`. Внешняя realm, если её выберет IMBC, потребует другой процедуры приёмки; пропускать роль в этой проверке нельзя. |
| `file-cutover` | `infrastructure/docker/file-cutover.Dockerfile` на базе того же точного API-манифеста через `FILE_CUTOVER_BASE_IMAGE`. Установить OCI label `org.opencontainers.image.base.digest` равным утверждённому manifest digest API. Сохранить форматы и байты слоёв базы при экспорте: начало списка слоёв должно соответствовать API. |
| `renderer` (обязателен для Release 2) | Отдельный артефакт из `infrastructure/docker/technical-requirements-renderer.Dockerfile`. Частный контур рендера квалифицируется отдельно. |

Для каждого запроса зафиксировать полный Git SHA, целевую `linux/amd64` либо `linux/arm64` (базовый ABI v8), и установить `org.opencontainers.image.revision` в полный SHA **в финальном образе каждой роли**. При необходимости двух платформ подготовить два отдельных комплекта и два набора разрешённых digest. Формат — один OCI Image Layout на образ: каталог или обычный tar, внутри `oci-layout`, `index.json` и полный замкнутый набор `blobs/sha256/<digest>`. Индекс содержит один runnable OCI manifest; слои — обычный tar или gzip. Docker-save, индекс с несколькими платформами, внешние слои, дополнительные blob или файлы не принимаются. SBOM и аттестации передаются отдельно от этого layout. Не включать `.env` или `.env.*` ни в бандл, ни в слои.

Передать инженеру проверки **независимо согласованный** SHA-256 файла разрешений и сам файл. В этом формате `digest` — OCI manifest digest, а не digest конфига, индексного JSON или tar-файла. Корневой каталог артефактов содержит ровно названные в разрешениях OCI-каталоги и tar: даже скрытый дополнительный файл, файл разрешений или квитанция внутри него вызывает отказ. `artifact` — простое имя без путей; ссылки на файлы запрещены. Для `worker` и `migrator` указать ровно ту же пару артефакт/digest, что и для `api`. Для Release 1 указать `"release": 1` и исключить `renderer`. Журнал Release 1 обязан заканчивать цепочку на `0043_file_publication_pending`, Release 2 — на `0060_forecast_imbc_staff_read`. При новой согласованной SQL-миграции обновить рубеж `RELEASE_JOURNAL_END` в проверке и пересогласовать снимок, digests и тесты; не дописывать строки к старой квитанции. Ниже шаблон с подстановками, не готовый набор разрешений:

```json
{
  "version": 1,
  "release": 2,
  "sourceSha": "<reviewed full Git SHA>",
  "platform": "linux/amd64",
  "roles": {
    "api":          {"artifact": "api.oci.tar", "digest": "sha256:<reviewed API digest>"},
    "worker":       {"artifact": "api.oci.tar", "digest": "sha256:<reviewed API digest>"},
    "migrator":     {"artifact": "api.oci.tar", "digest": "sha256:<reviewed API digest>"},
    "web":          {"artifact": "web.oci.tar", "digest": "sha256:<reviewed web digest>"},
    "identity":     {"artifact": "identity.oci.tar", "digest": "sha256:<reviewed identity digest>"},
    "file-cutover": {"artifact": "file-cutover.oci.tar", "digest": "sha256:<reviewed cutover digest>"},
    "renderer":     {"artifact": "renderer.oci.tar", "digest": "sha256:<reviewed renderer digest>"}
  }
}
```

Проверка читает Git-объекты по принятому коммиту, поэтому незакоммиченные файлы не меняют результат. Пример использования:

```sh
(
  umask 077
  python3 scripts/release/verify-oci-bundle.py \
    --repo . \
    --artifacts /absolute/private/oci \
    --pins /absolute/private/reviewed-pins.json \
    --pins-sha256 "$APPROVED_OCI_PINS_SHA256" \
    --platform linux/amd64 > /absolute/private/oci-integrity-receipt.json
)
```

При успехе квитанция содержит только идентификаторы и хеши: профиль выпуска, платформу, source SHA, SHA-256 утверждённых разрешений, точный порядок тегов с хешами SQL, хеш журнала и digest каждого образа, его конфига и индексного JSON. Проверяются размеры и хеши всех blob, распакованных слоёв (`diff_ids`), метаданные платформы, файлы и команды запуска ролей и итоговые байты журнала и SQL внутри API и file-cutover.

Для `tini`, команд API/worker/migrator и сверки публикаций, Docker CLI и обёртки рендерера проверяются биты запуска или чтения и прохода по каждому каталогу пути. Для API и рендерера используется UID/GID `1000:1000`; в API также сверяется запись `node` в образе. Для file-cutover сверяется `root` с `0:0`, обход ограничений через capabilities не предполагается. Если UID владельца и основная группа не совпадают, нужные биты должны быть и у группы файла, и у остальных: фактическая дополнительная группа может выбрать более строгий класс. Явные записи каталогов и корректные PAX-владельцы на отдельных записях учитываются по итоговым слоям; неявные каталоги моделируются как `0755`, `0:0`. Глобальные PAX-заголовки, некорректные UID/GID и дополнительные ACL на проверяемых путях не принимаются. Слои не могут писать или применять whiteout через известную символьную ссылку или другой файл вместо каталога. Допустимы обычные символьные ссылки и однозначные hardlink на ранее указанный обычный файл того же слоя за пределами проверяемых путей.

Проверка не выводит входные значения меток, пути, аннотации, переменные окружения или содержимое файлов. При отказе — ненулевой код и короткий идентификатор ошибки; JSON-квитанции нет, пустой файл от перенаправления команды не считается результатом.

Это проверка целостности **переданных** байтов. Формат ELF, shebang, интерпретатор и динамический загрузчик не проверяются; работоспособность подтверждается отдельным запуском. Метка Git ревизии не заменяет доказательство происхождения сборки. Для file-cutover совпадающие OCI label и начальные слои не доказывают, какой исходный конфиг/манифест реально использовал сборщик; в независимых материалах сборки подтвердить `FROM` с точным manifest digest API. Отдельно сверить исполнитель, базовые образы и lock/SBOM пакетов. Квитанция не подтверждает, что образ запускался на нужной архитектуре, что GitLab runner или рендерер квалифицированы, что внутри отсутствуют все типы секретов, что БД прошла миграцию или что есть разрешение на публикацию. Оставшиеся условия перечислены в [Kubernetes handoff](kubernetes-production-handoff.md) и [проверке изоляции рендера](kubernetes-str-renderer-qualification.md).

Локальные синтетические проверки: `python3 -m unittest discover -s scripts/release -p 'test_verify_oci_bundle.py'`.
