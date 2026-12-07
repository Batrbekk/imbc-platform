-- MAN-13 (живая сверка с прототипом 07.12.2026, правка профиля производителя, п. 1; решение владельца 06.12.2026 —
-- тексты кабинета = прототип): названия трёх ролей контакта — как в прототипе (`option.management|technical|commercial`):
-- «Управленческая», «Техническая», «Коммерческая»; kk «Басқарушылық», «Техникалық», «Коммерциялық»; en без изменений.
-- Справочник закрытый (коды management, technical, commercial не меняются). Название правится, только если оно осталось
-- исходным из `reference-data/release/contact_role.json` — переименование Администратором не трогаем (DATA-04).
-- Только данные, без DDL (NFR-06): прежняя версия приложения читает новые названия как обычные.
-- Карточки каталога хранят снимок названий: после выката их обновляет `node dist/database/catalog-reproject.js`.
UPDATE dictionary_entry_translation t SET name = v.new_name
FROM dictionary_entry e
JOIN dictionary d ON d.id = e.dictionary_id AND d.code = 'contact_role',
(VALUES
  ('management', 'ru', 'Руководство', 'Управленческая'),
  ('management', 'kk', 'Басшылық', 'Басқарушылық'),
  ('technical', 'ru', 'Техническое направление', 'Техническая'),
  ('commercial', 'ru', 'Коммерческое направление', 'Коммерческая')
) AS v(code, language, old_name, new_name)
WHERE t.dictionary_entry_id = e.id AND e.code = v.code AND t.language::text = v.language AND t.name = v.old_name;
