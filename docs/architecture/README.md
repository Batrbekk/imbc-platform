# Архитектурные документы

- **Архитектура платформы IMBC — v0.4** (04.11.2026): https://claude.ai/artifact/A14jWg9YRmNJiXKHbPUSCy — основной документ; номера разделов (§), решений (ADR-xx, D-xx) и требований в коде ссылаются на него и на спецификацию v1.2.
- Отличия реализации от документа и их причины — в корневом `README.md`, раздел 2. Их нужно внести в следующую редакцию архитектуры (v0.5): shadcn/ui на Base UI (base-nova), pg-boss 12, PolicyMatrix без CASL на этапе 0, RustFS на dev-стенде.

Новые решения уровня репозитория оформляются как `decisions/NNNN-название.md` (контекст → решение → последствия).

Рабочие дополнения DBML к утверждённому снимку: [проекты локализации](dbml/portal-lps.dbml), [годовой реестр AGAR](dbml/portal-agar.dbml) и [правило фильтра подписки](dbml/portal-export-subscriptions.dbml).

Изменения кабинетов от 30 ноября: [выбор Tier экспертом](dbml/manual-company-tier.dbml), [замечания к полям анкеты](dbml/review-field-remarks.dbml), [категории и подписи фотографий](dbml/production-gallery.dbml), [редакции прогноза](dbml/portal-forecast-editions.dbml), [примечание к организации](dbml/admin-organization-note.dbml).
