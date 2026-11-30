-- MAN-06: fill only the missing company display labels in the published projection.
-- Do not rewrite the verified legal information or any imported company data.
UPDATE catalog_visible c
SET name_ru = CASE WHEN btrim(c.name_ru) IN ('',c.bin) THEN btrim(o.name) ELSE c.name_ru END,
    name_en = CASE WHEN btrim(c.name_en) IN ('',c.bin)
                   THEN CASE WHEN btrim(c.name_ru) IN ('',c.bin) THEN btrim(o.name) ELSE c.name_ru END
                   ELSE c.name_en END,
    name_normalized = trim(concat_ws(' ',c.name_normalized,
        regexp_replace(translate(lower(normalize(btrim(o.name))), 'қғәіңөұүһё','кгаиноуухе'), '[^[:alnum:]]+', ' ', 'g')))
FROM organizations o
WHERE o.id=c.organization_id AND o.type='manufacturer'
  AND btrim(o.name) NOT IN ('',c.bin)
  AND (btrim(c.name_ru) IN ('',c.bin) OR btrim(c.name_en) IN ('',c.bin));
