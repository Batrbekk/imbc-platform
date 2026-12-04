-- IMBC-23/24, OP-01 (комментарий Специалиста IMBC от 03.12.2026): реестр участников AGAR/CDP показывает SME и ГД
-- дату изменения статуса. Только расширение (NFR-06): роль приложения получает чтение столбца updated_at; запись
-- состава остаётся у владельца (0063), метка источника source_reference роли приложения по-прежнему недоступна.
DO $$
DECLARE
  app_role name := coalesce(nullif(current_setting('imbc.release_app_role',true),''),'imbc_app');
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=app_role) THEN
    EXECUTE format('GRANT SELECT (updated_at) ON TABLE public.agar_program_participant TO %I',app_role);
  END IF;
END
$$;
