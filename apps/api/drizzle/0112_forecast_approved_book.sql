-- FC-05, FC-10 / решение IMBC и аналитика 01.12.2026: утверждённая книга прогноза — один лист, столбцы по
-- заголовкам. Подкатегория (Sub_commodity_name) — английский текст строки без справочника; FPAL_code хранится
-- и показывается только сотрудникам IMBC; Commodity_group A–E — готовая привязка строки (forecast_source_row_group).
-- Expand-only (NFR-06): прежние строки, черновики, подтверждения, выпуски и журнал не меняются. Прежняя версия
-- приложения пишет только строки со справочной подкатегорией и вызывает прежние функции с прежними сигнатурами.
ALTER TABLE "forecast_line" ADD COLUMN "subcommodity_name" text;
--> statement-breakpoint
ALTER TABLE "forecast_line" ADD COLUMN "fpal_code" text;
--> statement-breakpoint
ALTER TABLE "forecast_line" ALTER COLUMN "subcommodity_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_subcommodity_source_ck" CHECK (
  ("subcommodity_id" IS NOT NULL AND "subcommodity_name" IS NULL AND "fpal_code" IS NULL)
  OR ("subcommodity_id" IS NULL AND "subcommodity_name" IS NOT NULL AND "subcommodity_name" ~ '[^[:space:]]'
    AND "subcommodity_name"=btrim("subcommodity_name") AND char_length("subcommodity_name")<=32767
    AND ("fpal_code" IS NULL OR ("fpal_code"=btrim("fpal_code") AND char_length("fpal_code") BETWEEN 1 AND 200
      AND "fpal_code" !~ '[[:cntrl:]]'))));
--> statement-breakpoint
-- The receipt keeps the actual sheet of the book ("consolidated" for the legacy A:J contract).
ALTER TABLE "forecast_intake_source" DROP CONSTRAINT "forecast_intake_source_ck";
--> statement-breakpoint
ALTER TABLE "forecast_intake_source" ADD CONSTRAINT "forecast_intake_source_ck" CHECK ("forecast_intake_source"."source_bytes" between 1 and 67108864
  and char_length("forecast_intake_source"."sheet_name") between 1 and 31 and "forecast_intake_source"."sheet_name"=btrim("forecast_intake_source"."sheet_name")
  and "forecast_intake_source"."sheet_name" !~ '[[:cntrl:]]');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION forecast_validate_line_dictionary() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM dictionary_entry c JOIN dictionary cd ON cd.id=c.dictionary_id AND cd.code='forecast_commodity'
   WHERE c.id=NEW.commodity_id AND c.retired_at IS NULL
 ) OR (NEW.subcommodity_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM dictionary_entry s JOIN dictionary sd ON sd.id=s.dictionary_id AND sd.code='forecast_subcommodity'
   WHERE s.id=NEW.subcommodity_id AND s.parent_entry_id=NEW.commodity_id AND s.retired_at IS NULL
 )) OR (NEW.subcommodity_id IS NULL AND NEW.subcommodity_name IS NULL) OR NOT EXISTS (
   SELECT 1 FROM dictionary_entry u JOIN dictionary ud ON ud.id=u.dictionary_id AND ud.code='unit'
   WHERE u.id=NEW.unit_id AND u.retired_at IS NULL
 ) OR (NEW.kpved_entry_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM dictionary_entry k JOIN dictionary kd ON kd.id=k.dictionary_id AND kd.code='kpved'
   WHERE k.id=NEW.kpved_entry_id AND k.retired_at IS NULL
 )) THEN
   RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='forecast_line_dictionary', MESSAGE='Forecast line requires the current forecast hierarchy and dictionary kinds';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
-- Same columns in the same order; a book row's subcategory label is its own text. New columns are appended.
CREATE OR REPLACE VIEW public.forecast_edition_lines WITH (security_barrier=true) AS
SELECT v.id AS version_id,v.is_current,v.horizon_end_year,l.id AS line_id,l.kpved_code,l.kpved_name,l.tn_ved_code,
  l.commodity_id,l.subcommodity_id,l.unit_id,l.description,l.total_quantity,
  p.classification_labels->l.commodity_id::text AS commodity_labels,
  CASE WHEN l.subcommodity_id IS NULL THEN jsonb_build_object('code',l.subcommodity_name,'names','{}'::jsonb)
    ELSE p.classification_labels->l.subcommodity_id::text END AS subcommodity_labels,
  p.classification_labels->l.unit_id::text AS unit_labels,
  l.subcommodity_name,l.fpal_code,l.kpved_entry_id
FROM public.forecast_publication p JOIN public.forecast_version v ON v.id=p.version_id AND v.published_at=p.published_at
  AND v.published_by=p.actor_id JOIN public.forecast_line l ON l.forecast_version_id=v.id;
--> statement-breakpoint
-- Решение IMBC 01.12.2026: справочники книги заполняются из неё самой, без ручного сопоставления. Категория —
-- английское Commodity_name, единица — значение как в книге (код = значение; регистр букв не различается, как
-- в индексе справочника), КПВЭД — код книги с её английским названием, ТНВЭД — недостающие коды книги.
-- Существующие значения используются как есть; выведенные из оборота не возвращаются и не сопоставляются.
CREATE FUNCTION public.forecast_book_references(p_actor uuid,p_org uuid,p_book jsonb,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d_comm uuid; d_unit uuid; d_kpved uuid; d_tn uuid; n_comm int; n_unit int; n_kpved int; n_tn int; n_retired int;
  aliases jsonb;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF jsonb_typeof(p_book) IS DISTINCT FROM 'object' OR (p_book-ARRAY['commodities','units','kpved','tnVed'])<>'{}'::jsonb
    OR jsonb_typeof(p_book->'commodities') IS DISTINCT FROM 'array' OR jsonb_typeof(p_book->'units') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_book->'kpved') IS DISTINCT FROM 'array' OR jsonb_typeof(p_book->'tnVed') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_book->'commodities')>5000 OR jsonb_array_length(p_book->'units')>5000
    OR jsonb_array_length(p_book->'kpved')>50000 OR jsonb_array_length(p_book->'tnVed')>50000
    OR pg_column_size(p_book)>16777216
    OR EXISTS(SELECT 1 FROM jsonb_array_elements((p_book->'commodities')||(p_book->'units')||(p_book->'tnVed')) x
      WHERE jsonb_typeof(x)<>'string' OR x#>>'{}' !~ '[^[:space:]]' OR x#>>'{}'<>btrim(x#>>'{}')
        OR char_length(x#>>'{}')>500 OR x#>>'{}' ~ '[[:cntrl:]]')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_book->'kpved') x
      WHERE jsonb_typeof(x)<>'object' OR (x-ARRAY['code','name'])<>'{}'::jsonb OR jsonb_typeof(x->'code')<>'string'
        OR jsonb_typeof(x->'name') NOT IN ('string','null') OR x->>'code' !~ '[^[:space:]]' OR x->>'code'<>btrim(x->>'code')
        OR char_length(x->>'code')>64 OR char_length(coalesce(x->>'name',''))>500)
  THEN RAISE EXCEPTION 'Invalid Forecast book references' USING ERRCODE='22023'; END IF;
  -- The dictionary writers' key (0021). Readers that pin the reference take it shared.
  PERFORM pg_advisory_xact_lock(2146711107,3);
  SELECT id INTO STRICT d_comm FROM public.dictionary WHERE code='forecast_commodity';
  SELECT id INTO STRICT d_unit FROM public.dictionary WHERE code='unit';
  SELECT id INTO STRICT d_kpved FROM public.dictionary WHERE code='kpved';
  SELECT id INTO STRICT d_tn FROM public.dictionary WHERE code='tn_ved';

  CREATE TEMP TABLE pg_temp.forecast_book_value(kind text,ord bigint,source text,name text) ON COMMIT DROP;
  INSERT INTO pg_temp.forecast_book_value SELECT 'commodity',o,v,v FROM jsonb_array_elements_text(p_book->'commodities') WITH ORDINALITY x(v,o);
  INSERT INTO pg_temp.forecast_book_value SELECT 'unit',o,v,v FROM jsonb_array_elements_text(p_book->'units') WITH ORDINALITY x(v,o);
  -- Only a KPVED code of the classifier's shape becomes an entry; another code stays withheld for a decision.
  INSERT INTO pg_temp.forecast_book_value SELECT 'kpved',o,x->>'code',nullif(btrim(x->>'name'),'') FROM jsonb_array_elements(p_book->'kpved') WITH ORDINALITY y(x,o)
    WHERE x->>'code' ~ '^[0-9]{2}([.][0-9]+)*$';
  INSERT INTO pg_temp.forecast_book_value SELECT 'tn_ved',o,v,NULL FROM jsonb_array_elements_text(p_book->'tnVed') WITH ORDINALITY x(v,o)
    WHERE v ~ '^[0-9]{10}$';

  WITH firsts AS (
    SELECT DISTINCT ON (b.kind,lower(b.source)) b.kind,b.source,b.name,
      CASE b.kind WHEN 'commodity' THEN d_comm WHEN 'unit' THEN d_unit WHEN 'kpved' THEN d_kpved ELSE d_tn END AS dictionary_id
    FROM pg_temp.forecast_book_value b ORDER BY b.kind,lower(b.source),b.ord
  ), added AS (
    INSERT INTO public.dictionary_entry(dictionary_id,code)
    SELECT f.dictionary_id,f.source FROM firsts f
    WHERE NOT EXISTS(SELECT 1 FROM public.dictionary_entry e WHERE e.dictionary_id=f.dictionary_id AND lower(e.code)=lower(f.source))
    ON CONFLICT DO NOTHING RETURNING id,dictionary_id,code
  ), named AS (
    -- English only: the book has no translations (решение IMBC 01.12.2026). TN VED codes get no invented name.
    INSERT INTO public.dictionary_entry_translation(dictionary_entry_id,language,name)
    SELECT a.id,'en',f.name FROM added a JOIN firsts f ON f.dictionary_id=a.dictionary_id AND f.source=a.code
    WHERE f.name IS NOT NULL ON CONFLICT DO NOTHING RETURNING dictionary_entry_id
  )
  SELECT count(*) FILTER (WHERE a.dictionary_id=d_comm)::int,count(*) FILTER (WHERE a.dictionary_id=d_unit)::int,
    count(*) FILTER (WHERE a.dictionary_id=d_kpved)::int,count(*) FILTER (WHERE a.dictionary_id=d_tn)::int
    INTO n_comm,n_unit,n_kpved,n_tn FROM added a;

  SELECT count(DISTINCT (b.kind,lower(b.source)))::int INTO n_retired FROM pg_temp.forecast_book_value b
  JOIN public.dictionary_entry e ON e.dictionary_id=CASE b.kind WHEN 'commodity' THEN d_comm WHEN 'unit' THEN d_unit
    WHEN 'kpved' THEN d_kpved ELSE d_tn END AND lower(e.code)=lower(b.source) AND e.retired_at IS NOT NULL;

  -- Every literal spelling of the book maps to the one current entry with that code.
  WITH mapped AS (
    SELECT b.kind,b.ord,jsonb_build_object('source',b.source,'dictionaryEntryId',e.id) AS alias FROM pg_temp.forecast_book_value b
    JOIN public.dictionary_entry e ON e.dictionary_id=CASE b.kind WHEN 'commodity' THEN d_comm WHEN 'unit' THEN d_unit ELSE d_kpved END
      AND lower(e.code)=lower(b.source) AND e.retired_at IS NULL
    WHERE b.kind IN ('commodity','unit','kpved')
  )
  SELECT jsonb_build_object(
    'commodities',coalesce((SELECT jsonb_agg(m.alias ORDER BY m.ord) FROM mapped m WHERE m.kind='commodity'),'[]'::jsonb),
    'subcommodities','[]'::jsonb,
    'units',coalesce((SELECT jsonb_agg(m.alias ORDER BY m.ord) FROM mapped m WHERE m.kind='unit'),'[]'::jsonb),
    'kpved',coalesce((SELECT jsonb_agg(m.alias ORDER BY m.ord) FROM mapped m WHERE m.kind='kpved'),'[]'::jsonb)) INTO aliases;
  DROP TABLE pg_temp.forecast_book_value;

  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
  VALUES(p_actor,p_org,'forecast.references_prepared','dictionary','forecast_book',
    jsonb_build_object('commodities',n_comm,'units',n_unit,'kpved',n_kpved,'tnVed',n_tn,'retired',n_retired,
      'decision','imbc_2026_12_01'),p_ip);
  RETURN jsonb_build_object('approvedAliases',aliases,
    'created',jsonb_build_object('commodities',n_comm,'units',n_unit,'kpved',n_kpved,'tnVed',n_tn),'retired',n_retired);
END $$;
--> statement-breakpoint
-- The same receipt as forecast_intake_stage(_with_groups) for a 2026-12-01 book: literal subcategory and FPAL
-- are row facts, Commodity_group is captured for every source row, and the receipt keeps the actual sheet.
CREATE FUNCTION public.forecast_intake_stage_book(p_actor uuid,p_org uuid,p_approval uuid,p_sha text,p_size integer,p_horizon integer,
 p_aliases jsonb,p_tn_ved jsonb,p_lines jsonb,p_issues jsonb,p_ip inet,p_groups jsonb,p_sheet text)
RETURNS TABLE(version_id uuid,source_sha256 text,horizon_end_year int,source_rows int,draft_rows int,withheld_rows int,issue_count int,imported_by uuid,preparation_approval_id uuid,replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_id uuid; a_id uuid; n_lines int; n_issues int; n_withheld int; prior record; codes jsonb; prior_lock_timeout text;
BEGIN
  PERFORM public.forecast_preparation_match(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 67108864
    OR p_horizon IS NULL OR p_horizon NOT BETWEEN 1000 AND 9999
    OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_typeof(p_issues) IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_groups) IS DISTINCT FROM 'array'
    OR p_sheet IS NULL OR char_length(p_sheet) NOT BETWEEN 1 AND 31 OR p_sheet<>btrim(p_sheet) OR p_sheet ~ '[[:cntrl:]]'
    OR jsonb_array_length(coalesce(p_aliases->'subcommodities','[]'::jsonb))<>0
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) x WHERE x->>'subcommodityId' IS NOT NULL OR NOT (x ? 'subcommodityName'))
  THEN RAISE EXCEPTION 'Invalid Forecast intake' USING ERRCODE='22023'; END IF;
  PERFORM public.forecast_require_read_committed();
  -- This is the only prolonged wait: equivalent admin submissions normally wait for the same batch receipt.
  prior_lock_timeout=current_setting('lock_timeout');
  PERFORM set_config('lock_timeout','45s',true);
  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-intake:'||p_sha,0));
  PERFORM set_config('lock_timeout',prior_lock_timeout,true);
  SELECT * INTO prior FROM public.forecast_intake_lookup(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  IF FOUND THEN
    RETURN QUERY SELECT prior.version_id,prior.source_sha256,prior.horizon_end_year,prior.source_rows,
      prior.draft_rows,prior.withheld_rows,prior.issue_count,prior.imported_by,prior.preparation_approval_id,prior.replayed;
    RETURN;
  END IF;
  codes=public.forecast_preparation_codes(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  IF codes IS DISTINCT FROM p_tn_ved THEN RAISE EXCEPTION 'Forecast TN VED snapshot changed' USING ERRCODE='PFI03'; END IF;
  IF jsonb_array_length(p_lines)>249999 OR jsonb_array_length(p_issues)>2249991
  THEN RAISE EXCEPTION 'Invalid Forecast row counts' USING ERRCODE='22023'; END IF;

  INSERT INTO public.forecast_version(horizon_end_year,imported_by) VALUES(p_horizon,p_actor) RETURNING id INTO v_id;
  INSERT INTO public.forecast_line(forecast_version_id,row_number,source_id,kpved_code,kpved_name,kpved_entry_id,
    tn_ved_code,commodity_id,subcommodity_id,description,unit_id,total_quantity,subcommodity_name,fpal_code)
  SELECT v_id,x."rowNumber",x."sourceId",x."kpvedCode",x."kpvedName",x."kpvedEntryId",x."tnVedCode",x."commodityId",
    NULL,x.description,x."unitId",x."totalQuantity",x."subcommodityName",x."fpalCode"
  FROM jsonb_to_recordset(p_lines) x("rowNumber" integer,"sourceId" text,"kpvedCode" text,"kpvedName" text,
    "kpvedEntryId" uuid,"tnVedCode" text,"commodityId" uuid,description text,"unitId" uuid,"totalQuantity" numeric,
    "subcommodityName" text,"fpalCode" text);
  GET DIAGNOSTICS n_lines=ROW_COUNT;
  INSERT INTO public.forecast_import_issue(forecast_version_id,row_number,field,problem,source_values)
  SELECT v_id,x."rowNumber",x.field,x.problem,x."sourceValues"
  FROM jsonb_to_recordset(p_issues) x("rowNumber" integer,field text,problem text,"sourceValues" jsonb);
  GET DIAGNOSTICS n_issues=ROW_COUNT;
  SELECT count(DISTINCT i.row_number)::int INTO n_withheld FROM public.forecast_import_issue i WHERE i.forecast_version_id=v_id;
  IF EXISTS(SELECT 1 FROM public.forecast_line l JOIN public.forecast_import_issue i
     ON i.forecast_version_id=l.forecast_version_id AND i.row_number=l.row_number WHERE l.forecast_version_id=v_id)
  THEN RAISE EXCEPTION 'A withheld Forecast source row cannot be staged as an accepted line' USING ERRCODE='23514'; END IF;
  IF jsonb_array_length(p_groups)>n_lines+n_withheld THEN RAISE EXCEPTION 'Invalid source grouping' USING ERRCODE='22023'; END IF;
  INSERT INTO public.forecast_source_row_group(version_id,row_number,label)
  SELECT v_id,g."rowNumber",g.label FROM jsonb_to_recordset(p_groups) g("rowNumber" int,label text)
  WHERE EXISTS (SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=v_id AND l.row_number=g."rowNumber")
     OR EXISTS (SELECT 1 FROM public.forecast_import_issue i WHERE i.forecast_version_id=v_id AND i.row_number=g."rowNumber");
  IF (SELECT count(*) FROM public.forecast_source_row_group x WHERE x.version_id=v_id) <> jsonb_array_length(p_groups)
  THEN RAISE EXCEPTION 'Unknown source position' USING ERRCODE='22023'; END IF;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
  VALUES(p_actor,p_org,'forecast.staged','forecast_version',v_id::text,
    jsonb_build_object('preparationApprovalId',p_approval,'sourceSha256',p_sha,'horizonEndYear',p_horizon,'sourceRows',n_lines+n_withheld,
      'draftRows',n_lines,'withheldRows',n_withheld,'issueCount',n_issues,'format','book'),p_ip) RETURNING id INTO a_id;
  INSERT INTO public.forecast_intake_source(version_id,source_sha256,source_bytes,sheet_name,source_rows,draft_rows,withheld_rows,
    issue_count,approved_aliases,approved_tn_ved_codes,audit_entry_id,preparation_approval_id)
  VALUES(v_id,p_sha,p_size,p_sheet,n_lines+n_withheld,n_lines,n_withheld,n_issues,p_aliases,codes,a_id,p_approval);
  RETURN QUERY SELECT v_id,p_sha,p_horizon,n_lines+n_withheld,n_lines,n_withheld,n_issues,p_actor,p_approval,false;
END $$;
--> statement-breakpoint
-- A negative book row is accepted only with its exact canonical source, including the literal subcategory and FPAL.
CREATE OR REPLACE FUNCTION public.forecast_edition_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target uuid;
BEGIN
  -- Lock each target once (the intake writes an entire workbook in one statement).
  FOR target IN SELECT DISTINCT a.forecast_version_id FROM added a ORDER BY a.forecast_version_id LOOP
    PERFORM public.forecast_require_draft(target);
  END LOOP;
  IF TG_TABLE_NAME='forecast_line' THEN
    IF EXISTS(SELECT 1 FROM added l WHERE l.total_quantity<0 AND NOT EXISTS (
      SELECT 1 FROM public.forecast_row_resolution r
      JOIN public.forecast_import_issue i ON i.forecast_version_id=r.version_id AND i.row_number=r.row_number
      WHERE r.version_id=l.forecast_version_id AND r.row_number=l.row_number AND r.kind='accept_negative'
        AND i.field='total_quantity' AND i.problem='negative_quantity' AND i.resolved_by=r.actor_id
        AND i.resolved_at=r.decided_at
        AND (i.source_values->'total_quantity'->'canonicalLine')=jsonb_build_object('version',1,'line',r.line_payload)
        AND r.line_payload=jsonb_build_object('sourceId',l.source_id,'kpvedCode',l.kpved_code,'kpvedName',l.kpved_name,
          'kpvedEntryId',l.kpved_entry_id,'tnVedCode',l.tn_ved_code,'commodityId',l.commodity_id,'subcommodityId',l.subcommodity_id,
          'description',l.description,'unitId',l.unit_id,'totalQuantity',r.line_payload->>'totalQuantity')
          || CASE WHEN l.subcommodity_id IS NULL THEN jsonb_build_object('subcommodityName',l.subcommodity_name,'fpalCode',l.fpal_code)
            ELSE '{}'::jsonb END
        AND (r.line_payload->>'totalQuantity')::numeric=l.total_quantity
        AND public.forecast_source_quantity(i.source_values->'total_quantity')=l.total_quantity
    )) THEN
      RAISE EXCEPTION 'Negative forecast line requires its exact accepted canonical source' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- A book canonical line has two more keys and no subcategory entry. The legacy ten-key line is unchanged.
CREATE OR REPLACE FUNCTION public.forecast_decide_row(p_actor uuid,p_org uuid,p_version uuid,p_row int,p_operation uuid,
  p_kind text,p_reason text,p_statement text,p_line jsonb,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior public.forecast_row_resolution%ROWTYPE; approval public.forecast_preparation_approval%ROWTYPE;
  corrected record; decision_id uuid; audit_id uuid; decision_time timestamptz; replayed boolean:=false;
  legacy_keys constant text[]:=ARRAY['sourceId','kpvedCode','kpvedName','kpvedEntryId','tnVedCode','commodityId','subcommodityId','description','unitId','totalQuantity'];
  keys text[]:=CASE WHEN jsonb_typeof(p_line)='object' AND p_line ? 'subcommodityName'
    THEN legacy_keys||ARRAY['subcommodityName','fpalCode'] ELSE legacy_keys END;
  book boolean:=coalesce(jsonb_typeof(p_line)='object' AND p_line ? 'subcommodityName',false);
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_version IS NULL OR p_row IS NULL OR p_row NOT BETWEEN 2 AND 1048576 OR p_operation IS NULL
    OR NOT coalesce(p_kind IN ('withhold','correct','accept_negative'),false)
    OR NOT coalesce(p_reason ~ '[^[:space:]]' AND char_length(p_reason)<=1000,false)
    OR p_statement IS DISTINCT FROM 'imbc_forecast_resolution_reviewed_v1'
    OR (p_kind='withhold' AND p_line IS NOT NULL)
    OR (p_kind<>'withhold' AND (jsonb_typeof(p_line) IS DISTINCT FROM 'object' OR pg_column_size(p_line)>262144
      OR NOT (p_line ?& keys) OR (p_line-keys)<>'{}'::jsonb))
  THEN RAISE EXCEPTION 'Invalid Forecast row decision' USING ERRCODE='PFP04'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-row-decision:'||p_operation::text,0));
  SELECT r.* INTO prior FROM public.forecast_row_resolution r WHERE r.operation_key=p_operation;
  IF FOUND THEN
    IF prior.actor_id IS DISTINCT FROM p_actor OR prior.organization_id IS DISTINCT FROM p_org
      OR prior.version_id IS DISTINCT FROM p_version OR prior.row_number IS DISTINCT FROM p_row
      OR prior.kind IS DISTINCT FROM p_kind OR prior.reason IS DISTINCT FROM p_reason OR prior.line_payload IS DISTINCT FROM p_line
    THEN RAISE EXCEPTION 'Forecast decision key already used' USING ERRCODE='PFP07'; END IF;
    replayed=true;
  ELSE
    PERFORM public.forecast_require_draft(p_version);
    approval=public.forecast_edition_preparation(p_version);
    IF NOT EXISTS(SELECT 1 FROM public.forecast_import_issue i
      WHERE i.forecast_version_id=p_version AND i.row_number=p_row AND i.resolved_at IS NULL)
      OR EXISTS(SELECT 1 FROM public.forecast_row_resolution r WHERE r.version_id=p_version AND r.row_number=p_row)
      OR EXISTS(SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=p_version AND l.row_number=p_row)
    THEN RAISE EXCEPTION 'Forecast issue row is unavailable or already decided' USING ERRCODE='PFP03'; END IF;

    IF p_kind<>'withhold' THEN
      IF EXISTS(SELECT 1 FROM jsonb_each(p_line) x WHERE jsonb_typeof(x.value) NOT IN ('string','null'))
        OR NOT coalesce(length(p_line->>'totalQuantity')<=1000
          AND (p_line->>'totalQuantity') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
          AND abs(coalesce(substring(p_line->>'totalQuantity' from '[eE]([+-]?[0-9]+)$')::numeric,0))<=1000,false)
      THEN RAISE EXCEPTION 'Invalid canonical Forecast line' USING ERRCODE='PFP04'; END IF;
      SELECT * INTO STRICT corrected FROM jsonb_to_record(p_line) AS x("sourceId" text,"kpvedCode" text,"kpvedName" text,
        "kpvedEntryId" uuid,"tnVedCode" text,"commodityId" uuid,"subcommodityId" uuid,description text,"unitId" uuid,"totalQuantity" numeric,
        "subcommodityName" text,"fpalCode" text);
      IF EXISTS(SELECT 1 FROM unnest(ARRAY[corrected."sourceId",corrected."kpvedCode",corrected."kpvedName",corrected.description,
          corrected."subcommodityName",corrected."fpalCode"]) x(value)
        WHERE x.value IS NOT NULL AND (x.value<>btrim(x.value) OR x.value !~ '[^[:space:]]' OR length(x.value)>32767))
        OR corrected.description IS NULL OR NOT coalesce(corrected."tnVedCode" ~ '^[0-9]{1,10}$',false)
        OR ((p_kind='accept_negative') IS DISTINCT FROM (corrected."totalQuantity"<0))
        OR (corrected."kpvedCode" IS NULL) IS DISTINCT FROM (corrected."kpvedEntryId" IS NULL)
        OR (book AND (corrected."subcommodityId" IS NOT NULL OR corrected."subcommodityName" IS NULL
          OR length(corrected."fpalCode")>200 OR corrected."fpalCode" ~ '[[:cntrl:]]'))
      THEN RAISE EXCEPTION 'Invalid canonical Forecast line' USING ERRCODE='PFP04'; END IF;

      -- The approval bounds the mappings and official prefixes used by this draft. A changed
      -- reference outside the reviewed scope requires a separately prepared source, not guessing.
      PERFORM pg_advisory_xact_lock_shared(2146711107,3);
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'commodities') x
             WHERE x->>'dictionaryEntryId'=corrected."commodityId"::text)
        OR (NOT book AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'subcommodities') x
             WHERE x->>'dictionaryEntryId'=corrected."subcommodityId"::text AND x->>'parentCommodityId'=corrected."commodityId"::text))
        -- A book draft is prepared without a subcategory dictionary.
        OR (book AND jsonb_array_length(approval.approved_aliases->'subcommodities')<>0)
        OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'units') x WHERE x->>'dictionaryEntryId'=corrected."unitId"::text)
        OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(approval.approved_tn_ved_codes) x(code)
             WHERE starts_with(x.code,corrected."tnVedCode"))
        OR (corrected."kpvedEntryId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'kpved') x
             WHERE x->>'dictionaryEntryId'=corrected."kpvedEntryId"::text AND x->>'source'=corrected."kpvedCode"))
      THEN RAISE EXCEPTION 'Forecast line is outside the approved reference' USING ERRCODE='PFP04'; END IF;
      -- A negative is an explicit sign exception, not a correction. Old or partially
      -- resolved rows lack complete source evidence and require a newly prepared source.
      IF p_kind='accept_negative' AND NOT EXISTS(SELECT 1 FROM public.forecast_import_issue i
        WHERE i.forecast_version_id=p_version AND i.row_number=p_row AND i.field='total_quantity'
          AND i.problem='negative_quantity' AND i.resolved_at IS NULL
          AND (i.source_values->'total_quantity'->'canonicalLine')=jsonb_build_object('version',1,'line',p_line)
          AND public.forecast_source_quantity(i.source_values->'total_quantity')=corrected."totalQuantity"
          AND NOT EXISTS(SELECT 1 FROM public.forecast_import_issue other
            WHERE other.forecast_version_id=p_version AND other.row_number=p_row AND other.id<>i.id))
      THEN RAISE EXCEPTION 'Forecast negative acceptance requires the exact canonical source row' USING ERRCODE='PFP04'; END IF;
    END IF;

    decision_id=uuidv7();
    INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
      VALUES(p_actor,p_org,CASE WHEN p_kind='withhold' THEN 'forecast.row_withheld' ELSE 'forecast.row_resolved' END,
        'forecast_row_resolution',decision_id::text,jsonb_build_object('versionId',p_version,'rowNumber',p_row,'kind',p_kind,
        'preparationApprovalId',approval.id,'statement',p_statement),p_ip) RETURNING id,at INTO audit_id,decision_time;
    INSERT INTO public.forecast_row_resolution(id,operation_key,version_id,row_number,kind,reason,line_payload,statement,actor_id,organization_id,decided_at,audit_entry_id)
      VALUES(decision_id,p_operation,p_version,p_row,p_kind,p_reason,p_line,p_statement,p_actor,p_org,decision_time,audit_id) RETURNING * INTO prior;
    IF p_kind<>'withhold' THEN
      UPDATE public.forecast_import_issue i SET resolution=p_reason,resolved_by=p_actor,resolved_at=decision_time
        WHERE i.forecast_version_id=p_version AND i.row_number=p_row AND i.resolved_at IS NULL;
      INSERT INTO public.forecast_line(forecast_version_id,row_number,source_id,kpved_code,kpved_name,kpved_entry_id,
        tn_ved_code,commodity_id,subcommodity_id,description,unit_id,total_quantity,subcommodity_name,fpal_code)
        VALUES(p_version,p_row,corrected."sourceId",corrected."kpvedCode",corrected."kpvedName",corrected."kpvedEntryId",
          corrected."tnVedCode",corrected."commodityId",corrected."subcommodityId",corrected.description,corrected."unitId",corrected."totalQuantity",
          CASE WHEN book THEN corrected."subcommodityName" END,CASE WHEN book THEN corrected."fpalCode" END);
    END IF;
  END IF;
  RETURN jsonb_build_object('decisionId',prior.id,'versionId',prior.version_id,'rowNumber',prior.row_number,'kind',prior.kind,
    'decidedBy',prior.actor_id,'decidedAt',prior.decided_at,'replayed',replayed);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.forecast_review_rows(p_actor uuid,p_org uuid,p_version uuid,p_after int,p_size int,p_issues boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE rows_json jsonb;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_after IS NULL OR p_after NOT BETWEEN 1 AND 1048576 OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 OR p_issues IS NULL
  THEN RAISE EXCEPTION 'Invalid Forecast review page' USING ERRCODE='PFP04'; END IF;
  PERFORM public.forecast_edition_preparation(p_version);
  IF p_issues THEN
    WITH page AS (
      SELECT DISTINCT i.row_number FROM public.forecast_import_issue i
        WHERE i.forecast_version_id=p_version AND i.row_number>p_after ORDER BY i.row_number LIMIT p_size
    )
    SELECT jsonb_agg(jsonb_build_object('rowNumber',p.row_number,'decision',r.kind,'issues',
      (SELECT jsonb_agg(jsonb_build_object('field',i.field,'problem',i.problem,'sourceValues',i.source_values,'resolvedAt',i.resolved_at)
        ORDER BY i.field,i.problem,i.id) FROM public.forecast_import_issue i WHERE i.forecast_version_id=p_version AND i.row_number=p.row_number))
      ORDER BY p.row_number) INTO rows_json
    FROM page p LEFT JOIN public.forecast_row_resolution r ON r.version_id=p_version AND r.row_number=p.row_number;
  ELSE
    WITH page AS (
      SELECT l.* FROM public.forecast_line l WHERE l.forecast_version_id=p_version AND l.row_number>p_after
        ORDER BY l.row_number LIMIT p_size
    )
    -- The SME publisher is IMBC staff: a book row shows its subcategory text and FPAL (решение IMBC 01.12.2026).
    SELECT jsonb_agg(jsonb_build_object('rowNumber',l.row_number,'sourceId',l.source_id,'kpvedCode',l.kpved_code,
      'kpvedName',l.kpved_name,'kpvedEntryId',l.kpved_entry_id,'tnVedCode',l.tn_ved_code,'commodityId',l.commodity_id,
      'subcommodityId',l.subcommodity_id,'description',l.description,'unitId',l.unit_id,'totalQuantity',l.total_quantity::text)
      || CASE WHEN l.subcommodity_id IS NULL THEN jsonb_build_object('subcommodityName',l.subcommodity_name,'fpalCode',l.fpal_code)
        ELSE '{}'::jsonb END
      ORDER BY l.row_number) INTO rows_json FROM page l;
  END IF;
  RETURN coalesce(rows_json,'[]'::jsonb);
END $$;
--> statement-breakpoint
-- Workspace grid. FPAL only for IMBC readers (the gate has checked the actor's role and organization);
-- the manufacturer item has no fpalCode key. In Russian the KPVED and TN VED names come from the reference
-- (переходные ключи ОКЭД–КПВЭД–ТНВЭД), otherwise the book's KPVED_name is kept. Subcategory filter is by text.
CREATE OR REPLACE FUNCTION public.forecast_workspace_read(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; page_size int; page_offset int; ord text; ascending bool; q text; pub timestamptz;
  staff boolean; tn_dictionary uuid;
BEGIN
  IF jsonb_typeof(p_query) IS DISTINCT FROM 'object' OR p_query->>'expectedAccountId' IS NULL OR p_query->>'expectedOrganizationId' IS NULL THEN RAISE EXCEPTION 'Missing account scope' USING ERRCODE='PFR05'; END IF;
  gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,
    (p_query->>'expectedAccountId')::uuid,(p_query->>'expectedOrganizationId')::uuid);
  IF gate->>'status'<>'ok' THEN RETURN gate; END IF;
  staff=p_reader IN ('director','expert','administrator');
  edition=(gate#>>'{edition,id}')::uuid;
  IF p_query->>'editionId' IS NOT NULL AND (p_query->>'editionId')::uuid IS DISTINCT FROM edition THEN RAISE EXCEPTION 'Forecast edition changed' USING ERRCODE='PFR04'; END IF;
  page_size=coalesce((p_query->>'size')::integer,10);page_offset=coalesce((p_query->>'offset')::integer,0);
  ord=coalesce(p_query->>'sort','row');ascending=coalesce(p_query->>'direction','asc')='asc';q=lower(nullif(p_query->>'q',''));
  IF page_size NOT BETWEEN 1 AND 100 OR page_offset<0 OR (page_offset>0 AND p_query->>'editionId' IS NULL) OR ord NOT IN ('row','group','commodity','subcommodity','description','kpved','kpvedName','tnVed','quantity','unit')
    OR coalesce(p_query->>'direction','asc') NOT IN ('asc','desc') THEN RAISE EXCEPTION 'Invalid forecast window' USING ERRCODE='22023'; END IF;
  IF edition IS NULL THEN RETURN jsonb_build_object('status','ok','edition',null,'items','[]'::jsonb,'total',0,'offset',page_offset,'limit',page_size); END IF;
  SELECT published_at INTO STRICT pub FROM public.forecast_version WHERE id=edition;
  SELECT id INTO tn_dictionary FROM public.dictionary WHERE code='tn_ved';
  WITH mapping AS MATERIALIZED(
    SELECT DISTINCT f.subcommodity_id,t.id AS type_id,g.id AS group_id,coalesce(public.forecast_local_label(
      jsonb_build_object('names',(SELECT jsonb_object_agg(tr.language::text,tr.name) FROM public.dictionary_entry_translation tr WHERE tr.dictionary_entry_id=g.id)),p_locale),g.code) AS group_name
    FROM public.forecast_classification f
    JOIN public.dictionary_entry t ON t.id=f.commodity_type_id AND t.retired_at IS NULL
    JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
    JOIN public.dictionary_entry g ON g.id=t.parent_entry_id AND g.retired_at IS NULL
    JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
  ), groupset AS MATERIALIZED(
    SELECT m.subcommodity_id,jsonb_agg(jsonb_build_object('id',m.group_id,'name',m.group_name) ORDER BY m.group_name,m.group_id) AS list,
      string_agg(m.group_name,', ' ORDER BY m.group_name,m.group_id) AS print FROM (SELECT DISTINCT subcommodity_id,group_id,group_name FROM mapping) m GROUP BY m.subcommodity_id
  ), published AS (
    SELECT l.version_id,l.line_id,l.kpved_code,l.tn_ved_code,l.commodity_id,l.subcommodity_id,l.unit_id,l.description,l.total_quantity,
      n.row_number,src.label AS source_group,coalesce(g.list,'[]'::jsonb) AS groups,g.print AS mapping_names,
      public.forecast_local_label(l.commodity_labels,p_locale) AS commodity,
      public.forecast_local_label(l.subcommodity_labels,p_locale) AS subcommodity,
      public.forecast_local_label(l.unit_labels,p_locale) AS unit,
      CASE WHEN p_locale='ru' THEN coalesce(kr.name,l.kpved_name) ELSE l.kpved_name END AS kpved_name,
      CASE WHEN p_locale='ru' THEN tr.name END AS tn_ved_name,
      CASE WHEN staff THEN l.fpal_code END AS fpal_code
    FROM public.forecast_edition_lines l
    JOIN public.forecast_line n ON n.id=l.line_id AND n.forecast_version_id=l.version_id
    LEFT JOIN public.forecast_source_row_group src ON src.version_id=l.version_id AND src.row_number=n.row_number
    LEFT JOIN groupset g ON g.subcommodity_id=l.subcommodity_id
    LEFT JOIN public.dictionary_entry_translation kr ON p_locale='ru' AND kr.dictionary_entry_id=l.kpved_entry_id AND kr.language='ru'
    LEFT JOIN LATERAL (SELECT t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
        ON t.dictionary_entry_id=e.id AND t.language='ru'
      WHERE p_locale='ru' AND e.dictionary_id=tn_dictionary AND lower(e.code)=lower(l.tn_ved_code) AND e.retired_at IS NULL LIMIT 1) tr ON true
    WHERE l.is_current AND l.version_id=edition
  ), matches AS MATERIALIZED(
    SELECT x.*,lower(CASE ord WHEN 'group' THEN coalesce(source_group,mapping_names) WHEN 'commodity' THEN commodity WHEN 'subcommodity' THEN subcommodity
      WHEN 'description' THEN description WHEN 'kpved' THEN kpved_code WHEN 'kpvedName' THEN kpved_name WHEN 'tnVed' THEN tn_ved_code WHEN 'unit' THEN unit END) AS sort_text
    FROM published x WHERE (q IS NULL OR strpos(lower(concat_ws(' ',x.source_group,x.mapping_names,x.commodity,x.subcommodity,x.description,x.kpved_code,x.kpved_name,x.tn_ved_code,x.tn_ved_name,x.unit,x.total_quantity::text,x.fpal_code)),q)>0 OR (q ~ '^[0-9.[:space:]]+$' AND regexp_replace(q,'[^0-9]','','g')<>'' AND (strpos(regexp_replace(x.kpved_code,'[^0-9]','','g'),regexp_replace(q,'[^0-9]','','g'))>0 OR strpos(x.tn_ved_code,regexp_replace(q,'[^0-9]','','g'))>0)))
      AND (p_query->>'sourceGroup' IS NULL OR x.source_group=p_query->>'sourceGroup')
      AND (NOT p_query?'sourceGroups' OR (p_query->'sourceGroups')?x.source_group)
      AND (NOT p_query?'kpvedCodes' OR (p_query->'kpvedCodes')?x.kpved_code)
      AND (NOT p_query?'tnVedCodes' OR (p_query->'tnVedCodes')?x.tn_ved_code)
      AND (NOT p_query?'subcommodityNames' OR (p_query->'subcommodityNames')?x.subcommodity)
      AND (p_query->>'tnVedPrefix' IS NULL OR starts_with(x.tn_ved_code,p_query->>'tnVedPrefix'))
      AND (p_query->>'kpvedPrefix' IS NULL OR starts_with(lower(x.kpved_code),lower(p_query->>'kpvedPrefix')))
      AND (NOT p_query?'commodityIds' OR (p_query->'commodityIds')?x.commodity_id::text)
      AND (NOT p_query?'subcommodityIds' OR (p_query->'subcommodityIds')?x.subcommodity_id::text)
      AND (NOT p_query?'unitIds' OR (p_query->'unitIds')?x.unit_id::text)
      AND (NOT p_query?'groupIds' AND NOT p_query?'typeIds' OR EXISTS(SELECT 1 FROM mapping m WHERE m.subcommodity_id=x.subcommodity_id
        AND (NOT p_query?'groupIds' OR (p_query->'groupIds')?m.group_id::text) AND (NOT p_query?'typeIds' OR (p_query->'typeIds')?m.type_id::text)))
  ), ranked AS (
    SELECT m.*,row_number() OVER (ORDER BY CASE WHEN ascending AND ord='row' THEN row_number END,CASE WHEN NOT ascending AND ord='row' THEN row_number END DESC,
      CASE WHEN ascending AND ord='quantity' THEN total_quantity END,CASE WHEN NOT ascending AND ord='quantity' THEN total_quantity END DESC,
      CASE WHEN ascending THEN sort_text END COLLATE "C" NULLS LAST,CASE WHEN NOT ascending THEN sort_text END COLLATE "C" DESC NULLS LAST,row_number,line_id) AS pos FROM matches m
  ), page AS (
    SELECT * FROM ranked WHERE pos>page_offset AND pos<=page_offset::bigint+page_size
  )
  SELECT jsonb_build_object('status','ok','edition',jsonb_build_object('id',edition,'horizonEndYear',(gate#>>'{edition,horizonEndYear}')::int,'publishedAt',to_char(pub at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),'offset',page_offset,'limit',page_size,'total',(SELECT count(*) FROM matches),'items',
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.line_id,'kpvedCode',v.kpved_code,'kpvedName',v.kpved_name,'tnVedCode',v.tn_ved_code,'tnVedName',v.tn_ved_name,
      'commodity',jsonb_build_object('id',v.commodity_id,'name',v.commodity),'subcommodity',jsonb_build_object('id',v.subcommodity_id,'name',v.subcommodity),
      'description',v.description,'unit',jsonb_build_object('id',v.unit_id,'name',v.unit),'totalQuantity',v.total_quantity::text,
      'hasApprovedManufacturerClassification',jsonb_array_length(v.groups)>0,'sourceGroup',v.source_group,'groups',v.groups)
      || CASE WHEN staff THEN jsonb_build_object('fpalCode',v.fpal_code) ELSE '{}'::jsonb END ORDER BY v.pos)
      FROM page v),'[]'::jsonb)) INTO result;
  RETURN result;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.forecast_workspace_values(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; size int=coalesce((p_query->>'size')::int,30); skip int=coalesce((p_query->>'offset')::int,0); dimension text=p_query->>'dimension';
BEGIN
 IF p_query->>'expectedAccountId' IS NULL OR p_query->>'expectedOrganizationId' IS NULL THEN RAISE EXCEPTION 'Missing account scope' USING ERRCODE='PFR05'; END IF;
 gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,(p_query->>'expectedAccountId')::uuid,(p_query->>'expectedOrganizationId')::uuid);
 IF gate->>'status'<>'ok' THEN RETURN gate; END IF;
 edition=(gate#>>'{edition,id}')::uuid;
 IF edition IS NULL OR edition IS DISTINCT FROM (p_query->>'editionId')::uuid THEN RAISE EXCEPTION 'Forecast edition changed' USING ERRCODE='PFR04'; END IF;
 IF size NOT BETWEEN 1 AND 100 OR skip<0 OR dimension IS NULL OR dimension NOT IN ('source','kpvedCode','tnVedCode','subcommodity') THEN RAISE EXCEPTION 'Invalid forecast facet' USING ERRCODE='22023'; END IF;
 WITH source AS (
   SELECT CASE dimension WHEN 'source' THEN g.label WHEN 'kpvedCode' THEN l.kpved_code WHEN 'tnVedCode' THEN l.tn_ved_code
     WHEN 'subcommodity' THEN public.forecast_local_label(l.subcommodity_labels,p_locale) END AS label
   FROM public.forecast_edition_lines l JOIN public.forecast_line n ON n.id=l.line_id AND n.forecast_version_id=l.version_id
   LEFT JOIN public.forecast_source_row_group g ON g.version_id=l.version_id AND g.row_number=n.row_number
   WHERE l.is_current AND l.version_id=edition
 ), choices AS MATERIALIZED(SELECT DISTINCT label FROM source WHERE label IS NOT NULL AND strpos(lower(label),lower(coalesce(p_query->>'q','')))>0),
 page AS(SELECT label FROM choices ORDER BY lower(label) COLLATE "C",label COLLATE "C" OFFSET skip LIMIT size)
 SELECT jsonb_build_object('status','ok','offset',skip,'limit',size,'total',(SELECT count(*) FROM choices),'items',coalesce((SELECT jsonb_agg(label ORDER BY lower(label) COLLATE "C",label COLLATE "C") FROM page),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_book_references(uuid,uuid,jsonb,inet),
  public.forecast_intake_stage_book(uuid,uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet,jsonb,text) FROM PUBLIC;
