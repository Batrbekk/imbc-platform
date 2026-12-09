import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import {
  ForecastIntakeService,
  forecastPreparationStatement,
} from '../src/modules/forecast/forecast-intake.service.js';
import {
  ForecastPublicationService,
  forecastPublicationStatement,
} from '../src/modules/forecast/forecast-publication.service.js';
import { ManufacturerForecastController, StaffForecastController } from '../src/modules/forecast/forecast-read.controller.js';
import { ManufacturerForecastService } from '../src/modules/forecast/forecast-read.service.js';
import { CurrentNdaService } from '../src/modules/registration/current-nda.service.js';
import { NdaPublicationService } from '../src/modules/registration/nda-publication.service.js';
import {
  absentLegacyFixtureProcesses,
  MissingLegacyFixtureStorage,
} from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp } from './support/http.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const ip = '192.0.2.40';
const exact = '3.123456789012345678901';
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const nativeArgs =
  "$1::uuid,$2::uuid,'en',null,null,null,null,null,null,null,null,2,null,null";
const nativeRead = `select public.forecast_manufacturer_read(${nativeArgs},null,null) response`;
const nativeScopedRead = `select public.forecast_manufacturer_read(${nativeArgs},$3::uuid,$4::uuid) response`;

async function workbook(horizon: number, next = false) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('consolidated');
  sheet.addRow([
    'id',
    'KPVED_code',
    'KPVED_name',
    'TNVED_code',
    'FPAL Code',
    'Commodity name',
    'sub_commodity_name',
    'Full Description',
    'Unit of Measure',
    `Total Estimated until ${horizon}`,
  ]);
  if (next) {
    sheet.addRow([
      'private-next-source',
      null,
      null,
      '848190',
      'ignore FPAL',
      'Future sealed name',
      'Future sealed subcategory',
      'New edition fitting',
      'Future unit',
      '4',
    ]);
  } else {
    sheet.addRow([
      'private-source-a',
      '001.02',
      'Synthetic KPVED selection',
      '0848199999',
      'ignore FPAL',
      'Valves',
      'Fittings',
      'First synthetic fitting %',
      'Each',
      exact,
    ]);
    sheet.addRow([
      'private-source-b',
      null,
      null,
      '0848199999',
      'ignore FPAL',
      'Valves',
      'Fittings',
      'Second synthetic fitting',
      'Each',
      exact,
    ]);
    sheet.addRow([
      'private-source-c',
      null,
      null,
      '848190',
      'ignore FPAL',
      'Pumps',
      'Casing',
      'Unmapped synthetic casing',
      'Kilogram',
      '0',
    ]);
    sheet.addRow([
      'private-withheld-source',
      null,
      null,
      '848190',
      'ignore FPAL',
      'Valves',
      'Fittings',
      'WITHHELD SYNTHETIC DESCRIPTION',
      'Unmapped unit',
      '8',
    ]);
  }
  if(horizon===2040){sheet.getCell('K1').value='Commodity_group';sheet.getCell('K2').value='Declared grouping';sheet.getCell('K4').value='Other declared group';sheet.spliceRows(5,1);}
  return Buffer.from(await book.xlsx.writeBuffer());
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'Manufacturer forecast on restricted PostgreSQL',
  () => {
    it('rechecks Verified/current linked NDA and reads only the current sealed, filtered edition', async () => {
      const owner = openTestPool();
      const role = 'forecast_reader_' + randomUUID().replaceAll('-', '');
      const roleName = pg.escapeIdentifier(role);
      let runtime: pg.Pool | undefined;
      let roleCreated = false;
      try {
        await resetDatabase(owner);
        const apply = (tag: string) =>
          applyMigrations(owner, migrations, undefined, { untilTag: tag });
        await apply('0032_file_cutover_prepare');
        const drain = absentLegacyFixtureProcesses(owner);
        await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
        await reconcileLegacyFileStorage(
          owner,
          new MissingLegacyFixtureStorage(),
          {
            filesBucket: 'read-fixture-files',
            legacyBucket: 'read-fixture-legacy',
            drain,
          },
        );
        await apply('0048_forecast_publication');

        const [imbc] = (
          await owner.query<{ id: string }>(
            "select id from organizations where type='imbc'",
          )
        ).rows;
        const [operatorOrg] = (
          await owner.query<{ id: string }>(
            "insert into organizations(type,name) values('operator','Synthetic operator') returning id",
          )
        ).rows;
        async function actor(kind: 'administrator' | 'director' | 'expert' | 'operator', org: string) {
          const email = `${kind}@forecast-read-fixture.local`;
          const [row] = (
            await owner.query<{ id: string }>(
              "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
              [org, kind, email],
            )
          ).rows;
          return {
            id: row!.id,
            organizationId: org,
            organizationType: kind === 'operator' ? 'operator' : 'imbc',
            email,
            role: kind,
            locale: 'en',
            fullName: null,
          } satisfies AuthUser;
        }
        const admin = await actor('administrator', imbc!.id);
        const director = await actor('director', imbc!.id);
        const expert = await actor('expert', imbc!.id);
        const operator = await actor('operator', operatorOrg!.id);
        const maker = await seedSubmissionProfile(owner);
        const bridge = await seedSubmissionProfile(owner);
        const draft = await seedSubmissionProfile(owner);
        const workflow = await createVerifiedFixtureWorkflow(owner);
        try {
          await workflow.verify(maker);
          await workflow.verify(bridge);
        } finally {
          await workflow.close();
        }

        await owner.query(`create role ${roleName} nologin`);
        roleCreated = true;
        await applyAppRoleGrants(owner, role);
        runtime = new pg.Pool({
          connectionString: process.env.TEST_DATABASE_URL,
          options: `-c role=${role}`,
          max: 8,
        });
        const db = drizzle(runtime, { schema, casing: 'snake_case' });
        const audit = new AuditService(db);
        const forecast = new ManufacturerForecastService(db, audit);
        const intake = new ForecastIntakeService(runtime, audit);
        const publications = new ForecastPublicationService(runtime, audit);
        const nda = new CurrentNdaService(runtime, audit);
        const legal = new NdaPublicationService(runtime, audit);

        const nda1 = await legal.publish(
          admin,
          {
            operationKey: randomUUID(),
            previousVersionNumber: null,
            body: 'Synthetic NDA first version only.',
          },
          ip,
        );
        await nda.accept(
          maker.actor,
          { versionNumber: nda1.versionNumber, accepted: true },
          ip,
        );
        await nda.accept(
          draft.actor,
          { versionNumber: nda1.versionNumber, accepted: true },
          ip,
        );
        await owner.query(
          'insert into nda_acceptance(profile_id,organization_id,nda_version_id,accepted_at,ip_address) values($1,$2,$3,now(),$4)',
          [bridge.profile, bridge.org, nda1.id, ip],
        );

        async function dictionary(
          dict: string,
          code: string,
          parent: string | null = null,
        ) {
          const [row] = (
            await owner.query<{ id: string }>(
              'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
              [dict, code, parent],
            )
          ).rows;
          return row!.id;
        }
        const valves = await dictionary('forecast_commodity', 'read-valves');
        const pumps = await dictionary('forecast_commodity', 'read-pumps');
        const futureCommodity = await dictionary(
          'forecast_commodity',
          'read-future-commodity',
        );
        const futureSubcommodity = await dictionary(
          'forecast_subcommodity',
          'read-future-subcommodity',
          futureCommodity,
        );
        const futureUnit = await dictionary('unit', 'read-future-unit');
        const fittings = await dictionary(
          'forecast_subcommodity',
          'read-fittings',
          valves,
        );
        const casings = await dictionary(
          'forecast_subcommodity',
          'read-casings',
          pumps,
        );
        const each = await dictionary('unit', 'read-each');
        const kilogram = await dictionary('unit', 'read-kilogram');
        const kpved = await dictionary('kpved', '001.02');
        await owner.query(
          "insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'en','Valves'),($1,'ru','Клапаны'),($1,'kk','Қысым қақпақтары'),($2,'en','Fittings'),($3,'en','Pieces')",
          [valves, fittings, each],
        );
        await owner.query(
          "insert into dictionary_entry(dictionary_id,code) select id,x from dictionary cross join unnest(array['0848199999','8481909999']) x where code='tn_ved' on conflict do nothing",
        );
        const groups = new Map(
          (
            await owner.query<{ id: string; code: string }>(`
        select e.id,e.code from dictionary_entry e join dictionary d on d.id=e.dictionary_id
        where d.code='commodity_group' and e.code in ('A','B','C')
      `)
          ).rows.map(({ id, code }) => [code, id]),
        );
        const groupA =
          groups.get('A') ?? (await dictionary('commodity_group', 'A'));
        const groupB =
          groups.get('B') ?? (await dictionary('commodity_group', 'B'));
        const groupC =
          groups.get('C') ?? (await dictionary('commodity_group', 'C'));
        const typeA = await dictionary('commodity_type', 'read-type-a', groupA);
        const typeB = await dictionary('commodity_type', 'read-type-b', groupB);
        const typeC = await dictionary('commodity_type', 'read-type-c', groupC);
        await owner.query(
          'insert into forecast_classification(subcommodity_id,commodity_type_id,approved_by) values($1,$2,$3),($4,$5,$3)',
          [fittings, typeA, admin.id, futureSubcommodity, typeC],
        );
        const approvedAliases = {
          commodities: [
            { source: 'Valves', dictionaryEntryId: valves },
            { source: 'Pumps', dictionaryEntryId: pumps },
            {
              source: 'Future sealed name',
              dictionaryEntryId: futureCommodity,
            },
          ],
          subcommodities: [
            {
              source: 'Fittings',
              dictionaryEntryId: fittings,
              parentCommodityId: valves,
            },
            {
              source: 'Casing',
              dictionaryEntryId: casings,
              parentCommodityId: pumps,
            },
            {
              source: 'Future sealed subcategory',
              dictionaryEntryId: futureSubcommodity,
              parentCommodityId: futureCommodity,
            },
          ],
          units: [
            { source: 'Each', dictionaryEntryId: each },
            { source: 'Kilogram', dictionaryEntryId: kilogram },
            { source: 'Future unit', dictionaryEntryId: futureUnit },
          ],
          kpved: [{ source: '001.02', dictionaryEntryId: kpved }],
        };
        async function stage(horizonEndYear: number, next = false) {
          const bytes = await workbook(horizonEndYear, next);
          const input = { horizonEndYear, approvedAliases };
          const reviewed = await intake.reviewPreparation(admin, bytes, input);
          const approval = await intake.approvePreparation(admin, bytes, {
            ...input,
            reviewedSourceSha256: reviewed.sourceSha256,
            reviewedReferenceSha256: reviewed.referenceSha256,
            statement: forecastPreparationStatement,
          });
          return intake.stage(admin, bytes, {
            ...input,
            preparationApprovalId: approval.approvalId,
          });
        }
        const first = await stage(2031);
        const next = await stage(2035, true);
        const migrationJournal = async () =>
          (
            await owner.query<{ hash: string; created_at: string }>(
              'select hash,created_at from drizzle.__drizzle_migrations order by id',
            )
          ).rows;
        const before = await migrationJournal();
        expect(before).toHaveLength(49);
        await apply('0049_forecast_manufacturer_read');
        await apply('0049_forecast_manufacturer_read');
        const after = await migrationJournal();
        expect(after).toHaveLength(50);
        expect(after.slice(0, -1)).toEqual(before);
        const hash49 = sha(
          await readFile(migrations + '/0049_forecast_manufacturer_read.sql'),
        );
        expect(after.at(-1)!.hash).toBe(hash49);
        await applyAppRoleGrants(owner, role);
        await apply('0050_forecast_filter_options');
        await apply('0050_forecast_filter_options');
        const afterOptions = await migrationJournal();
        const hash50 = sha(
          await readFile(migrations + '/0050_forecast_filter_options.sql'),
        );
        expect(afterOptions).toHaveLength(51);
        expect(afterOptions.slice(0, -1)).toEqual(after);
        expect(afterOptions.at(-1)!.hash).toBe(hash50);
        await applyAppRoleGrants(owner, role);
        const optionsIdentity = {
          expectedAccountId: maker.actor.id,
          expectedOrganizationId: maker.org,
        };
        expect(
          await forecast.options(maker.actor, {
            ...optionsIdentity,
            dimension: 'commodity',
          }),
        ).toEqual({ items: [], nextCursor: null });

        expect(await forecast.list(maker.actor, {})).toEqual({
          edition: null,
          items: [],
          nextCursor: null,
        });
        const denialsFor = async (actor: AuthUser) =>
          (
            await owner.query(
              `select organization_id,object_type,object_id,outcome,diff
               from audit_entries where user_id=$1 and action='forecast.read'`,
              [actor.id],
            )
          ).rows;
        const denialFact = (actor: AuthUser) => ({
          organization_id: actor.organizationId,
          object_type: 'route',
          object_id: '/api/v1/forecast',
          outcome: 'denied',
          diff: null,
        });
        await expect(forecast.list(draft.actor, {})).rejects.toMatchObject({
          code: 'profile_verification_required',
        });
        expect(await denialsFor(draft.actor)).toEqual([
          denialFact(draft.actor),
        ]);
        await expect(forecast.list(bridge.actor, {})).rejects.toMatchObject({
          code: 'nda_acceptance_required',
          extra: { versionNumber: nda1.versionNumber },
        });
        const acceptedBridge = await nda.accept(
          bridge.actor,
          { versionNumber: nda1.versionNumber, accepted: true },
          ip,
        );
        expect(acceptedBridge).toMatchObject({
          accepted: true,
          profileLinked: true,
        });
        expect(
          (
            await owner.query(
              'select id from nda_acceptance_bridge where profile_id=$1',
              [bridge.profile],
            )
          ).rowCount,
        ).toBe(1);
        expect(await forecast.list(bridge.actor, {})).toEqual({
          edition: null,
          items: [],
          nextCursor: null,
        });
        for (const subject of [admin, operator]) {
          await expect(
            runtime.query(nativeRead, [subject.id, subject.organizationId]),
          ).rejects.toMatchObject({ code: '42501' });
        }
        await expect(
          runtime.query(nativeRead, [maker.actor.id, bridge.org]),
        ).rejects.toMatchObject({ code: '42501' });
        const access = await runtime.query<{ allowed: boolean }>(`
        select has_table_privilege(current_user,'public.'||t,'SELECT,INSERT,UPDATE,DELETE') allowed
        from unnest(array['forecast_version','forecast_edition_lines','forecast_line','forecast_import_issue',
          'forecast_classification','forecast_publication','forecast_intake_source','forecast_preparation_approval']) t
      `);
        expect(access.rows).toEqual(
          Array.from({ length: 8 }, () => ({ allowed: false })),
        );
        const tx = await runtime.connect();
        try {
          await tx.query('begin isolation level repeatable read');
          await expect(
            tx.query(nativeRead, [maker.actor.id, maker.org]),
          ).rejects.toMatchObject({ code: '25000' });
        } finally {
          await tx.query('rollback');
          tx.release();
        }

        async function publish(id: string) {
          const p = await publications.preview(admin, id);
          return publications.publish(admin, id, {
            operationKey: randomUUID(),
            expectedCurrentVersionId: p.expectedCurrentVersionId,
            reviewedScopeSha256: p.scopeSha256,
            statement: forecastPublicationStatement,
          });
        }
        await publish(first.versionId);
        const all = await forecast.list(maker.actor, {});
        expect(all.edition).toEqual({
          id: first.versionId,
          horizonEndYear: 2031,
        });
        expect(all.items).toHaveLength(3);
        const pinnedOptions = {
          ...optionsIdentity,
          editionId: first.versionId,
        };
        const commodityOptions = await forecast.options(maker.actor, {
          ...pinnedOptions,
          dimension: 'commodity',
          size: '1',
        });
        expect(commodityOptions).toEqual({
          items: [{ id: pumps, name: 'read-pumps' }],
          nextCursor: expect.any(String),
        });
        expect(
          await forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'commodity',
            size: '1',
            cursor: commodityOptions.nextCursor,
          }),
        ).toEqual({
          items: [{ id: valves, name: 'Valves' }],
          nextCursor: null,
        });
        await expect(
          forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'commodity',
            locale: 'ru',
            size: '1',
            cursor: commodityOptions.nextCursor,
          }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });
        expect(
          await forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'commodity',
            locale: 'ru',
            q: 'КЛАПАН',
          }),
        ).toEqual({
          items: [{ id: valves, name: 'Клапаны' }],
          nextCursor: null,
        });
        expect(
          await forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'subcommodity',
            commodityId: pumps,
          }),
        ).toEqual({
          items: [{ id: casings, name: 'read-casings' }],
          nextCursor: null,
        });
        expect(
          (
            await forecast.options(maker.actor, {
              ...pinnedOptions,
              dimension: 'group',
            })
          ).items.map((x) => x.id),
        ).toEqual([groupA]);
        expect(
          (
            await forecast.options(maker.actor, {
              ...pinnedOptions,
              dimension: 'type',
              groupId: groupA,
            })
          ).items.map((x) => x.id),
        ).toEqual([typeA]);
        await expect(
          forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'type',
            groupId: groupC,
          }),
        ).rejects.toMatchObject({ code: 'forecast_filter_parent_invalid' });
        await expect(
          forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'subcommodity',
            commodityId: futureCommodity,
          }),
        ).rejects.toMatchObject({ code: 'forecast_filter_parent_invalid' });
        await expect(
          forecast.options(bridge.actor, {
            ...pinnedOptions,
            dimension: 'unit',
          }),
        ).rejects.toMatchObject({ code: 'forecast_account_changed' });
        const allUnits = (
          await forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'unit',
          })
        ).items.map((x) => x.id);
        expect(allUnits.sort()).toEqual([each, kilogram].sort());
        const expectedMaker = {
          expectedAccountId: maker.actor.id,
          expectedOrganizationId: maker.org,
        };
        expect(await forecast.list(maker.actor, expectedMaker)).toEqual(all);
        await expect(
          forecast.list(bridge.actor, expectedMaker),
        ).rejects.toMatchObject({
          code: 'forecast_account_changed',
        });
        await expect(
          forecast.list(maker.actor, { expectedAccountId: maker.actor.id }),
        ).rejects.toMatchObject({
          name: 'ZodError',
        });
        await expect(
          runtime.query(nativeScopedRead, [
            bridge.actor.id,
            bridge.org,
            maker.actor.id,
            maker.org,
          ]),
        ).rejects.toMatchObject({ code: 'PFR05' });
        expect((await forecast.list(bridge.actor, {})).items).toEqual(
          all.items,
        );
        expect(JSON.stringify(all)).not.toMatch(
          /private-|FPAL|WITHHELD|New edition|rowNumber|source|statement|Withheld/i,
        );
        expect(all.items[0]).toMatchObject({
          description: 'First synthetic fitting %',
          totalQuantity: exact,
          commodity: { id: valves, name: 'Valves' },
          tnVedCode: '0848199999',
          kpvedCode: '001.02',
          kpvedName: 'Synthetic KPVED selection',
          hasApprovedManufacturerClassification: true,
        });
        const page = await forecast.list(maker.actor, { size: '1' });
        const page2 = await forecast.list(maker.actor, {
          size: '1',
          cursor: page.nextCursor,
        });
        const page3 = await forecast.list(maker.actor, {
          size: '1',
          cursor: page2.nextCursor,
        });
        expect([...page.items, ...page2.items, ...page3.items]).toEqual(
          all.items,
        );
        expect(page3.nextCursor).toBeNull();
        await expect(
          forecast.list(maker.actor, {
            size: '1',
            locale: 'kk',
            cursor: page.nextCursor,
          }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });
        const localized = await forecast.list(maker.actor, {
          q: 'қысым',
          locale: 'kk',
        });
        expect(localized.items.map((x) => x.commodity.name)).toEqual([
          'Қысым қақпақтары',
          'Қысым қақпақтары',
        ]);
        expect(
          (await forecast.list(maker.actor, { q: 'КЛАПАН', locale: 'ru' }))
            .items,
        ).toHaveLength(2);
        expect(
          (await forecast.list(maker.actor, { q: 'kpved selection' })).items,
        ).toHaveLength(1);
        expect(
          (await forecast.list(maker.actor, { q: '%' })).items,
        ).toHaveLength(1);
        expect(
          (
            await forecast.list(maker.actor, {
              tnVedPrefix: '08481',
              kpvedPrefix: '001.',
            })
          ).items,
        ).toHaveLength(1);
        expect(
          (await forecast.list(maker.actor, { tnVedPrefix: '481' })).items,
        ).toHaveLength(0);
        expect(
          (
            await forecast.list(maker.actor, {
              groupId: groupA,
              typeId: typeA,
              commodityId: valves,
              subcommodityId: fittings,
              unitId: each,
            })
          ).items,
        ).toHaveLength(2);
        expect(
          (await forecast.list(maker.actor, { groupId: groupA, typeId: typeB }))
            .items,
        ).toHaveLength(0);
        expect(
          (
            await forecast.list(maker.actor, {
              subcommodityId: casings,
              unitId: kilogram,
            })
          ).items,
        ).toMatchObject([
          {
            kpvedCode: null,
            kpvedName: null,
            totalQuantity: '0',
            hasApprovedManufacturerClassification: false,
          },
        ]);
        await owner.query(
          'insert into forecast_classification(subcommodity_id,commodity_type_id,approved_by) values($1,$2,$3)',
          [casings, typeB, admin.id],
        );
        await expect(
          forecast.list(maker.actor, { size: '1', cursor: page.nextCursor }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });
        expect(
          (await forecast.list(maker.actor, { groupId: groupB })).items,
        ).toMatchObject([
          {
            description: 'Unmapped synthetic casing',
            hasApprovedManufacturerClassification: true,
          },
        ]);

        // A translation update retains the same approved ID and edition but changes the
        // displayed order. A mapping removal changes the available options without a new edition.
        const extraTypeInA = await dictionary(
          'commodity_type',
          'read-type-a-2',
          groupA,
        );
        await owner.query(
          'insert into forecast_classification(subcommodity_id,commodity_type_id,approved_by) values($1,$2,$3)',
          [fittings, extraTypeInA, admin.id],
        );
        const liveFilter = {
          ...pinnedOptions,
          dimension: 'type',
          groupId: groupA,
          size: '1',
        };
        const beforeRename = await forecast.options(maker.actor, liveFilter);
        expect(beforeRename).toEqual({
          items: [{ id: typeA, name: 'read-type-a' }],
          nextCursor: expect.any(String),
        });
        await owner.query(
          "insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'en','Z renamed approved type')",
          [typeA],
        );
        await expect(
          forecast.options(maker.actor, {
            ...liveFilter,
            cursor: beforeRename.nextCursor,
          }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });
        const afterRename = await forecast.options(maker.actor, liveFilter);
        expect(afterRename).toEqual({
          items: [{ id: extraTypeInA, name: 'read-type-a-2' }],
          nextCursor: expect.any(String),
        });
        expect(
          await forecast.options(maker.actor, {
            ...liveFilter,
            cursor: afterRename.nextCursor,
          }),
        ).toEqual({
          items: [{ id: typeA, name: 'Z renamed approved type' }],
          nextCursor: null,
        });
        await owner.query(
          'delete from forecast_classification where subcommodity_id=$1 and commodity_type_id=$2',
          [fittings, extraTypeInA],
        );
        await expect(
          forecast.options(maker.actor, {
            ...liveFilter,
            cursor: afterRename.nextCursor,
          }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });

        // The legitimate NDA writer is already holding its publication key. A reader that began
        // during replacement waits and learns about the newly committed version before seeing rows.
        const ndaWriter = await runtime.connect();
        let waitObserved = false;
        let nda2Version: number;
        let concurrentRead: Promise<unknown> | undefined;
        try {
          await ndaWriter.query('begin');
          const { rows } = await ndaWriter.query<{
            id: string;
            version_number: number;
          }>('select * from public.publish_nda_version($1,$2,$3,$4)', [
            admin.id,
            randomUUID(),
            nda1.versionNumber,
            'Synthetic NDA replacement only.',
          ]);
          nda2Version = rows[0]!.version_number;
          concurrentRead = forecast
            .list(maker.actor, {})
            .catch((error: unknown) => error);
          for (let n = 0; n < 40; n++) {
            const { rows: waiting } = await owner.query(
              "select 1 from pg_stat_activity where query like '%select public.forecast_manufacturer_read(%' and wait_event='advisory'",
            );
            if (waiting.length) {
              waitObserved = true;
              break;
            }
            await delay(20);
          }
          expect(waitObserved).toBe(true);
          await ndaWriter.query('commit');
        } finally {
          await ndaWriter.query('rollback');
          ndaWriter.release();
          await concurrentRead;
        }
        expect(await concurrentRead).toMatchObject({
          code: 'nda_acceptance_required',
          extra: { versionNumber: nda2Version! },
        });
        expect(await denialsFor(maker.actor)).toEqual([
          denialFact(maker.actor),
        ]);
        await expect(
          forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'commodity',
          }),
        ).rejects.toMatchObject({
          code: 'nda_acceptance_required',
          extra: { versionNumber: nda2Version! },
        });
        expect(await denialsFor(maker.actor)).toHaveLength(2);
        expect(await denialsFor(maker.actor)).toEqual(
          expect.arrayContaining([
            denialFact(maker.actor),
            {
              ...denialFact(maker.actor),
              object_id: '/api/v1/forecast/options',
            },
          ]),
        );
        await nda.accept(
          maker.actor,
          { versionNumber: nda2Version!, accepted: true },
          ip,
        );
        expect(await forecast.list(maker.actor, {})).toMatchObject({
          edition: { id: first.versionId },
        });
        await expect(forecast.list(bridge.actor, {})).rejects.toMatchObject({
          code: 'nda_acceptance_required',
        });

        await expect(
          forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'commodity',
            size: '1',
            cursor: commodityOptions.nextCursor,
          }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });

        const oldPage = await forecast.list(maker.actor, { size: '1' });
        await publish(next.versionId);
        await expect(
          forecast.list(maker.actor, { size: '1', cursor: oldPage.nextCursor }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });
        expect(await forecast.list(maker.actor, {})).toMatchObject({
          edition: { id: next.versionId, horizonEndYear: 2035 },
          items: [{ description: 'New edition fitting', totalQuantity: '4' }],
          nextCursor: null,
        });
        await expect(
          forecast.options(maker.actor, {
            ...pinnedOptions,
            dimension: 'commodity',
          }),
        ).rejects.toMatchObject({ code: 'forecast_page_changed' });
        const nextOptions = { ...optionsIdentity, editionId: next.versionId };
        expect(
          (
            await forecast.options(maker.actor, {
              ...nextOptions,
              dimension: 'commodity',
            })
          ).items.map((x) => x.id),
        ).toEqual([futureCommodity]);
        expect(
          (
            await forecast.options(maker.actor, {
              ...nextOptions,
              dimension: 'group',
            })
          ).items.map((x) => x.id),
        ).toEqual([groupC]);
        // Verify traversal beyond the old 10,000-page boundary with only normal
        // approved dictionary rows and mappings in the owned database.
        const bulkCount = 10_001;
        await owner.query(
          `
          insert into dictionary_entry(dictionary_id,code,parent_entry_id)
          select d.id,'read-large-type-'||lpad(n::text,5,'0'),$1
          from dictionary d cross join generate_series(1,$2::int) n where d.code='commodity_type'
        `,
          [groupC, bulkCount],
        );
        await owner.query(
          `
          insert into forecast_classification(subcommodity_id,commodity_type_id,approved_by)
          select $1,e.id,$2 from dictionary_entry e
          where e.parent_entry_id=$3 and starts_with(e.code,'read-large-type-')
        `,
          [futureSubcommodity, admin.id, groupC],
        );
        const largeChoices: string[] = [];
        let largeCursor: string | null = null;
        for (let i = 0; i < Math.ceil((bulkCount + 1) / 100); i++) {
          const options = await forecast.options(maker.actor, {
            ...nextOptions,
            dimension: 'type',
            groupId: groupC,
            size: '100',
            cursor: largeCursor ?? undefined,
          });
          largeChoices.push(...options.items.map((option) => option.id));
          largeCursor = options.nextCursor;
          if (!largeCursor) break;
        }
        expect(largeCursor).toBeNull();
        expect(largeChoices).toHaveLength(bulkCount + 1);
        expect(new Set(largeChoices).size).toBe(bulkCount + 1);

        await owner.query(`
        update policy_rule set effect='deny' where role='manufacturer' and data_class='f_forecast'
          and action='forecast.read' and condition='nda_accepted'
      `);
        await expect(forecast.list(maker.actor, {})).rejects.toMatchObject({
          code: 'forbidden',
        });
        await owner.query(`
        update policy_rule set effect='allow' where role='manufacturer' and data_class='f_forecast'
          and action='forecast.read' and condition='nda_accepted'
      `);

        const manufacturerBefore = await forecast.list(maker.actor, { locale: 'en' });
        const optionsBefore = await forecast.options(maker.actor, { ...nextOptions, dimension: 'type', size: '2' });
        const journal = (await owner.query('select hash,created_at from drizzle.__drizzle_migrations order by id')).rows;
        await apply('0058_forecast_director_read');
        await apply('0058_forecast_director_read');
        await applyAppRoleGrants(owner, role);
        const upgraded = (await owner.query('select hash,created_at from drizzle.__drizzle_migrations order by id')).rows;
        expect(upgraded).toHaveLength(59);
        expect(upgraded.slice(0, journal.length)).toEqual(journal);
        expect(await forecast.list(maker.actor, { locale: 'en' })).toEqual(manufacturerBefore);
        expect(await forecast.options(maker.actor, { ...nextOptions, dimension: 'type', size: '2' })).toEqual(optionsBefore);
        await expect(forecast.list(bridge.actor, {})).rejects.toMatchObject({ code: 'nda_acceptance_required' });
        expect((await runtime.query(`select
          has_function_privilege('public.forecast_read_catalog(text,uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)','execute') as core,
          has_function_privilege('public.forecast_director_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,text,uuid,uuid)','execute') as wrapper,
          has_table_privilege('public.forecast_edition_lines','select') as raw`)).rows[0]).toEqual({ core: false, wrapper: true, raw: false });

        const directorBefore = await forecast.list(director, {
          expectedAccountId: director.id, expectedOrganizationId: director.organizationId,
          locale: 'en', size: 1,
        }, null, 'staff');
        await apply('0060_forecast_imbc_staff_read');
        await apply('0060_forecast_imbc_staff_read');
        await applyAppRoleGrants(owner, role);
        const staffUpgraded = await migrationJournal();
        expect(staffUpgraded).toHaveLength(61);
        expect(staffUpgraded.slice(0, upgraded.length)).toEqual(upgraded);
        expect(await forecast.list(maker.actor, { locale: 'en' })).toEqual(manufacturerBefore);
        expect(await forecast.options(maker.actor, { ...nextOptions, dimension: 'type', size: '2' })).toEqual(optionsBefore);
        expect(await forecast.list(director, {
          expectedAccountId: director.id, expectedOrganizationId: director.organizationId,
          locale: 'en', size: 1,
        }, null, 'staff')).toEqual(directorBefore);
        await expect(forecast.list(bridge.actor, {})).rejects.toMatchObject({ code: 'nda_acceptance_required' });
        await expect(runtime.query(`select public.forecast_expert_read(${nativeArgs},$1::uuid,$2::uuid)`, [director.id, director.organizationId]))
          .rejects.toMatchObject({ code: '42501' });
        await expect(runtime.query(`select public.forecast_administrator_read(${nativeArgs},$1::uuid,$2::uuid)`, [expert.id, expert.organizationId]))
          .rejects.toMatchObject({ code: '42501' });

        const http = await startHttp({
          controllers: [StaffForecastController, ManufacturerForecastController],
          providers: [{ provide: ManufacturerForecastService, useValue: forecast }],
          actors: { director, expert, administrator: admin, manufacturer: maker.actor, operator },
        });
        const viewer = '/api/v1/imbc/forecast';
        const scope = { expectedAccountId: director.id, expectedOrganizationId: director.organizationId };
        const query = new URLSearchParams(scope);
        try {
          expect((await http.get(viewer, 'director')).status).toBe(400);
          const accepted = await http.get(`${viewer}?${query}`, 'director');
          expect(accepted.status).toBe(200);
          expect(accepted.headers.get('cache-control')).toBe('private, no-store');
          expect(await accepted.json()).toEqual(manufacturerBefore);
          const labels = await http.get(`${viewer}/options?${new URLSearchParams({ ...scope, editionId: next.versionId, dimension: 'commodity' })}`, 'director');
          expect(labels.status).toBe(200);
          expect(await labels.json()).toMatchObject({ items: [{ id: futureCommodity }] });
          const mismatch = await http.get(`${viewer}?${new URLSearchParams({ ...scope, expectedAccountId: admin.id })}`, 'director');
          expect(mismatch.status).toBe(409);
          expect(await mismatch.json()).toMatchObject({ code: 'forecast_account_changed' });
          for (const actor of [expert, admin]) {
            const staffScope = { expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId };
            const read = await http.get(`${viewer}?${new URLSearchParams(staffScope)}`, actor.role);
            expect(read.status).toBe(200);
            expect(await read.json()).toEqual(manufacturerBefore);
            const choices = await http.get(`${viewer}/options?${new URLSearchParams({ ...staffScope, editionId: next.versionId, dimension: 'commodity' })}`, actor.role);
            expect(choices.status).toBe(200);
            expect(await choices.json()).toMatchObject({ items: [{ id: futureCommodity }] });
            expect((await http.send('POST', viewer, actor.role, {})).status).toBe(404);
            await owner.query("update policy_rule set effect='deny' where role=$1 and action='forecast.read' and data_class='f_forecast'", [actor.role]);
            expect((await http.get(`${viewer}?${new URLSearchParams(staffScope)}`, actor.role)).status).toBe(403);
            await owner.query("update policy_rule set effect='allow' where role=$1 and action='forecast.read' and data_class='f_forecast'", [actor.role]);
            expect((await owner.query(`select count(*)::int as count from audit_entries
              where user_id=$1 and object_id=$2 and outcome='denied'`, [actor.id, viewer])).rows).toEqual([{ count: 1 }]);
          }
          for (const actor of [maker.actor, operator]) {
            const wrongReader = new URLSearchParams({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId });
            expect((await http.get(`${viewer}?${wrongReader}`, actor.role)).status).toBe(403);
          }
          expect((await http.get('/api/v1/forecast', 'director')).status).toBe(403);
          expect((await http.send('POST', viewer, 'director', {})).status).toBe(404);
          await owner.query("update policy_rule set effect='deny' where role='director' and action='forecast.read' and data_class='f_forecast'");
          expect((await http.get(`${viewer}?${query}`, 'director')).status).toBe(403);
          await owner.query("update policy_rule set effect='allow' where role='director' and action='forecast.read' and data_class='f_forecast'");
          expect((await owner.query(`select user_id,action,object_type,object_id,outcome from audit_entries
            where user_id=$1 and object_id=$2 and outcome='denied'`, [director.id, viewer])).rows).toEqual([{
              user_id: director.id, action: 'forecast.read', object_type: 'route', object_id: viewer, outcome: 'denied',
          }]);
        } finally {
          await http.close();
        }
        writeNativeArtifact('forecast-imbc-staff-read.json', JSON.stringify({
          migration: 60, journalPrefixPreserved: true, nativeRestrictedRole: true, manufacturerResultsAndNdaPreserved: true,
          scopedPublishedReadAndOptions: true, roleAndPolicyDenials: true, noStaffWriteRoute: true,
        }, null, 2) + '\n');

        // Upgrade from the legacy reader after all its compatibility assertions.
        await apply('0084_forecast_workspace');
        await applyAppRoleGrants(owner,role);
        const gridScope={expectedAccountId:expert.id,expectedOrganizationId:expert.organizationId,locale:'en' as const,size:1,layout:'workspace' as const};
        const grid=(params:Record<string,unknown>={})=>forecast.workspace(expert,{...gridScope,...params},null,'staff');
        const published=await stage(2040);await publish(published.versionId);
        const asc=await grid({sort:'quantity',direction:'asc'});
        expect(asc.total).toBe(3);
        expect(asc.items.map(x=>x.totalQuantity)).toEqual(['0']);
        expect(asc.items[0]!.sourceGroup).toBe('Other declared group');
        const top=await grid({sort:'description',direction:'desc',editionId:published.versionId,offset:1});
        expect(top.total).toBe(3);
        expect(top.items.map(x=>x.description)).toEqual(['Second synthetic fitting']);
        expect(top.items[0]!.sourceGroup).toBeNull();
        const narrowed=await grid({q:'synthetic fitting',sort:'description',offset:0,size:10});
        expect(narrowed.total).toBe(2);expect(narrowed.items[0]!.sourceGroup).toBe('Declared grouping');
        expect(JSON.stringify(narrowed)).not.toContain('private-source');
        const typed=await forecast.workspaceValues(expert,{...gridScope,editionId:published.versionId,dimension:'source',q:'declared',offset:0,size:1},null,'staff');
        expect(typed).toEqual({items:['Declared grouping'],total:2,offset:0,limit:1});
        expect((await forecast.workspaceValues(expert,{...gridScope,editionId:published.versionId,dimension:'source',q:'declared',offset:1,size:1},null,'staff')).items).toEqual(['Other declared group']);
        // IMBC № 7: child facets must come from the same rows as the selected workbook group.
        const subset = await grid({sourceGroups:['Declared grouping'],size:100});
        expect(subset.items.length).toBeGreaterThan(0);
        const parents = {...gridScope,editionId:published.versionId,sourceGroups:['Declared grouping']};
        const categories = await forecast.workspaceValues(expert,{...parents,dimension:'commodity'},null,'staff');
        expect(categories.items).toEqual([...new Map(subset.items.map(row=>[row.commodity.id,row.commodity])).values()]);
        const empty = await forecast.workspaceValues(expert,{...parents,dimension:'subcommodity',commodityIds:[randomUUID()]},null,'staff');
        expect(empty.items).toEqual([]);
        expect((await grid({sourceGroups:['Declared grouping','Other declared group'],size:10})).total).toBe(2);
        const oldEntity=await forecast.workspace(expert,{...gridScope,tnVedPrefix:'0848',sort:'quantity',size:10},null,'staff');
        expect(oldEntity.items.map(v=>v.totalQuantity)).toEqual([exact,exact]);
        expect(oldEntity.items.every(v=>v.groups.every(g=>g.name&&g.id))).toBe(true);
        const normalized=await grid({q:'0848 19',size:10});expect(normalized.total).toBe(2);
        const onlyGroup=await grid({sourceGroup:'Declared grouping',size:10});expect(onlyGroup.items).toHaveLength(1);
        expect((await grid({sourceGroup:'Not in workbook'})).total).toBe(0);
        await expect(grid({editionId:first.versionId,offset:1})).rejects.toMatchObject({code:'forecast_page_changed'});
        await expect(forecast.workspace(operator,{...gridScope,expectedAccountId:operator.id,expectedOrganizationId:operator.organizationId},null,'staff')).rejects.toMatchObject({code:'forbidden'});
        expect((await runtime.query("select has_table_privilege(current_user,'forecast_source_row_group','select') as allowed")).rows[0].allowed).toBe(false);
        await owner.query(
          "update user_accounts set state='blocked' where id=$1",
          [maker.actor.id],
        );
        await expect(forecast.list(maker.actor, {})).rejects.toMatchObject({
          code: 'forbidden',
        });

        writeNativeArtifact(
          'forecast-filter-options.json',
          JSON.stringify(
            {
              migrationPrefix: after.length,
              migrationFinal: afterOptions.length,
              migration50Sha256: hash50,
              oldJournalPreserved: true,
              closedUntilCurrentVerifiedNda: true,
              scopesStaleIdentityAndEditionRejected: true,
              choicesFromWholeSealedEditionOnly: true,
              excludesDraftApprovedLabelsAndMappings: true,
              boundedPageSearchAndLocale: true,
              parentIdsValidateAgainstCurrentSealedOptions: true,
              staleFilterLocaleLegalVersionMappingAndDisplayedNameRefused: true,
              volumeOptionsTraversedExactly: largeChoices.length,
            },
            null,
            2,
          ) + '\n',
        );
        writeNativeArtifact(
          'forecast-manufacturer-read.json',
          JSON.stringify(
            {
              migrationPrefix: before.length,
              migrationFinal: after.length,
              migration49Sha256: hash49,
              priorJournalRetained: true,
              restrictedRuntime: true,
              verifiedAndDirectOrBridgedCurrentNdaRequired: true,
              replacementNdaWaitedForCommit: waitObserved,
              livePolicyAndAccountRechecked: true,
              profileAndCurrentNdaDenialsAuditedOnceWithoutContents: true,
              staleBrowserIdentityRefusedBeforeProjection: true,
              sealedCurrentOnly: true,
              archivedEditionCursorRefused: true,
              immutableStableKeyset: true,
              usesLocalLanguageAndExactDecimals: true,
              prefixesAndExplicitCrosswalkFilters: true,
              unmanagedHierarchySearchable: true,
              cursorRefusedAfterCrosswalkChange: true,
              rawWorkbookAndUnpublishedIssuesAbsent: true,
            },
            null,
            2,
          ) + '\n',
        );
      } finally {
        await runtime?.end();
        if (roleCreated)
          await owner.query(`drop owned by ${roleName}; drop role ${roleName}`);
        await owner.end();
      }
    }, 120000);
  },
);
