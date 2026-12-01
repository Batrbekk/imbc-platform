-- NFR (стенд 01.12.2026): чтение опубликованного выпуска на 77 000 строк укладывается в бюджет запроса (5 с,
-- work_mem 4 МБ). Причины прежней медленности: каждая строка forecast_edition_lines трижды извлекала подпись
-- из большого jsonb forecast_publication.classification_labels (распаковка на каждое обращение), а таблица
-- forecast_workspace_read на каждый запрос заново собирала, сортировала и считала все строки выпуска.
-- Решение: при публикации выпуск один раз раскладывается в две неизменяемые проекции — подписи (по значению
-- справочника) и строки чтения с готовыми названиями на трёх языках; запрос страницы без фильтров идёт по
-- индексу номера строки, с фильтрами — по узкой выборке, страница достраивается по её идентификаторам.
-- Expand-only (NFR-06): сигнатуры прежние; прежние выпуски заполняются этой миграцией; права роли
-- приложения на новые таблицы снимаются (FPAL — только через функции чтения, GEN-08).
CREATE TABLE "forecast_edition_label" (
	"version_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"label" jsonb NOT NULL,
	"name_kk" text,
	"name_ru" text,
	"name_en" text,
	CONSTRAINT "forecast_edition_label_pk" PRIMARY KEY("version_id","entry_id")
);
--> statement-breakpoint
CREATE TABLE "forecast_edition_row" (
	"version_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"source_group" text,
	"kpved_code" text,
	"kpved_name" text,
	"kpved_entry_id" uuid,
	"tn_ved_code" text NOT NULL,
	"commodity_id" uuid NOT NULL,
	"subcommodity_id" uuid,
	"unit_id" uuid NOT NULL,
	"description" text NOT NULL,
	"total_quantity" numeric NOT NULL,
	"fpal_code" text,
	"commodity_kk" text, "commodity_ru" text, "commodity_en" text,
	"subcommodity_kk" text, "subcommodity_ru" text, "subcommodity_en" text,
	"unit_kk" text, "unit_ru" text, "unit_en" text,
	"search_text" text NOT NULL,
	CONSTRAINT "forecast_edition_row_pk" PRIMARY KEY("version_id","line_id")
);
--> statement-breakpoint
ALTER TABLE "forecast_edition_label" ADD CONSTRAINT "forecast_edition_label_version_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id");
--> statement-breakpoint
ALTER TABLE "forecast_edition_row" ADD CONSTRAINT "forecast_edition_row_version_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id");
--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_edition_row_order_uq" ON "forecast_edition_row" ("version_id","row_number");
--> statement-breakpoint
CREATE TABLE "forecast_edition_summary" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"row_count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "forecast_edition_summary" ADD CONSTRAINT "forecast_edition_summary_version_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id");
--> statement-breakpoint
REVOKE ALL ON public.forecast_edition_label,public.forecast_edition_row,public.forecast_edition_summary FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER forecast_edition_label_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_edition_label
  FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_edition_row_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_edition_row
  FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_edition_summary_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_edition_summary
  FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
-- One immutable projection per publication record, from its frozen labels and its sealed lines.
CREATE FUNCTION public.forecast_project_edition(p_version uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE labels jsonb; BEGIN
  IF EXISTS(SELECT 1 FROM public.forecast_edition_summary s WHERE s.version_id=p_version) THEN RETURN; END IF;
  SELECT p.classification_labels INTO STRICT labels FROM public.forecast_publication p WHERE p.version_id=p_version;
  INSERT INTO public.forecast_edition_label(version_id,entry_id,label,name_kk,name_ru,name_en)
  SELECT p_version,j.key::uuid,j.value,public.forecast_local_label(j.value,'kk'),public.forecast_local_label(j.value,'ru'),
    public.forecast_local_label(j.value,'en')
  FROM jsonb_each(labels) j;
  INSERT INTO public.forecast_edition_row(version_id,line_id,row_number,source_group,kpved_code,kpved_name,kpved_entry_id,tn_ved_code,
    commodity_id,subcommodity_id,unit_id,description,total_quantity,fpal_code,commodity_kk,commodity_ru,commodity_en,
    subcommodity_kk,subcommodity_ru,subcommodity_en,unit_kk,unit_ru,unit_en,search_text)
  SELECT p_version,l.id,l.row_number,g.label,l.kpved_code,l.kpved_name,l.kpved_entry_id,l.tn_ved_code,
    l.commodity_id,l.subcommodity_id,l.unit_id,l.description,l.total_quantity,l.fpal_code,
    c.name_kk,c.name_ru,c.name_en,
    coalesce(s.name_kk,l.subcommodity_name),coalesce(s.name_ru,l.subcommodity_name),coalesce(s.name_en,l.subcommodity_name),
    u.name_kk,u.name_ru,u.name_en,
    -- Locale-independent words of the row; localized names, FPAL and reference names are matched separately.
    lower(concat_ws(' ',g.label,l.description,l.kpved_code,l.kpved_name,l.tn_ved_code,l.total_quantity::text))
  FROM public.forecast_line l
  LEFT JOIN public.forecast_source_row_group g ON g.version_id=l.forecast_version_id AND g.row_number=l.row_number
  LEFT JOIN public.forecast_edition_label c ON c.version_id=p_version AND c.entry_id=l.commodity_id
  LEFT JOIN public.forecast_edition_label s ON s.version_id=p_version AND s.entry_id=l.subcommodity_id
  LEFT JOIN public.forecast_edition_label u ON u.version_id=p_version AND u.entry_id=l.unit_id
  WHERE l.forecast_version_id=p_version;
  INSERT INTO public.forecast_edition_summary(version_id,row_count)
  SELECT p_version,count(*)::int FROM public.forecast_edition_row r WHERE r.version_id=p_version;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_project_publication() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.forecast_project_edition(NEW.version_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_publication_projection AFTER INSERT ON public.forecast_publication
  FOR EACH ROW EXECUTE FUNCTION public.forecast_project_publication();
--> statement-breakpoint
DO $$ DECLARE v uuid; BEGIN
  FOR v IN SELECT p.version_id FROM public.forecast_publication p ORDER BY p.published_at LOOP
    PERFORM public.forecast_project_edition(v);
  END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_project_edition(uuid),public.forecast_project_publication() FROM PUBLIC;
--> statement-breakpoint
-- Same columns; the labels now come from the small per-entry projection instead of the large jsonb.
CREATE OR REPLACE VIEW public.forecast_edition_lines WITH (security_barrier=true) AS
SELECT v.id AS version_id,v.is_current,v.horizon_end_year,l.id AS line_id,l.kpved_code,l.kpved_name,l.tn_ved_code,
  l.commodity_id,l.subcommodity_id,l.unit_id,l.description,l.total_quantity,
  c.label AS commodity_labels,
  CASE WHEN l.subcommodity_id IS NULL THEN jsonb_build_object('code',l.subcommodity_name,'names','{}'::jsonb)
    ELSE s.label END AS subcommodity_labels,
  u.label AS unit_labels,
  l.subcommodity_name,l.fpal_code,l.kpved_entry_id
FROM public.forecast_publication p JOIN public.forecast_version v ON v.id=p.version_id AND v.published_at=p.published_at
  AND v.published_by=p.actor_id JOIN public.forecast_line l ON l.forecast_version_id=v.id
  LEFT JOIN public.forecast_edition_label c ON c.version_id=v.id AND c.entry_id=l.commodity_id
  LEFT JOIN public.forecast_edition_label s ON s.version_id=v.id AND s.entry_id=l.subcommodity_id
  LEFT JOIN public.forecast_edition_label u ON u.version_id=v.id AND u.entry_id=l.unit_id;
--> statement-breakpoint
-- Workspace grid on the projection. Authority, identity, edition binding and the response are unchanged;
-- FPAL only for IMBC readers, Russian KPVED/TN VED names from the reference in the Russian interface.
CREATE OR REPLACE FUNCTION public.forecast_workspace_read(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; page_size int; page_offset int; ord text; ascending bool; q text; pub timestamptz;
  staff boolean; tn_dictionary uuid; filtered boolean; total bigint; ids uuid[]; digits text;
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
  digits=CASE WHEN q ~ '^[0-9.[:space:]]+$' THEN nullif(regexp_replace(q,'[^0-9]','','g'),'') END;
  filtered=q IS NOT NULL OR p_query ?| ARRAY['sourceGroup','sourceGroups','kpvedCodes','tnVedCodes','subcommodityNames','tnVedPrefix',
    'kpvedPrefix','commodityIds','subcommodityIds','unitIds','groupIds','typeIds'];

  IF NOT filtered AND ord='row' AND ascending THEN
    -- The whole edition in source order: the row-number index and the stored count.
    SELECT s.row_count INTO total FROM public.forecast_edition_summary s WHERE s.version_id=edition;
    SELECT array_agg(x.line_id ORDER BY x.k) INTO ids FROM (
      SELECT r.line_id,row_number() OVER () AS k FROM (
        SELECT r0.line_id FROM public.forecast_edition_row r0 WHERE r0.version_id=edition
          ORDER BY r0.row_number OFFSET page_offset LIMIT page_size) r
    ) x;
  ELSE
    WITH mapping AS MATERIALIZED(
      SELECT DISTINCT f.subcommodity_id,t.id AS type_id,g.id AS group_id,coalesce(public.forecast_local_label(
        jsonb_build_object('names',(SELECT jsonb_object_agg(tr.language::text,tr.name) FROM public.dictionary_entry_translation tr WHERE tr.dictionary_entry_id=g.id)),p_locale),g.code) AS group_name
      FROM public.forecast_classification f
      JOIN public.dictionary_entry t ON t.id=f.commodity_type_id AND t.retired_at IS NULL
      JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
      JOIN public.dictionary_entry g ON g.id=t.parent_entry_id AND g.retired_at IS NULL
      JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
    ), groupset AS MATERIALIZED(
      SELECT m.subcommodity_id,string_agg(m.group_name,', ' ORDER BY m.group_name,m.group_id) AS print
      FROM (SELECT DISTINCT subcommodity_id,group_id,group_name FROM mapping) m GROUP BY m.subcommodity_id
    ), tn AS MATERIALIZED(
      SELECT lower(e.code) AS code,t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
        ON t.dictionary_entry_id=e.id AND t.language='ru'
      WHERE p_locale='ru' AND q IS NOT NULL AND e.dictionary_id=tn_dictionary AND e.retired_at IS NULL
    ), named AS (
      SELECT r.line_id,r.row_number,r.total_quantity,r.source_group,r.kpved_code,r.tn_ved_code,r.description,r.fpal_code,r.search_text,
        r.commodity_id,r.subcommodity_id,r.unit_id,g.print AS mapping_names,
        CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END AS commodity,
        CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END AS subcommodity,
        CASE p_locale WHEN 'kk' THEN r.unit_kk WHEN 'ru' THEN r.unit_ru ELSE r.unit_en END AS unit,
        CASE WHEN p_locale='ru' THEN coalesce(kr.name,r.kpved_name) ELSE r.kpved_name END AS kpved_name,
        tn.name AS tn_ved_name
      FROM public.forecast_edition_row r
      LEFT JOIN groupset g ON g.subcommodity_id=r.subcommodity_id
      LEFT JOIN public.dictionary_entry_translation kr ON p_locale='ru' AND kr.dictionary_entry_id=r.kpved_entry_id AND kr.language='ru'
      LEFT JOIN tn ON tn.code=lower(r.tn_ved_code)
      WHERE r.version_id=edition
    ), matches AS MATERIALIZED(
      SELECT x.line_id,x.row_number,x.total_quantity,
        lower(CASE ord WHEN 'group' THEN coalesce(x.source_group,x.mapping_names) WHEN 'commodity' THEN x.commodity WHEN 'subcommodity' THEN x.subcommodity
          WHEN 'description' THEN x.description WHEN 'kpved' THEN x.kpved_code WHEN 'kpvedName' THEN x.kpved_name WHEN 'tnVed' THEN x.tn_ved_code WHEN 'unit' THEN x.unit END) AS sort_text
      FROM named x
      WHERE (q IS NULL OR strpos(x.search_text,q)>0 OR strpos(lower(x.commodity),q)>0 OR strpos(lower(x.subcommodity),q)>0
          OR strpos(lower(x.unit),q)>0 OR strpos(lower(x.kpved_name),q)>0 OR strpos(lower(x.tn_ved_name),q)>0 OR strpos(lower(x.mapping_names),q)>0
          OR (staff AND strpos(lower(x.fpal_code),q)>0)
          OR (digits IS NOT NULL AND (strpos(regexp_replace(x.kpved_code,'[^0-9]','','g'),digits)>0 OR strpos(x.tn_ved_code,digits)>0)))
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
    ), page AS (
      SELECT m.line_id,row_number() OVER () AS k FROM (
        SELECT m0.line_id FROM matches m0 ORDER BY CASE WHEN ascending AND ord='row' THEN m0.row_number END,CASE WHEN NOT ascending AND ord='row' THEN m0.row_number END DESC,
          CASE WHEN ascending AND ord='quantity' THEN m0.total_quantity END,CASE WHEN NOT ascending AND ord='quantity' THEN m0.total_quantity END DESC,
          CASE WHEN ascending THEN m0.sort_text END COLLATE "C" NULLS LAST,CASE WHEN NOT ascending THEN m0.sort_text END COLLATE "C" DESC NULLS LAST,m0.row_number,m0.line_id
        OFFSET page_offset LIMIT page_size) m
    )
    SELECT (SELECT count(*) FROM matches),(SELECT array_agg(p.line_id ORDER BY p.k) FROM page p) INTO total,ids;
  END IF;

  -- The page itself: at most 100 rows, with display names and live classification groups.
  WITH mapping AS MATERIALIZED(
    SELECT DISTINCT f.subcommodity_id,g.id AS group_id,coalesce(public.forecast_local_label(
      jsonb_build_object('names',(SELECT jsonb_object_agg(tr.language::text,tr.name) FROM public.dictionary_entry_translation tr WHERE tr.dictionary_entry_id=g.id)),p_locale),g.code) AS group_name
    FROM public.forecast_classification f
    JOIN public.dictionary_entry t ON t.id=f.commodity_type_id AND t.retired_at IS NULL
    JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
    JOIN public.dictionary_entry g ON g.id=t.parent_entry_id AND g.retired_at IS NULL
    JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
    WHERE f.subcommodity_id IN (SELECT r.subcommodity_id FROM public.forecast_edition_row r WHERE r.version_id=edition AND r.line_id=ANY(ids))
  ), groupset AS (
    SELECT m.subcommodity_id,jsonb_agg(jsonb_build_object('id',m.group_id,'name',m.group_name) ORDER BY m.group_name,m.group_id) AS list
    FROM mapping m GROUP BY m.subcommodity_id
  )
  SELECT jsonb_build_object('status','ok','edition',jsonb_build_object('id',edition,'horizonEndYear',(gate#>>'{edition,horizonEndYear}')::int,'publishedAt',to_char(pub at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),'offset',page_offset,'limit',page_size,'total',coalesce(total,0),'items',
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.line_id,'kpvedCode',r.kpved_code,
      'kpvedName',CASE WHEN p_locale='ru' THEN coalesce(kr.name,r.kpved_name) ELSE r.kpved_name END,'tnVedCode',r.tn_ved_code,
      'tnVedName',CASE WHEN p_locale='ru' THEN (SELECT t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
          ON t.dictionary_entry_id=e.id AND t.language='ru'
        WHERE e.dictionary_id=tn_dictionary AND lower(e.code)=lower(r.tn_ved_code) AND e.retired_at IS NULL LIMIT 1) END,
      'commodity',jsonb_build_object('id',r.commodity_id,'name',CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END),
      'subcommodity',jsonb_build_object('id',r.subcommodity_id,'name',CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END),
      'description',r.description,'unit',jsonb_build_object('id',r.unit_id,'name',CASE p_locale WHEN 'kk' THEN r.unit_kk WHEN 'ru' THEN r.unit_ru ELSE r.unit_en END),
      'totalQuantity',r.total_quantity::text,
      'hasApprovedManufacturerClassification',coalesce(jsonb_array_length(g.list),0)>0,'sourceGroup',r.source_group,'groups',coalesce(g.list,'[]'::jsonb))
      || CASE WHEN staff THEN jsonb_build_object('fpalCode',r.fpal_code) ELSE '{}'::jsonb END ORDER BY u.k)
      FROM unnest(coalesce(ids,'{}'::uuid[])) WITH ORDINALITY u(id,k)
      JOIN public.forecast_edition_row r ON r.version_id=edition AND r.line_id=u.id
      LEFT JOIN groupset g ON g.subcommodity_id=r.subcommodity_id
      LEFT JOIN public.dictionary_entry_translation kr ON p_locale='ru' AND kr.dictionary_entry_id=r.kpved_entry_id AND kr.language='ru'),'[]'::jsonb)) INTO result;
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
 WITH choices AS MATERIALIZED(
   SELECT DISTINCT x.label FROM (
     SELECT CASE dimension WHEN 'source' THEN r.source_group WHEN 'kpvedCode' THEN r.kpved_code WHEN 'tnVedCode' THEN r.tn_ved_code
       ELSE CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END END AS label
     FROM public.forecast_edition_row r WHERE r.version_id=edition) x
   WHERE x.label IS NOT NULL AND strpos(lower(x.label),lower(coalesce(p_query->>'q','')))>0
 ), page AS(SELECT label FROM choices ORDER BY lower(label) COLLATE "C",label COLLATE "C" OFFSET skip LIMIT size)
 SELECT jsonb_build_object('status','ok','offset',skip,'limit',size,'total',(SELECT count(*) FROM choices),'items',coalesce((SELECT jsonb_agg(label ORDER BY lower(label) COLLATE "C",label COLLATE "C") FROM page),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
--> statement-breakpoint
-- Commodity documents: the label from the per-entry projection instead of the large jsonb.
CREATE OR REPLACE FUNCTION public.portal_forecast_items(v uuid,lang text,staff boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH used AS (SELECT DISTINCT commodity_id AS c FROM public.forecast_line WHERE forecast_version_id=v), grouped AS (
 SELECT x.c,coalesce(CASE lang WHEN 'kk' THEN el.name_kk WHEN 'ru' THEN el.name_ru WHEN 'en' THEN el.name_en END,t.name,e.code) label,
 f.id file_id,f.original_name,f.byte_size,coalesce(o.id IS NOT NULL AND o.purge_requested_at IS NULL AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast' AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL,false) AS available
 FROM used x JOIN public.dictionary_entry e ON e.id=x.c LEFT JOIN public.dictionary_entry_translation t ON t.dictionary_entry_id=e.id AND t.language::text=lang
 LEFT JOIN public.forecast_edition_label el ON el.version_id=v AND el.entry_id=x.c LEFT JOIN public.portal_forecast_document d ON d.version_id=v AND d.commodity_id=x.c
 LEFT JOIN public.file_version f ON f.id=d.file_version_id AND f.file_object_id=d.file_object_id LEFT JOIN public.file_object o ON o.id=d.file_object_id)
 SELECT coalesce(jsonb_agg(jsonb_build_object('commodityId',c,'label',label,'available',available)||CASE WHEN staff THEN jsonb_build_object('document',CASE WHEN available THEN jsonb_build_object('fileVersionId',file_id,'name',original_name,'sizeBytes',byte_size) ELSE NULL END) ELSE '{}'::jsonb END ORDER BY label COLLATE "C",c),'[]'::jsonb) FROM grouped
$$;
