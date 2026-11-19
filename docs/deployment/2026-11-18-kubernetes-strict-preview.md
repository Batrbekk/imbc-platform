# Строгая проверка Kubernetes previews — 18 ноября 2026

На Release 2 `5a5f7e80dc4622467653fa88652b84b78358e5d2` прошла проверка
**32 объектов dev и 16 объектов production**. Валидный контрольный Deployment
принят; копия с неизвестным полем в `spec` отклонена как нарушение схемы.
Это проверка локальных манифестов, не приёмка целевого кластера или выпуск.

- `kubectl v1.37.2` и `kubeconform v0.8.0` для Darwin ARM64 скачаны по URL из
  `infrastructure/kubernetes/software.lock.json`. SHA-256 исходных загрузок
  сверены с lock перед запуском.
- Использованы 11 схем из [первого upstream-коммита со строгим корпусом
  Kubernetes 1.37.2](https://github.com/yannh/kubernetes-json-schema/tree/47163ead3738a996c3e30be9691bb37b8071d9d3/v1.37.2-standalone-strict).
  Независимая повторная загрузка дала тот же SHA-256 манифеста:
  `dbd54d93e96a9443a2696f4f3b2778769ebdf6d500dfc8c8ec18af8fe1cab196`.
  Размер и Git blob SHA каждого файла сверены с деревом
  `e95f57351e4510573b703684b1bd484f45278c37`.
- Проверяющий запускался с одним локальным путём схем и без пропуска
  отсутствующих типов. `spec.replicas` всех workloads в previews равен нулю,
  задания миграции приостановлены, адреса образов зарезервированы для примеров.

[Локальный корпус и ведомость](/private/tmp/imbc-r2-strict-kube-F5eiMIN1/corpus/schema-manifest.json) ·
[Вывод проверки](/private/tmp/imbc-r2-strict-kube-F5eiMIN1/strict-result.txt).
Для повтора взять соответствующий Git SHA, получить версии инструментов из
его lock и передать проверяющему `infrastructure/kubernetes/scripts/check-previews.py`
параметры `--kubectl`, `--kubeconform`, `--schema-manifest` и
`--schema-manifest-sha256`; флаг `--structural-only` не используется.
Набор схем для манифеста:

```text
configmap-v1.json
deployment-apps-v1.json
job-batch-v1.json
limitrange-v1.json
namespace-v1.json
networkpolicy-networking-v1.json
poddisruptionbudget-policy-v1.json
resourcequota-v1.json
service-v1.json
serviceaccount-v1.json
statefulset-apps-v1.json
```

Ведомость версии 1 содержит `kubernetesVersion: "1.37.2"`,
`variant: "standalone-strict"` и объект `files` из пар «имя файла →
SHA-256 его неизменённых байтов». Для совпадения SHA-256 ведомости — UTF-8,
ключи отсортированы рекурсивно, отступ два пробела, последний перевод строки LF.
Локальная сверка не заменяет допуск корпуса эксплуатантом, защищённый GitLab
runner и проверку готовых артефактов в среде приёмки.

19 ноября тот же закреплённый инструмент и корпус проверили точный кандидат
`e8f16925196e149220a3f7dca6e7421767c68ff6`: снова приняты 32 объекта dev
и 16 объектов production. В этой ревизии прошли также 18 локальных тестов
проверки схем и подготовки пакета для ручной синхронизации Argo CD.
Упаковщик требует квитанции опубликованных образов и живой приёмки площадки;
ни `kubectl apply`, ни синхронизация с кластером в этом прогоне не выполнялись.

На том же точном Git SHA отдельно выполнены **16 локальных тестов GitLab**:
6 тестов подготовки фиксированного checkout и допуска нативного runner
(`native-preflight.test.mjs`, `stage-static-checkout.test.mjs`), 10 тестов
упаковщика OCI (`test_build_oci_candidate.py`). Они проверяют ограничения
окружения и входных файлов, выбор закреплённых образов, аргументы сборки и
формирование квитанции. Проверки сборки используют подставной BuildKit;
registry, защищённый runner и запуск конвейера на GitLab остаются к приёмке.
