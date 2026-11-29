-- No generic data path. The application role cannot write the annual programme roster.
-- psql gates below are set only by the two guarded launchers. No environment credentials are read here.
\set ON_ERROR_STOP on
\if :{?probe_only}
\else
\set probe_only false
\endif
begin;
set local lock_timeout='3s';
set local statement_timeout='12s';
\if :verify_only
set transaction read only;
\endif
select set_config('portal_qa.verify_only', :'verify_only',true);
select set_config('portal_qa.include_roster', :'include_roster',true);
select set_config('portal_qa.probe_only', :'probe_only',true);
do $qa$
declare f record; d uuid; p uuid; actual record; translated jsonb; got_count int;
  verify_only boolean:= current_setting('portal_qa.verify_only')::boolean;
  roster boolean:= current_setting('portal_qa.include_roster')::boolean;
  probe boolean:= current_setting('portal_qa.probe_only')::boolean;
begin
  if current_database()<>'imbc' or current_user<>'imbc' or exists(select from user_accounts where email !~* '@[^@]+[.]local$') then
    raise exception 'unsafe database'; end if;
  if extract(year from current_timestamp at time zone 'Asia/Almaty')<>2026 then raise exception 'fixture edition expired';end if;
  if not pg_try_advisory_xact_lock(20261129,619) then raise exception 'fixture busy';end if;
  select id into strict d from dictionary where code='commodity_type';
  for f in select * from (values
    ('bd88b183-a11c-4ec7-9dd0-000000000010'::uuid,'qa_synthetic_alpha_v1','A','QA synthetic Alpha','QA тестовый вид Alpha','QA сынақ түрі Alpha'),
    ('bd88b183-a11c-4ec7-9dd0-000000000011'::uuid,'qa_synthetic_beta_v1','B','QA synthetic Beta','QA тестовый вид Beta','QA сынақ түрі Beta')
    ) v(id,code,group_code,en,ru,kk) loop
    select e.id into strict p from dictionary_entry e join dictionary g on g.id=e.dictionary_id
      where g.code='commodity_group' and e.code=f.group_code and e.retired_at is null;
    if not exists(select from dictionary_entry where id=f.id or (dictionary_id=d and lower(code)=f.code)) then
      if probe and verify_only then continue;end if;
      if verify_only then raise exception 'fixture type absent';end if;
      insert into dictionary_entry(id,dictionary_id,code,parent_entry_id) values (f.id,d,f.code,p);
      insert into dictionary_entry_translation(dictionary_entry_id,language,name) values (f.id,'en',f.en),(f.id,'ru',f.ru),(f.id,'kk',f.kk);
    end if;
    select * into strict actual from dictionary_entry where id=f.id or (dictionary_id=d and lower(code)=f.code);
    if actual.id is distinct from f.id or actual.dictionary_id is distinct from d or actual.code is distinct from f.code
      or actual.parent_entry_id is distinct from p or actual.retired_at is not null then raise exception 'type collision';end if;
    select jsonb_object_agg(language,name) into translated from dictionary_entry_translation where dictionary_entry_id=f.id;
    if translated is distinct from jsonb_build_object('en',f.en,'ru',f.ru,'kk',f.kk) then raise exception 'type translations changed';end if;
  end loop;
  if roster then
    if extract(year from current_timestamp at time zone 'Asia/Almaty')<>2026 then raise exception 'fixture edition expired';end if;
    for f in select * from (values ('bd88b183-a11c-4ec7-9dd0-000000000101'::uuid,'bd88b183-a11c-4ec7-9dd0-000000000102'::uuid,'999999990101','Portal QA SYNTHETIC Alpha','under_assessment'),
      ('bd88b183-a11c-4ec7-9dd0-000000000201'::uuid,'bd88b183-a11c-4ec7-9dd0-000000000202'::uuid,'999999990201','Portal QA SYNTHETIC Beta','in_implementation')) t(org,profile,bin,name,status) loop
      select count(*) into got_count from organizations o join catalog_visible c on c.organization_id=o.id where o.id=f.org and o.name=f.name and o.bin=f.bin and o.type='manufacturer'
        and c.profile_id=f.profile and catalog_projection_current(c.profile_id);
      if got_count<>1 then raise exception 'missing exact synthetic publication';end if;
      if not exists(select from agar_program_participant where program_year=2026 and profile_id=f.profile) then
        if verify_only then raise exception 'fixture roster absent';end if;
        insert into agar_program_participant(program_year,profile_id,tier_at_entry,status,source_reference)
          values(2026,f.profile,3,f.status,'Portal QA SYNTHETIC v1 (2026); no real participant');
      end if;
      if not exists(select from agar_program_participant where program_year=2026 and profile_id=f.profile and tier_at_entry=3 and status=f.status
        and source_reference='Portal QA SYNTHETIC v1 (2026); no real participant') then raise exception 'roster collision';end if;
    end loop;
  end if;
end
$qa$;
commit;
