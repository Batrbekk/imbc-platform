-- P1-05, OPR-19/20 (решение владельца 05.12.2026, wave 2 дизайнера; вместо премодерации IMBC от 29.11.2026): отметка
-- сотрудничества Оператора учитывается сразу. Публичный счётчик «N из 3», фильтр каталога, выгрузки, pull API и PDF читают
-- одну функцию works_with_major_count. Для каждого из трёх основных Операторов (NCOC, TCO, KPO) решает последняя действующая
-- запись сотрудничества его организации в «Работе с компанией» (порядок истории: дата, создание, id — как у текущего статуса
-- в карточке); без такой записи — прежняя подтверждённая отметка (works_with_mark) или факт начального импорта.
-- Expand only (NFR-06): та же сигнатура и тот же тип результата; таблицы и права не меняются. Прежняя версия приложения
-- продолжает создавать запросы SME к works_with_mark — на счётчик они больше не влияют, пока запись Оператора есть.
-- Номер миграции может смениться при слиянии веток wave 2.
CREATE OR REPLACE FUNCTION works_with_major_count(target uuid) RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT count(*)::integer FROM canonical_major_operator c
 JOIN organizations o ON o.id=c.organization_id AND o.type='operator' AND o.is_major_operator
 WHERE coalesce(
  (SELECT e.cooperation_value FROM operator_company_relations r JOIN operator_relation_entries e ON e.relation_id=r.id
   WHERE r.profile_id=target AND r.operator_organization_id=c.organization_id AND e.kind='cooperation' AND e.deleted_at IS NULL
   ORDER BY e.event_date DESC,e.created_at DESC,e.id DESC LIMIT 1),
  EXISTS(SELECT 1 FROM works_with_mark m WHERE m.profile_id=target AND m.operator_organization_id=c.organization_id AND m.confirmed IS TRUE)
  OR EXISTS(SELECT 1 FROM import_cooperation_fact f WHERE f.profile_id=target AND f.operator_organization_id=c.organization_id AND f.confirmed IS TRUE))
$$;
