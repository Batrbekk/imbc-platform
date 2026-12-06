import pg from 'pg';

export async function applyForecastIntakeGrants(
  client: pg.PoolClient,
  role: string,
) {
  if (
    !(
      await client.query(
        "select to_regclass('forecast_intake_source') is not null present",
      )
    ).rows[0]?.present
  )
    return;
  const name = pg.escapeIdentifier(role);
  await client.query(`revoke all on forecast_intake_source from ${name}`);
  if (
    (
      await client.query(
        "select to_regclass('public.forecast_preparation_approval') is not null present",
      )
    ).rows[0]?.present
  ) {
    await client.query(
      `revoke all on forecast_preparation_approval from ${name}`,
    );
    await client.query(
      `revoke execute on function forecast_intake_reference(uuid,uuid,jsonb) from ${name}`,
    );
    await client.query(`grant execute on function forecast_preparation_reference(uuid,uuid,text,integer,jsonb),
      forecast_preparation_approve(uuid,uuid,text,integer,integer,jsonb,text,text,inet),
      forecast_preparation_codes(uuid,uuid,uuid,text,integer,integer,jsonb),
      forecast_intake_lookup(uuid,uuid,uuid,text,integer,integer,jsonb),
      forecast_intake_stage(uuid,uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet) to ${name}`);
    if (
      (
        await client.query(
          "select to_regclass('public.forecast_publication') is not null present",
        )
      ).rows[0]?.present
    ) {
      await client.query(
        `revoke all on public.forecast_row_resolution,public.forecast_publication,public.forecast_edition_lines from ${name}`,
      );
      await client.query(`grant execute on function public.forecast_review_rows(uuid,uuid,uuid,int,int,boolean),
        public.forecast_decide_row(uuid,uuid,uuid,int,uuid,text,text,text,jsonb,inet),
        public.forecast_preview_edition(uuid,uuid,uuid),
        public.forecast_publish_edition(uuid,uuid,uuid,uuid,uuid,text,text,inet) to ${name}`);
      const { rows } = await client.query<{ enabled: boolean }>(
        "select to_regprocedure('public.forecast_manufacturer_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)') is not null as enabled",
      );
      if (rows[0]?.enabled)
        await client.query(`grant execute on function public.forecast_manufacturer_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid) to ${name}`);
      const options = await client.query<{ enabled: boolean }>(
        "select to_regprocedure('public.forecast_manufacturer_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text)') is not null as enabled",
      );
      if (options.rows[0]?.enabled)
        await client.query(`grant execute on function public.forecast_manufacturer_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) to ${name}`);
      const director = await client.query<{ enabled: boolean }>(
        "select to_regprocedure('public.forecast_director_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)') is not null as enabled",
      );
      if (director.rows[0]?.enabled) {
        await client.query(`revoke all on function public.forecast_read_catalog(text,uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid),
          public.forecast_read_catalog_options(text,uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) from ${name}`);
        await client.query(`grant execute on function public.forecast_director_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid),
          public.forecast_director_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) to ${name}`);
      }
      const publishedStaff = await client.query<{ enabled: boolean }>(
        "select to_regprocedure('public.forecast_expert_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)') is not null as enabled",
      );
      if (publishedStaff.rows[0]?.enabled) {
        await client.query(`grant execute on function
          public.forecast_expert_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid),
          public.forecast_expert_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text),
          public.forecast_administrator_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid),
          public.forecast_administrator_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) to ${name}`);
      }
      const grid = await client.query<{enabled:boolean}>("select to_regprocedure('public.forecast_workspace_read(text,uuid,uuid,text,jsonb)') is not null as enabled");
      if(grid.rows[0]?.enabled) await client.query(`revoke all privileges on public.forecast_source_row_group from ${name}; grant execute on function public.forecast_workspace_read(text,uuid,uuid,text,jsonb),
        public.forecast_workspace_values(text,uuid,uuid,text,jsonb),public.forecast_intake_stage_with_groups(uuid,uuid,uuid,text,int,int,jsonb,jsonb,jsonb,jsonb,inet,jsonb) to ${name}`);
      // FC-10, решение IMBC 01.12.2026 (0112): справочники книги и её загрузка.
      const book = await client.query<{enabled:boolean}>("select to_regprocedure('public.forecast_intake_stage_book(uuid,uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet,jsonb,text)') is not null as enabled");
      if(book.rows[0]?.enabled) await client.query(`grant execute on function public.forecast_book_references(uuid,uuid,jsonb,inet),
        public.forecast_intake_stage_book(uuid,uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet,jsonb,text) to ${name}`);
      const portal = await client.query<{ present: boolean }>("select to_regclass('public.portal_forecast_release') is not null present");
      if (portal.rows[0]?.present) {
        await client.query(`revoke all on public.portal_forecast_document, public.portal_forecast_edition, public.portal_forecast_release, public.portal_forecast_release_number_seq from ${name};
          revoke all on function public.forecast_publish_edition(uuid,uuid,uuid,uuid,uuid,text,text,inet),public.portal_forecast_items(uuid,text,boolean),public.portal_forecast_require_files(uuid),public.portal_forecast_release_row(public.portal_forecast_release,uuid) from ${name};
          grant execute on function public.portal_forecast_save(uuid,uuid,uuid,int,text,text,inet),public.portal_forecast_bind(uuid,uuid,uuid,uuid,uuid,int,inet),public.portal_forecast_publish(uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,inet),public.portal_forecast_restore(uuid,uuid,uuid,uuid,uuid,text,inet),public.portal_forecast_admin_desk(uuid,uuid,uuid,text),public.portal_forecast_history(uuid,uuid,int),public.portal_forecast_documents(text,uuid,uuid,text,uuid,uuid) to ${name}`);
      }
      // NFR, стенд 01.12.2026 (0114): проекция выпуска читается только функциями чтения (FPAL — GEN-08).
      if ((await client.query("select to_regclass('public.forecast_edition_row') is not null present")).rows[0]?.present)
        await client.query(`revoke all on public.forecast_edition_label, public.forecast_edition_row, public.forecast_edition_summary from ${name}`);
      // ADM-12–14, решение владельца 01.12.2026 (0113): PDF к категории опубликованного выпуска — позже.
      if ((await client.query("select to_regprocedure('public.portal_forecast_attach_published(uuid,uuid,uuid,uuid,uuid,inet)') is not null present")).rows[0]?.present)
        await client.query(`grant execute on function public.portal_forecast_attach_published(uuid,uuid,uuid,uuid,uuid,inet) to ${name}`);
      // A-22 (0128): «Отменить импорт» — only through the function; the discard ledger is not readable directly.
      if ((await client.query("select to_regprocedure('public.portal_forecast_discard(uuid,uuid,uuid,inet)') is not null present")).rows[0]?.present)
        await client.query(`revoke all on public.forecast_draft_discard from ${name};
          grant execute on function public.portal_forecast_discard(uuid,uuid,uuid,inet) to ${name}`);
      if ((await client.query("select to_regprocedure('public.forecast_document_references_file(uuid)') is not null present")).rows[0]?.present)
        await client.query(`grant execute on function public.forecast_document_references_file(uuid) to ${name}`);
      const adminWorkspace = await client.query<{ enabled: boolean }>(
        "select to_regprocedure('public.forecast_admin_versions(uuid,uuid,uuid,integer)') is not null as enabled",
      );
      if (adminWorkspace.rows[0]?.enabled)
        await client.query(`grant execute on function public.forecast_admin_versions(uuid,uuid,uuid,integer),
          public.forecast_admin_version_detail(uuid,uuid,uuid),public.forecast_admin_correction_evidence(uuid,uuid,uuid,integer,jsonb),
          public.forecast_admin_correction_options(uuid,uuid,uuid,text,uuid,text,text),
          public.forecast_admin_decide_correction(uuid,uuid,uuid,integer,uuid,text,text,jsonb,boolean,inet) to ${name}`);
    }
    return;
  }
  await client.query(`grant execute on function forecast_intake_lookup(uuid,uuid,text,integer,jsonb),
    forecast_intake_reference(uuid,uuid,jsonb),
    forecast_intake_stage(uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet) to ${name}`);
}
