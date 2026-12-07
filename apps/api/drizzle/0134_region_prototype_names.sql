-- Сверка с прототипом 07.12.2026 (OPR-02, ADM-08, LANG-05): названия регионов — одни и те же в каталоге, на «Обзоре»,
-- в подписках и выгрузках, как в прототипе (`locales/operator.js`). Источник названий — справочник `region`; интерфейс
-- своих названий регионов больше не держит. Справочник стенда загружен шагом импорта 30.11.2026 с другими формами:
-- «Область Абай» вместо «Абайская область», «Алматы қаласы» / «Almaty City» вместо «Алматы» / «Almaty».
-- Меняется только название, которое совпадает с прежним значением импорта: правка администратора остаётся.
-- Expand only (NFR-06): коды и строки справочника те же, прежняя версия приложения читает те же таблицы.
UPDATE public.dictionary_entry_translation t SET name = v.new_name
FROM public.dictionary_entry e
JOIN public.dictionary d ON d.id = e.dictionary_id AND d.code = 'region',
(VALUES
  ('KZ-ABA', 'ru', 'Область Абай', 'Абайская область'),
  ('KZ-ZHT', 'ru', 'Область Жетысу', 'Жетысуская область'),
  ('KZ-ULY', 'ru', 'Область Улытау', 'Улытауская область'),
  ('KZ-ALA', 'kk', 'Алматы қаласы', 'Алматы'),
  ('KZ-AST', 'kk', 'Астана қаласы', 'Астана'),
  ('KZ-SHY', 'kk', 'Шымкент қаласы', 'Шымкент'),
  ('KZ-ALA', 'en', 'Almaty City', 'Almaty'),
  ('KZ-AST', 'en', 'Astana City', 'Astana'),
  ('KZ-SHY', 'en', 'Shymkent City', 'Shymkent')
) AS v(code, language, old_name, new_name)
WHERE t.dictionary_entry_id = e.id AND e.code = v.code AND t.language::text = v.language AND t.name = v.old_name;
