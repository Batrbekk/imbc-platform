# Соответствие: сущности `imbc-platform-2.dbml` и таблицы кода

Схема из архива дизайна 28.11.2026 — справочный документ, а не целевая схема (спека замены интерфейса, раздел 1). Существующие таблицы не переименовываются; новые называются по правилам репозитория. Ниже — для аналитика и Абая: что в коде соответствует сущности DBML-2.

Заполнены только строки с однозначным соответствием, найденным в `apps/api/src/database/schema/`. Остальные сущности — «уточняется в фазе N»; номер фазы — по порядку работ из спеки (раздел 7), предварительный. Таблица пополняется по мере работы фаз.

Сущностей в DBML-2: 68; сопоставлено (включая проекции и частичные соответствия): 17.

| Сущность DBML-2 | Таблица в коде | Примечание |
| --- | --- | --- |
| `organizations` | `organizations` | Организации; тип — оператор, наблюдатель, производитель, IMBC. |
| `users` | `user_accounts` | Учётные записи. |
| `invitations` | — | уточняется в фазе 5 |
| `user_sessions` | `sessions` | Сессии BFF. |
| `audit_logs` | `audit_entries` | Администратору доступна только разрешённая административная проекция. |
| `organization_api_keys` | `api_access` | Ключ Pull API организации-оператора. 0082: два независимых слота и назначение, [рабочая DBML](../../architecture/dbml/operator-api-key-slots.dbml). |
| `nda_versions` | `nda_version`, `portal_nda_document` | ADM-10, 0088: редакция на трёх языках, черновик с номером ревизии, публикация и неизменная история ([рабочая DBML](../../architecture/dbml/portal-nda-editions.dbml)). Исходный текст старой редакции сохраняется без выдуманных переводов. |
| `nda_acceptances` | `account_nda_acceptance`, `nda_acceptance`, `portal_nda_staff_acceptance` | FC-02/03: конкретные аккаунт, организация и редакция; согласия производителей и прежние привязки сохранены, другие роли подтверждают явно отмеченную редакцию. |
| `help_articles` | — | уточняется в фазе 5 |
| `help_article_roles` | — | уточняется в фазе 5 |
| `portal_settings` | `portal_runtime_settings` | ADM-11, 0085: [рабочая DBML](../../architecture/dbml/portal-runtime-settings.dbml). Размер/форматы загрузок и время бездействия с проверкой при использовании, версия и аудит. Правила пароля в Keycloak; период актуализации — календарный квартал. |
| `integration_settings` | — | уточняется в фазе 5 |
| `integration_runs` | — | уточняется в фазе 5 |
| `regions` | — | уточняется в фазе 5 |
| `commodity_groups` | — | уточняется в фазе 5 |
| `product_types` | — | уточняется в фазе 3 |
| `certificate_types` | — | уточняется в фазе 3 |
| `stored_files` | `file_object` | Хранимые файлы. |
| `file_versions` | `file_version` | Версии файлов. |
| `companies` | `manufacturer_profile` | Профиль производителя (одно БИН — один профиль). |
| `company_section_revisions` | — | уточняется в фазе 3 |
| `company_sites` | — | уточняется в фазе 3 |
| `company_contacts` | — | уточняется в фазе 3 |
| `company_staff` | — | уточняется в фазе 3 |
| `company_staff_files` | — | уточняется в фазе 3 |
| `products` | — | уточняется в фазе 3 |
| `company_certificates` | — | уточняется в фазе 3 |
| `product_certificates` | — | уточняется в фазе 3 |
| `company_documents` | — | уточняется в фазе 3 |
| `company_production` | — | уточняется в фазе 3 |
| `company_equipment` | — | уточняется в фазе 3 |
| `equipment_products` | — | уточняется в фазе 3 |
| `company_photos` | — | уточняется в фазе 3 |
| `profile_confirmations` | — | уточняется в фазе 3 |
| `inquiries` | `portal_inquiry` | OP-05, 0065. Отправитель, получатель и связь с компанией; технический номер и состояние задаёт сервер. |
| `inquiry_messages` | `portal_inquiry_message`, `portal_inquiry_attachment` | OP-05, 0065. Сообщения и прикреплённые пользователем файлы; архивный ответ без автора сохраняет известную роль. |
| `inquiry_user_reads` | `portal_inquiry_read` | OP-05, 0065. Личная прочитанность конкретной версии сообщения. |
| `due_diligence_reports` | `portal_diligence_report`, `sme_diligence_run` | 0070/[0092](../../architecture/dbml/sme-diligence-journal.dbml): отдельный журнал SME по БИН, основанию и исполнителю. Вне каталога профиль пуст; [безопасная проекция отчёта](../../architecture/dbml/portal-diligence.dbml) неизменна. |
| `due_diligence_requests` | `portal_diligence_task`, `portal_diligence_command` | 0070: одна организация, компания, исходящий тред, задача и результат. |
| `demand_forecast_versions` | `forecast_version`, `portal_forecast_edition`, `portal_forecast_release` | Книга с SHA-256, название редакции и неизменяемый журнал публикации/восстановления. Для старых версий имя и автор не восстанавливаются догадками. [DBML 0090](../../architecture/dbml/portal-forecast-editions.dbml). |
| `forecast_commodities` | `dictionary_entry`, `forecast_classification`, `portal_forecast_document` | Commodity/Subcommodity привязаны к согласованным словарям. Публикация привязывает проверенный файл к редакции и commodity; отсутствующий исторический файл не подменяется. |
| `demand_forecast_items` | `forecast_line`, `forecast_source_row_group` | Принятые строки книги относятся к конкретной версии. Первая товарная группа — буквальное значение необязательной исходной колонки; классификация IMBC хранится отдельно. [DBML 0084](../../architecture/dbml/forecast-workspace.dbml). |
| `commodity_pdf_documents` | — | уточняется в фазе 3 |
| `str_ktre_documents` | — | уточняется в фазе 3 |
| `product_standard_applicability` | — | уточняется в фазе 3 |
| `site_inspection_requests` | `site_survey_request`, `sme_inspection_site` | 0087: заявка производителя и явно зафиксированная площадка; прежним заявкам площадка не назначается. |
| `site_inspections` | `site_survey_record`, `site_survey_operation`, `sme_inspection_site`, `sme_planned_inspection_site` | 0087/0091: обследование по заявке или самостоятельный визит SME. Площадка закреплена по принятой редакции. Самостоятельный визит не создаёт и не закрывает заявку. В старых записях основание и площадка остаются неизвестными. [Рабочая DBML](../../architecture/dbml/sme-inspection-sites.dbml). |
| `agar_requests` | — | уточняется в фазе 3 |
| `agar_cdp_records` | — | уточняется в фазе 3 |
| `agar_program_participants` | `agar_program_participant` | Миграция 0062; `company_id` → `profile_id` производителя. Год, Tier при вступлении, статус и метка источника. [Рабочая DBML](../../architecture/dbml/portal-agar.dbml). |
| `sme_tasks` | `review_assignment`, `site_survey_request`, `agar_cdp_request_evidence` + `agar_cdp_record`, `portal_diligence_task` | D: задача идентифицируется видом и UUID существующей подачи; заявку DD учитываем один раз, а работу ведём в её треде. |
| `sme_task_revisions` | `sme_task_event` | 0079: [рабочая DBML](../../architecture/dbml/sme-task-workspace.dbml). Журнал назначений без ретрозаполнения. Владелец проверки профиля — `review_assignment.expert_id`. Завершение обследования требует явной ссылки на подходящий реальный результат этой компании. |
| `localization_projects` | `lps_entry`, `lps_company` | Стадия из текущего `lps_status`, потенциал и необязательная связь с производителем — миграция 0061. [Рабочая DBML](../../architecture/dbml/portal-lps.dbml). |
| `localization_project_regions` | `lps_location` | Регионы уже входят в действующую операторскую проекцию. |
| `localization_project_products` | `lps_entry_commodity` | Действующие товарные группы и типы; связь с производителем отдельно в `lps_entry.manufacturer_profile_id`. |
| `localization_project_internal` | — | уточняется в фазе 1 |
| `localization_project_attachments` | — | уточняется в фазе 1 |
| `operator_company_relations` | — | уточняется в фазе 1 |
| `operator_relation_entries` | — | уточняется в фазе 1 |
| `subscriptions` | `export_subscriptions`, `portal_subscription_edit` | OP-06, 0066. Владелец задаёт настройки; сервер сохраняет версию выбора. |
| `export_jobs` | `portal_export_request`, `subscription_run`, `export_files` | OP-06, 0066. Общая история разовых и запланированных выгрузок, исходные байты и срок хранения. |
| `news_items` | `portal_news_item`, `portal_news_catalog_cursor`, `portal_news_command` | OP-07: миграция 0068; [рабочая DBML](../../architecture/dbml/portal-news.dbml). Тексты RU/KK/EN, журнал редакции и проверяемые источники публикаций. |
| `notifications` | — | уточняется в фазе 6 |
| `notification_email_deliveries` | `notification` | Только журнал писем (NOT-18, защита от повторов); адресных уведомлений в коде нет. |
| `notification_preferences` | — | уточняется в фазе 6 |
| `import_batches` | `import_batch` | Пакеты импорта аналитика. |
| `import_rows` | `import_row` | Строки импорта. |
| `import_resolutions` | `import_resolution` | Решения по строкам импорта. |

ADM-03 (0081). Для административного архива производителей добавлены `admin_registry_state` и `admin_registry_change`. Архив не переопределяет проверку SME или указатели принятых секций: он исключает запись из каталога, карточек, Pull API и новых экспортов; восстановление повторно применяет исходные правила публикации. Дежурный администратор видит только название организации, БИН, публикацию, состояние, версию и время записи; это не право `catalog.search`.

ADM-07 (0082). У `api_access` сохраняются прежние идентификаторы, хеши, префиксы и сроки. Старая действующая запись занимает слот 1. Индекс допускает не более двух действующих ключей на организацию, слот освобождается после явного отзыва либо естественного истечения срока. Последнее отдельно фиксируется полем `slot_released_at`. Основание: specification-3.md, раздел «Система и API», и HANDOFF.md, приёмка ключей. Публичный ответ Pull и его права не меняются.
