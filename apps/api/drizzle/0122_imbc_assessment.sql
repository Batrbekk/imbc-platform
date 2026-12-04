-- «Оценка IMBC» (IMBC Assessment): просьба IMBC от 03.12.2026 (Excel IMBC, строка B12), решение команды 05.12.2026.
-- Специалист IMBC ставит заводу оценку в процентах (0–100, одна десятая) при записи обследования площадки; история —
-- столбец AA «Overall ranking» книги аналитика (команда import-enrich assessment). Для этой оценки отменяет IMBC-06 /
-- MIG-09 «без ранга и балла» (delta v1.4).
--
-- Только расширение (NFR-06): новая таблица, вид и триггер; site_survey_record и его запечатанные хэши (0029) не
-- меняются, поэтому прежняя версия приложения пишет и читает обследования как раньше и таблицы не замечает.
--
-- Где хранится. Одна строка — одна оценка:
-- - запись SME привязана к его записи обследования (survey_record_id), дата — дата этого визита;
-- - историческая оценка книги аналитика привязана к записи обследования той же строки книги, если она есть на стенде,
--   иначе стоит отдельно (survey_record_id пуст) с датой визита из столбца Y или датой импорта (visit_on).
-- Текущая оценка компании — вид imbc_assessment_current: оценка последнего по дате визита обследования с оценкой.
CREATE TABLE public.imbc_assessment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  survey_record_id uuid,
  -- Дата визита только у отдельной исторической оценки; у привязанной её берут из записи обследования.
  visit_on date,
  percent numeric(4,1) NOT NULL,
  source text NOT NULL,
  -- Метка команды импорта: версия, записанное значение и отпечаток источника; у записи SME пусто.
  source_reference text,
  recorded_by uuid REFERENCES public.user_accounts(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT imbc_assessment_profile_org_fk FOREIGN KEY (profile_id, organization_id)
    REFERENCES public.manufacturer_profile(id, organization_id),
  CONSTRAINT imbc_assessment_survey_fk FOREIGN KEY (survey_record_id, profile_id, organization_id)
    REFERENCES public.site_survey_record(id, profile_id, organization_id),
  CONSTRAINT imbc_assessment_percent_ck CHECK (percent >= 0 AND percent <= 100),
  CONSTRAINT imbc_assessment_source_ck CHECK (source IN ('expert', 'analyst_workbook')),
  CONSTRAINT imbc_assessment_anchor_ck CHECK ((survey_record_id IS NULL) = (visit_on IS NOT NULL)),
  CONSTRAINT imbc_assessment_expert_ck CHECK (
    source <> 'expert' OR (recorded_by IS NOT NULL AND survey_record_id IS NOT NULL AND source_reference IS NULL)),
  CONSTRAINT imbc_assessment_workbook_ck CHECK (source <> 'analyst_workbook' OR source_reference IS NOT NULL),
  CONSTRAINT imbc_assessment_clock_ck CHECK (updated_at >= recorded_at)
);
--> statement-breakpoint
-- Одна оценка на визит; одна отдельная историческая оценка на компанию.
CREATE UNIQUE INDEX imbc_assessment_survey_uq ON public.imbc_assessment(survey_record_id) WHERE survey_record_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX imbc_assessment_workbook_profile_uq ON public.imbc_assessment(profile_id)
  WHERE survey_record_id IS NULL AND source = 'analyst_workbook';
--> statement-breakpoint
CREATE INDEX imbc_assessment_profile_idx ON public.imbc_assessment(profile_id);
--> statement-breakpoint
-- Запись SME — только к его собственной записи обследования; историческую загружает только владелец таблицы
-- (import-enrich assessment). Роль приложения изменять и удалять оценки не может (app-role.ts).
CREATE FUNCTION public.imbc_assessment_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.source = 'expert' THEN
    IF NOT EXISTS (SELECT 1 FROM public.site_survey_record r WHERE r.id = NEW.survey_record_id
        AND r.profile_id = NEW.profile_id AND r.source = 'expert' AND r.recorded_by = NEW.recorded_by) THEN
      RAISE EXCEPTION 'an IMBC assessment belongs to the assessor''s own survey record' USING ERRCODE = '23514';
    END IF;
  ELSIF NOT pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid = TG_RELID), 'USAGE') THEN
    RAISE EXCEPTION 'historical IMBC assessments are loaded only by the table owner' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER imbc_assessment_guard BEFORE INSERT OR UPDATE ON public.imbc_assessment
  FOR EACH ROW EXECUTE FUNCTION public.imbc_assessment_guard();
--> statement-breakpoint
-- Текущая оценка компании: последний по дате визит обследования с оценкой (дата окончания визита, иначе начала;
-- у отдельной исторической — её visit_on), при равной дате — позже записанная.
CREATE VIEW public.imbc_assessment_current AS
  SELECT DISTINCT ON (a.profile_id)
    a.profile_id, a.organization_id, a.id, a.percent, a.source, a.survey_record_id,
    coalesce(r.visit_ended_on, r.visit_started_on, a.visit_on) AS visit_on, a.recorded_at
  FROM public.imbc_assessment a
  LEFT JOIN public.site_survey_record r ON r.id = a.survey_record_id AND r.profile_id = a.profile_id
  ORDER BY a.profile_id, coalesce(r.visit_ended_on, r.visit_started_on, a.visit_on) DESC NULLS LAST,
    a.recorded_at DESC, a.id DESC;
