import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { expect, test } from 'vitest';
import { AuditService } from '../../src/common/audit.service.js';
import { AgarCdpPublicationService } from '../../src/modules/agar-cdp/agar-cdp-publication.service.js';
import { AgarCdpService } from '../../src/modules/agar-cdp/agar-cdp.service.js';
import { seedSubmissionProfile } from '../support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from '../support/verified-fixture.js';

const project = 'imbc-portal-verification';
const postgres = project + '-postgres-1';
const worker = project + '-worker-1';
const fixturePrefix = 'Portal QA synthetic ';
const rows = [
  { key: 'north', bin: '991129990001', name: 'North', region: 'KZ-ALA', types: ['qa_fasteners', 'qa_fasteners', 'qa_motors'] },
  { key: 'west', bin: '991129990002', name: 'West', region: 'KZ-ATY', types: ['qa_motors', 'qa_motors'] },
  { key: 'sleeping', bin: '991129990003', name: 'Sleeping', region: 'KZ-PAV', types: ['qa_fasteners'] },
  { key: 'draft', bin: '991129990004', name: 'Draft', region: 'KZ-PAV', types: ['qa_fasteners'] },
] as const;
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

test('populate the explicitly local verification Compose with a synthetic catalog, surveys and annual AGAR roster', async () => {
  // Opt in twice: explicit config and exact loopback-only Docker Desktop project. No endpoint or password accepted from caller.
  expect(process.env.IMBC_POPULATE_LOCAL_CATALOG).toBe('1');
  expect(process.env.DOCKER_HOST !== undefined || process.env.DOCKER_CONTEXT !== undefined).toBe(false);
  expect(docker('context', 'show')).toBe('desktop-linux');
  expect(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', 'desktop-linux').startsWith('unix://')).toBe(true);
  const workspace = realpathSync(fileURLToPath(new URL('../../../../', import.meta.url)));
  const label = (container: string, key: string) => docker('inspect', '--format', '{{index .Config.Labels "' + key + '"}}', container);
  for (const container of [postgres, worker]) {
    expect(label(container, 'com.docker.compose.project')).toBe(project);
    expect(label(container, 'com.docker.compose.project.working_dir')).toBe(workspace);
  }
  expect(docker('port', project + '-nginx-1', '80/tcp')).toBe('127.0.0.1:8786');
  expect(docker('exec', worker, 'printenv', 'SMTP_URL') === 'smtp://mailpit:1025').toBe(true);
  let sidecar: string | undefined;
  let pool: pg.Pool | undefined;
  let lease: pg.PoolClient | undefined;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>> | undefined;
  const previousDatabase = process.env.TEST_DATABASE_URL;
  try {
    // Temporary TCP adapter on a random loopback port. PostgreSQL remains unpublished in Compose.
    sidecar = docker('run', '--pull=never', '--detach', '--rm', '--network', project + '_default', '--publish', '127.0.0.1::5432',
      'node:22-alpine', 'node', '-e', "const n=require('node:net');n.createServer(a=>{const b=n.connect(5432,'postgres');a.on('error',()=>b.destroy());b.on('error',()=>a.destroy());a.on('close',()=>b.destroy());b.on('close',()=>a.destroy());a.pipe(b);b.pipe(a)}).listen(5432,'0.0.0.0')");
    const endpoint = docker('port', sidecar, '5432/tcp');
    expect(endpoint).toMatch(/^127\.0\.0\.1:\d+$/);
    const url = new URL('postgres://imbc@' + endpoint + '/imbc');
    url.password = docker('exec', postgres, 'printenv', 'POSTGRES_PASSWORD');
    process.env.TEST_DATABASE_URL = url.href;
    const db = pool = new pg.Pool({ connectionString: url.href, max: 4, connectionTimeoutMillis: 5000 });
    for (let attempt = 0; !lease; attempt++) {
      try {
        lease = await db.connect();
      } catch (error) {
        if (attempt === 11) throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    await lease.query("select pg_advisory_lock(20261129, 5)");
    const readFixture = () => db.query<{ bin: string; name: string; id: string; status: string }>(
      'select o.bin,o.name,p.id,p.status from organizations o join manufacturer_profile p on p.organization_id=o.id where o.bin=any($1::text[]) order by o.bin',
      [rows.map(row => row.bin)],
    );
    const existing = (await readFixture()).rows;
    if (existing.length) {
      expect(existing.map(row => [row.bin, row.name, row.status])).toEqual(rows.map(row => [row.bin, fixturePrefix + row.name, row.key === 'draft' ? 'draft' : 'verified']));
      expect((await db.query('select count(*)::int as total from agar_program_participant where source_reference=$1', ['local-catalog-qa-v1'])).rows[0]?.total).toBe(5);
      return; // A complete fixture is already present; never overwrite or delete a partially matching profile.
    }
    expect((await db.query('select count(*)::int as total from catalog_visible')).rows[0]?.total).toBe(0);
    expect((await db.query("select count(*)::int as total from user_accounts where email not like '%.local'")).rows[0]?.total).toBe(0);
    const translations = [
      ['qa_fasteners', 'A', 'QA Fasteners', 'QA Крепёж', 'QA Бекіткіштер'],
      ['qa_motors', 'B', 'QA Motors', 'QA Двигатели', 'QA Қозғалтқыштар'],
    ];
    for (const [code, group, en, ru, kk] of translations) {
      await db.query(
        "insert into dictionary_entry(dictionary_id,code,parent_entry_id) select d.id,$1,g.id from dictionary d cross join dictionary_entry g join dictionary gd on gd.id=g.dictionary_id where d.code='commodity_type' and gd.code='commodity_group' and g.code=$2 on conflict do nothing",
        [code, group],
      );
      await db.query(
        "insert into dictionary_entry_translation(dictionary_entry_id,language,name) select e.id,t.locale,t.name from dictionary_entry e join dictionary d on d.id=e.dictionary_id cross join (values ('en'::locale,$2::text),('ru'::locale,$3::text),('kk'::locale,$4::text)) t(locale,name) where d.code='commodity_type' and e.code=$1 on conflict do nothing",
        [code, en, ru, kk],
      );
    }
    async function entry(dictionary: string, code: string) {
      const result = await db.query<{ id: string }>('select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code=$1 and e.code=$2', [dictionary, code]);
      expect(result.rowCount).toBe(1);
      return result.rows[0]!.id;
    }
    workflow = await createVerifiedFixtureWorkflow(db);
    const profiles = [];
    for (const row of rows) {
      const name = fixturePrefix + row.name;
      const org = (await db.query<{ id: string }>("insert into organizations(type,bin,name) values ('manufacturer',$1,$2) returning id", [row.bin, name])).rows[0]!.id;
      const profile = (await db.query<{ id: string }>('insert into manufacturer_profile (organization_id) values ($1) returning id', [org])).rows[0]!.id;
      const g = await seedSubmissionProfile(db, { org, profile });
      await db.query('update main_information set legal_name=$1,name_en=$1 where id=$2', [name, g.rows.main_information!.id]);
      await db.query('update production_site set region_id=$1,city=$2 where id=$3', [await entry('region', row.region), row.name, g.rows.production_site!.id]);
      const line = g.rows.product_line!;
      await db.query('update product_line set name_en=$1,name_ru=$2,commodity_type_id=$3 where id=$4', ['QA Example 1', 'QA Позиция 1', await entry('commodity_type', row.types[0]), line.id]);
      for (const [index, type] of row.types.slice(1).entries()) {
        const i = index + 2;
        const pid = (await db.query('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id', [g.profile, g.org])).rows[0].id;
        await db.query(
          "insert into product_line(section_revision_id,organization_id,identity_id,source,name_en,name_ru,commodity_type_id,tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,position_in_list) select section_revision_id,organization_id,$1,source,$2,$3,$4,tn_ved_entry_id,tn_ved_code,25,capacity_unit_id,production_site_identity_id,$5 from product_line where id=$6",
          [pid, 'QA Example ' + i, 'QA Позиция ' + i, await entry('commodity_type', type), i - 1, line.id],
        );
      }
      if (row.key === 'north') {
        const site = (await db.query('insert into production_site_identity(profile_id,organization_id) values($1,$2) returning id', [g.profile, g.org])).rows[0].id;
        await db.query("insert into production_site(main_information_id,organization_id,identity_id,address,city,region_id,position_in_list) values ($1,$2,$3,'QA Second factory','Atyrau',$4,1)", [g.rows.main_information!.id, g.org, site, await entry('region', 'KZ-ATY')]);
      }
      if (row.key !== 'draft') {
        await workflow.verify(g);
        await workflow.green(g);
      }
      if (row.key === 'north') {
        await workflow.addSurvey(g);
        const agarCdp = new AgarCdpService(db, new AuditService(workflow.db), new AgarCdpPublicationService());
        await agarCdp.create(workflow.expert, g.profile, {
          productLineIdentityId: line.identity_id,
          status: 'report_issued',
          executionPercent: '50',
          comment: 'Synthetic local QA',
          reportFileId: null,
        }, randomUUID());
      }
      if (row.key === 'sleeping') {
        // Set mirror and source together; fake no notification history or processed mail.
        await db.query("update profile_update_status set state='unresponsive',missed_quarters=2 where profile_id=$1", [g.profile]);
        await db.query('select quarterly_mirror($1)', [g.profile]);
      }
      profiles.push(g.profile);
    }
    const [north, west, sleeping, draft] = profiles;
    await db.query(
      "with t as (select extract(year from current_timestamp at time zone 'Asia/Almaty')::int as year) insert into agar_program_participant(program_year,profile_id,status,source_reference) select v.year,v.profile,v.status,'local-catalog-qa-v1' from t cross join lateral(values(t.year,$1::uuid,'under_assessment'::text),(t.year,$2::uuid,'in_implementation'),(t.year,$4::uuid,'ceased'),(t.year-1,$1::uuid,'recommendations_issued'),(t.year+1,$3::uuid,'ceased')) v(year,profile,status)",
      [north, west, sleeping, draft],
    );
    expect((await db.query('select count(*)::int as total from catalog_visible')).rows[0]?.total).toBe(3);
    expect((await db.query('select count(*)::int as total from catalog_tier3_product where profile_id=$1', [north])).rows[0]?.total).toBe(1);
  } finally {
    if (previousDatabase === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previousDatabase;
    try {
      await workflow?.close();
    } finally {
      lease?.release(true);
      try {
        await pool?.end();
      } finally {
        if (sidecar) docker('stop', '--time=1', sidecar);
      }
    }
  }
});
