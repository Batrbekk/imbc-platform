import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { manufacturerTechnicalRequirementsPageSchema, preparedTechnicalRequirementsStatement, TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER, type Role } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgBoss } from 'pg-boss';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { sha256 } from '../src/modules/auth/crypto.js';
import { manufacturerExtendedAccess, manufacturerProfilePublished, SessionService } from '../src/modules/auth/session.service.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { FilesController } from '../src/modules/files/files.controller.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { CurrentNdaService } from '../src/modules/registration/current-nda.service.js';
import { NdaPublicationService } from '../src/modules/registration/nda-publication.service.js';
import { ManufacturerTechnicalRequirementsController } from '../src/modules/technical-requirements/technical-requirements-manufacturer.controller.js';
import { ManufacturerTechnicalRequirementsService } from '../src/modules/technical-requirements/technical-requirements-manufacturer.service.js';
import { StaffTechnicalRequirementsController } from '../src/modules/technical-requirements/technical-requirements-staff.controller.js';
import { TechnicalRequirementsViewerController } from '../src/modules/technical-requirements/technical-requirements-viewer.controller.js';
import { TechnicalRequirementsViewerService } from '../src/modules/technical-requirements/technical-requirements-viewer.service.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { startRequirementsRenderer, syntheticRequirementsPng } from './support/requirements-renderer.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const api = '/api/v1/technical-requirements';
const staffApi = '/api/v1/staff/technical-requirements';
const ip = '192.0.2.44';
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const pdf = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url));
const checksum = sha(pdf);
const scope = (actor: AuthUser) => ({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId });

describe.skipIf(!process.env.TEST_DATABASE_URL)('Published technical requirements on restricted PostgreSQL', () => {
  it('keeps Class F/catalog and page access current while the source PDF remains private', async () => {
    expect(nativeContext().mode).toBe('current');
    const owner = openTestPool();
    const role = 'technical_reader_' + randomUUID().replaceAll('-', '');
    const roleName = pg.escapeIdentifier(role);
    let roleCreated = false;
    let runtime: pg.Pool | undefined;
    let server: HttpStand | undefined;
    let pageServer: HttpStand | undefined;
    let renderer: Awaited<ReturnType<typeof startRequirementsRenderer>> | undefined;
    try {
      await resetDatabase(owner);
      const migrate = (untilTag: string) => applyMigrations(owner, migrations, undefined, { untilTag });
      await migrate('0032_file_cutover_prepare');
      const drain = absentLegacyFixtureProcesses(owner);
      await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
      await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), {
        filesBucket: 'synthetic-technical-reader',
        legacyBucket: 'synthetic-reader-legacy',
        drain,
      });
      await migrate('0052_export_subscription_foundation');
      const journal = async () =>
        (
          await owner.query<{ hash: string; created_at: string }>(
            'select hash,created_at from drizzle.__drizzle_migrations order by id',
          )
        ).rows;
      const prefix = await journal();
      expect(prefix).toHaveLength(53);
      await migrate('0053_technical_requirements_manufacturer');
      const complete = await journal();
      expect(complete).toHaveLength(54);
      expect(complete.slice(0, 53)).toEqual(prefix);
      expect(complete[53]!.hash).toBe(sha(readFileSync(migrations + '/0053_technical_requirements_manufacturer.sql')));
      await migrate('0053_technical_requirements_manufacturer');
      expect(await journal()).toEqual(complete);

      const maker = await seedSubmissionProfile(owner);
      const another = await seedSubmissionProfile(owner);
      const draft = await seedSubmissionProfile(owner);
      const workflow = await createVerifiedFixtureWorkflow(owner);
      try {
        await workflow.verify(maker);
        await workflow.verify(another);
      } finally {
        await workflow.close();
      }
      const { id: imbc } = (await owner.query<{ id: string }>("select id from organizations where type='imbc'"))
        .rows[0]!;
      const adminEmail = 'administrator@technical-reader.local';
      const { id: adminId } = (
        await owner.query<{ id: string }>(
          "insert into user_accounts(organization_id,role,state,email) values($1,'administrator','active',$2) returning id",
          [imbc, adminEmail],
        )
      ).rows[0]!;
      const admin: AuthUser = {
        id: adminId,
        organizationId: imbc,
        organizationType: 'imbc',
        role: 'administrator',
        email: adminEmail,
        fullName: null,
        locale: 'en',
      };

      await owner.query(`create role ${roleName} nologin`);
      roleCreated = true;
      await applyAppRoleGrants(owner, role);
      const restricted = new pg.Pool({
        connectionString: process.env.TEST_DATABASE_URL,
        options: `-c role=${role}`,
        max: 5,
      });
      runtime = restricted;
      const db = drizzle(restricted, { schema, casing: 'snake_case' });
      const audit = new AuditService(db);
      const rendererVisits = vi.fn();
      renderer = await startRequirementsRenderer((route, thisPdf) => {
        rendererVisits(route, thisPdf);
      });
      const env = {
        SESSION_SECRET: randomUUID(),
        S3_BUCKET_FILES: 'synthetic-technical-reader',
        TECHNICAL_REQUIREMENTS_RENDERER_SOCKET: renderer.socket,
      } as Env;
      const requirements = new ManufacturerTechnicalRequirementsService(db, audit, env);
      const storage = new MemoryObjectStorage();
      const privateReads = vi.spyOn(storage, 'get');
      const files = new FilesService(db, {} as PgBoss, storage, env, audit);
      const consent = new CurrentNdaService(restricted, audit);
      const legal = new NdaPublicationService(restricted, audit);
      const http = await startHttp({
        controllers: [ManufacturerTechnicalRequirementsController, FilesController],
        actors: { manufacturer: maker.actor, administrator: admin },
        providers: [
          { provide: ManufacturerTechnicalRequirementsService, useValue: requirements },
          { provide: FilesService, useValue: files },
        ],
      });
      server = http;
      const sessions = new SessionService(db, env);
      async function authenticated(actor: AuthUser) {
        const session = await sessions.create({
          userId: actor.id, authVersion: 0, idToken: null, idpSessionId: randomUUID(), idpAuthTime: new Date(), ip, userAgent: null,
        });
        await owner.query('update sessions set mfa_passed=true where id=$1', [session.id]);
        await sessions.acceptResponsibility(actor.id, ip);
        return { actor, token: session.token, sessionId: session.id };
      }
      const browserSession = await authenticated(maker.actor);
      async function manufacturerMenu(token: string) {
        const auth = await sessions.resolve(token);
        if (!auth) throw new Error('Expected an active manufacturer session');
        return { published: manufacturerProfilePublished(auth), expanded: manufacturerExtendedAccess(auth) };
      }
      const viewerHttp = await startHttp({
        controllers: [TechnicalRequirementsViewerController, StaffTechnicalRequirementsController],
        sessions,
        providers: [
          { provide: ManufacturerTechnicalRequirementsService, useValue: requirements },
          { provide: TechnicalRequirementsViewerService, useValue: new TechnicalRequirementsViewerService(requirements, db, storage, env) },
        ],
      });
      pageServer = viewerHttp;

      const url = (query: Record<string, string> = {}) =>
        `${api}?${new URLSearchParams({ ...scope(maker.actor), ...query })}`;
      async function check(response: Response, status: number, code?: string) {
        expect(response.status).toBe(status);
        expect(response.headers.get('cache-control')).toContain('no-store');
        if (code) expect(await response.json()).toMatchObject({ code });
        return response;
      }
      const get = (query: Record<string, string> = {}) => http.get(url(query), 'manufacturer');
      async function page(query: Record<string, string> = {}) {
        return manufacturerTechnicalRequirementsPageSchema.parse(await (await check(await get(query), 200)).json());
      }
      await check(await http.get(url()), 401, 'unauthenticated');
      await check(await http.get(url(), 'observer'), 403, 'forbidden');
      await check(await http.get(url(), 'administrator'), 403, 'forbidden');
      await check(await get(), 503, 'nda_unavailable');
      const nda1 = await legal.publish(
        admin,
        { operationKey: randomUUID(), previousVersionNumber: null, body: 'Synthetic technical reader agreement.' },
        ip,
      );
      await check(await get(), 403, 'nda_acceptance_required');
      for (const applicant of [maker, another, draft])
        await consent.accept(applicant.actor, { versionNumber: nda1.versionNumber, accepted: true }, ip);
      await expect(requirements.list(draft.actor, scope(draft.actor), ip)).rejects.toMatchObject({
        code: 'profile_verification_required',
      });
      await check(await get({ expectedOrganizationId: another.org }), 409, 'technical_requirements_account_changed');
      expect(await page()).toEqual({ groups: [], nextCursor: null });

      async function group(code: string, order: number) {
        const [entry] = (
          await owner.query<{ id: string }>(
            `insert into dictionary_entry(dictionary_id,code,sort_order) select id,$1,$2 from dictionary where code='commodity_group' returning id`,
            [code, order],
          )
        ).rows;
        await owner.query(
          `insert into dictionary_entry_translation(dictionary_entry_id,language,name) values
          ($1,'en',$2),($1,'ru',$3),($1,'kk',$4)`,
          [entry!.id, `Synthetic group ${code}`, `Тестовая группа ${code}`, `Сынақ тобы ${code}`],
        );
        return entry!.id;
      }
      const group1 = await group('fixture-str-first', 10);
      const group2 = await group('fixture-str-second', 20);
      async function product(group: string, label: string) {
        return (
          await restricted.query<{ result: { id: string } }>(
            `select public.technical_requirements_admin_product(
          $1,$2,null,'create',$3,$4,null,null,null,null) result`,
            [admin.id, imbc, group, label],
          )
        ).rows[0]!.result.id;
      }
      const valve = await product(group1, 'Synthetic valve');
      const empty = await product(group1, 'Synthetic product without documents');
      const otherGroup = await product(group2, 'Synthetic product outside own portfolio');
      const retired = await product(group2, 'Synthetic retired product');
      await restricted.query(
        `select public.technical_requirements_admin_product(
        $1,$2,$3,'retire',null,null,'Synthetic retired product',null,null,null)`,
        [admin.id, imbc, retired],
      );

      async function pin(productId: string, kind: 'str' | 'ktre', previous: string | null = null) {
        const { id: object } = (
          await owner.query<{ id: string }>(
            "insert into file_object(organization_id,purpose,data_class) values($1,'technical_requirements','f_forecast') returning id",
            [imbc],
          )
        ).rows[0]!;
        const version = await registerVersion(object, 1);
        const { result } = (
          await restricted.query<{ result: { file: { id: string } } }>(
            'select public.technical_requirements_admin_file($1,$2,$3,$4,$5,$6,$7,$8,null) result',
            [admin.id, imbc, productId, kind, previous, object, version, preparedTechnicalRequirementsStatement],
          )
        ).rows[0]!;
        return { id: result.file.id, object, version };
      }
      async function registerVersion(object: string, versionNumber: number) {
        return (
          await owner.query<{ id: string }>(
            `insert into file_version(file_object_id,version_number,original_name,byte_size,
          declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by)
          values($1,$2,'Only a synthetic filename.pdf',$3,'application/pdf','application/pdf',$4,$5,now(),$6) returning id`,
            [object, versionNumber, pdf.length, checksum, randomUUID(), admin.id],
          )
        ).rows[0]!.id;
      }
      const str = await pin(valve, 'str');
      const ktre = await pin(valve, 'ktre');
      await registerVersion(str.object, 2);
      const all = await page();
      expect(all).toEqual({
        groups: [
          {
            id: group1,
            label: 'Synthetic group fixture-str-first',
            products: [
              {
                id: valve,
                label: 'Synthetic valve',
                files: [
                  { id: str.id, kind: 'str' },
                  { id: ktre.id, kind: 'ktre' },
                ],
              },
              { id: empty, label: 'Synthetic product without documents', files: [] },
            ],
          },
          {
            id: group2,
            label: 'Synthetic group fixture-str-second',
            products: [{ id: otherGroup, label: 'Synthetic product outside own portfolio', files: [] }],
          },
        ],
        nextCursor: null,
      });
      expect((await page({ locale: 'kk', groupId: group2 })).groups.map((a) => a.label)).toEqual([
        'Сынақ тобы fixture-str-second',
      ]);
      expect((await page({ locale: 'ru', groupId: group1 })).groups.map((a) => a.label)).toEqual([
        'Тестовая группа fixture-str-first',
      ]);
      const first = await page({ size: '1' });
      const firstCursor = first.nextCursor!;
      expect(firstCursor).toBeTruthy();
      expect(first.groups[0]!.products.map((x) => x.id)).toEqual([valve]);
      const second = await page({ size: '1', cursor: firstCursor });
      expect(second.groups[0]!.products.map((x) => x.id)).toEqual([empty]);
      expect(await page({ size: '1', cursor: second.nextCursor! })).toEqual({
        groups: [all.groups[1]],
        nextCursor: null,
      });
      await check(
        await get({ size: '1', locale: 'ru', cursor: firstCursor }),
        409,
        'technical_requirements_page_changed',
      );
      await check(
        await get({ size: '1', groupId: group1, cursor: firstCursor }),
        409,
        'technical_requirements_page_changed',
      );
      const [body, mac] = firstCursor.split('.');
      await check(
        await get({ size: '1', cursor: body + '.' + (mac![0] === 'A' ? 'B' : 'A') + mac!.slice(1) }),
        400,
        'technical_requirements_cursor_invalid',
      );
      await expect(
        requirements.list(another.actor, { ...scope(another.actor), size: '1', cursor: firstCursor }, ip),
      ).rejects.toMatchObject({ code: 'technical_requirements_page_changed' });
      const rename = "update dictionary_entry_translation set name=$2 where dictionary_entry_id=$1 and language='en'";
      await owner.query(rename, [group1, 'Synthetic updated label']);
      await check(await get({ size: '1', cursor: firstCursor }), 409, 'technical_requirements_page_changed');
      expect((await page({ groupId: group1 })).groups[0]!.label).toBe('Synthetic updated label');
      await owner.query(rename, [group1, all.groups[0]!.label]);

      const target = { ...scope(maker.actor), productId: valve, documentId: str.id };
      const sendPage = (document: string) => fetch(`${viewerHttp.base}${api}/${valve}/documents/${document}/page`, {
        method: 'POST',
        headers: { cookie: `imbc-session=${browserSession.token}`, origin: 'https://imbc.example.kz', 'content-type': 'application/json' },
        body: JSON.stringify({ ...scope(maker.actor), page: 1, zoom: 'fit' }),
      });
      const populateStorage = async (version: string) => {
        const result = await owner.query<{ storage_key: string }>('select storage_key from file_version where id=$1', [version]);
        const key = result.rows[0]!.storage_key;
        await storage.put(env.S3_BUCKET_FILES, key, pdf, 'application/pdf');
        return key;
      };
      const binding = await requirements.authorizeRender(maker.actor, target, ip);
      expect(binding).toEqual({
        accountId: maker.actor.id,
        organizationId: maker.org,
        profileId: maker.profile,
        ndaVersionId: nda1.id,
        productId: valve,
        ownerId: imbc,
        documentId: str.id,
        kind: 'str',
        fileObjectId: str.object,
        fileVersionId: str.version,
        byteSize: pdf.length,
        checksum,
      });
      // A continuation and private pin taken against the old 0053 functions must work through 0059.
      await migrate('0058_forecast_director_read');
      const beforeStaff = await journal();
      await migrate('0059_technical_requirements_staff_read');
      expect(await journal()).toEqual([
        ...beforeStaff,
        expect.objectContaining({ hash: sha(readFileSync(migrations + '/0059_technical_requirements_staff_read.sql')) }),
      ]);
      await applyAppRoleGrants(owner, role);
      expect(await page({ size: '1' })).toEqual(first);
      expect(await page({ size: '1', cursor: firstCursor })).toEqual(second);
      expect(await requirements.authorizeRender(maker.actor, target, ip)).toEqual(binding);
      await expect(requirements.confirmRenderBinding(maker.actor, binding, ip)).resolves.toBeUndefined();
      await expect(
        requirements.authorizeRender(maker.actor, { ...target, productId: otherGroup }, ip),
      ).rejects.toMatchObject({ code: 'technical_requirements_document_unavailable' });
      await expect(
        requirements.authorizeRender(maker.actor, { ...target, documentId: ktre.version }, ip),
      ).rejects.toMatchObject({ code: 'technical_requirements_document_unavailable' });
      await expect(requirements.confirmRenderBinding(another.actor, binding, ip)).rejects.toMatchObject({
        code: 'technical_requirements_account_changed',
      });
      await check(await http.get(`${api}/${valve}/${str.id}/render`, 'manufacturer'), 404, 'http_404');
      const raw = await check(await http.get(`/api/v1/files/${str.object}/content`, 'manufacturer'), 403, 'forbidden');
      expect(raw.headers.get('content-disposition')).toBeNull();
      expect(privateReads).not.toHaveBeenCalled();
      const strKey = await populateStorage(str.version);
      expect(await manufacturerMenu(browserSession.token)).toStrictEqual({ published: true, expanded: undefined });
      const raster = await check(await sendPage(str.id), 200);
      expect(raster.headers.get('content-type')).toBe('image/png');
      expect(raster.headers.get('content-disposition')).toBeNull();
      expect(raster.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBe('3');
      expect(Buffer.from(await raster.arrayBuffer())).toEqual(syntheticRequirementsPng(false));
      expect(rendererVisits).toHaveBeenCalledExactlyOnceWith('/v1/pages/1/fit', pdf);
      expect(privateReads.mock.calls.map(([, key]) => key)).toEqual([strKey]);
      await expect(restricted.query('select * from technical_requirements_product')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        restricted.query('select technical_requirements_live_pdf($1,$2)', [valve, imbc]),
      ).rejects.toMatchObject({ code: '42501' });

      await owner.query('update file_version set storage_verified_at=null where id=$1', [ktre.version]);
      expect((await page()).groups[0]!.products[0]!.files).toEqual([{ id: str.id, kind: 'str' }]);
      await expect(
        requirements.authorizeRender(maker.actor, { ...target, documentId: ktre.id }, ip),
      ).rejects.toMatchObject({ code: 'technical_requirements_document_unavailable' });
      await check(await get({ size: '1', cursor: firstCursor }), 409, 'technical_requirements_page_changed');
      const replacement = await pin(valve, 'str', str.id);
      await expect(requirements.confirmRenderBinding(maker.actor, binding, ip)).rejects.toMatchObject({
        code: 'technical_requirements_document_unavailable',
      });
      expect((await page()).groups[0]!.products[0]!.files).toEqual([{ id: replacement.id, kind: 'str' }]);

      const fresh = await requirements.authorizeRender(maker.actor, { ...target, documentId: replacement.id }, ip);
      const cursorBeforeNda = (await page({ size: '1' })).nextCursor!;
      const replacementKey = await populateStorage(replacement.version);
      const publishNewNda = () => legal.publish(
        admin,
        {
          operationKey: randomUUID(),
          previousVersionNumber: nda1.versionNumber,
          body: 'Synthetic current technical reader agreement.',
        },
        ip,
      );
      // Observe the CURRENT-session check waiting on its row, then publish the new NDA before
      // it can finish. The first pre-render check already admitted this image under the preceding NDA.
      const sessionWriter = await owner.connect();
      let nda2: Awaited<ReturnType<typeof publishNewNda>>;
      let expectedRead: Promise<Response> | undefined;
      try {
        await sessionWriter.query('begin');
        await sessionWriter.query('select id from sessions where token_hash=$1 for update', [sha256(browserSession.token)]);
        expectedRead = sendPage(replacement.id);
        const until = Date.now() + 1500;
        let waiting = false;
        while (Date.now() < until && !waiting) {
          const result = await owner.query<{ found: boolean }>(`
            select exists(select 1 from pg_stat_activity where datname=current_database()
              and wait_event_type='Lock' and lower(query) like '%for share of "sessions"%') as found`);
          waiting = result.rows[0]!.found;
          if (!waiting) await delay(20);
        }
        expect(waiting).toBe(true);
        nda2 = await publishNewNda();
      } finally {
        await sessionWriter.query('rollback');
        sessionWriter.release();
      }
      const afterNda = await check(await expectedRead!, 403, 'nda_acceptance_required');
      expect(afterNda.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBeNull();
      await check(await sendPage(str.id), 403, 'nda_acceptance_required');
      expect(rendererVisits).toHaveBeenCalledTimes(2);
      await check(await get(), 403, 'nda_acceptance_required');
      await expect(requirements.confirmRenderBinding(maker.actor, fresh, ip)).rejects.toMatchObject({
        code: 'nda_acceptance_required',
      });
      await consent.accept(maker.actor, { versionNumber: nda2.versionNumber, accepted: true }, ip);
      await check(await get({ size: '1', cursor: cursorBeforeNda }), 409, 'technical_requirements_page_changed');
      await expect(requirements.confirmRenderBinding(maker.actor, fresh, ip)).rejects.toMatchObject({
        code: 'technical_requirements_document_unavailable',
      });
      expect(
        (await requirements.authorizeRender(maker.actor, { ...target, documentId: replacement.id }, ip)).ndaVersionId,
      ).toBe(nda2.id);

      await owner.query(`update policy_rule set effect='deny' where role='manufacturer' and data_class='f_forecast'
        and action='forecast.read' and condition='nda_accepted'`);
      await check(await get(), 403, 'forbidden');
      await expect(
        requirements.authorizeRender(maker.actor, { ...target, documentId: replacement.id }, ip),
      ).rejects.toMatchObject({ code: 'forbidden' });
      await owner.query(
        "update policy_rule set effect='allow' where role='manufacturer' and data_class='f_forecast' and action='forecast.read' and condition='nda_accepted'",
      );
      await restricted.query(
        `select public.technical_requirements_admin_product(
        $1,$2,$3,'retire',null,null,'Synthetic valve',$4,$5,null)`,
        [admin.id, imbc, valve, replacement.id, ktre.id],
      );
      expect((await page({ groupId: group1 })).groups[0]!.products.map((product) => product.id)).toEqual([empty]);
      await expect(
        requirements.authorizeRender(maker.actor, { ...target, documentId: replacement.id }, ip),
      ).rejects.toMatchObject({ code: 'technical_requirements_document_unavailable' });
      expect(privateReads.mock.calls.map(([, key]) => key)).toEqual([strKey, replacementKey]);
      async function createReader(role: Role, organizationType: AuthUser['organizationType'] = 'imbc') {
        const organizationId = organizationType === 'imbc' ? imbc : (
          await owner.query<{ id: string }>(
            'insert into organizations(type,name) values($1,$2) returning id',
            [organizationType, 'Synthetic technical read ' + role],
          )
        ).rows[0]!.id;
        const email = role + '@staff-technical-reader.local';
        const { id } = (await owner.query<{ id: string }>(
          "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
          [organizationId, role, email],
        )).rows[0]!;
        return authenticated({ id, organizationId, organizationType, role, email, fullName: null, locale: 'en' });
      }
      const expert = await createReader('expert');
      const director = await createReader('director');
      const administrator = await authenticated(admin);
      const operator = await createReader('operator', 'operator');
      const observer = await createReader('observer', 'observer');
      const published = await pin(otherGroup, 'str');
      await populateStorage(published.version);
      const staffList = (reader: typeof expert, overrides: Record<string, string> = {}) =>
        fetch(viewerHttp.base + staffApi + '?' + new URLSearchParams({ ...scope(reader.actor), ...overrides }),
          { headers: { cookie: `imbc-session=${reader.token}` } });
      const staffPage = (reader: typeof expert, document = published.id) =>
        fetch(`${viewerHttp.base}${staffApi}/${otherGroup}/documents/${document}/page`, {
          method: 'POST',
          headers: {
            cookie: `imbc-session=${reader.token}`, origin: 'https://imbc.example.kz', 'content-type': 'application/json',
          },
          body: JSON.stringify({ ...scope(reader.actor), page: 1, zoom: 'fit' }),
        });
      const pngReads = rendererVisits.mock.calls.length;
      for (const reader of [operator, observer, browserSession]) {
        await check(await staffList(reader), 403, 'forbidden');
        await check(await staffPage(reader), 403, 'forbidden');
      }
      await check(await staffList(expert, { expectedAccountId: director.actor.id }), 409, 'technical_requirements_account_changed');
      await check(await staffPage(expert, published.version), 404, 'technical_requirements_document_unavailable');
      expect(rendererVisits).toHaveBeenCalledTimes(pngReads);
      for (const reader of [expert, administrator, director]) {
        const result = await check(await staffList(reader), 200);
        const staffData = manufacturerTechnicalRequirementsPageSchema.parse(await result.json());
        expect(staffData.groups.flatMap(g => g.products.map(product => product.id))).toEqual([empty, otherGroup]);
        expect(staffData.groups[1]?.products[0]?.files).toEqual([{ id: published.id, kind: 'str' }]);
        const png = await check(await staffPage(reader), 200);
        expect(png.headers.get('content-type')).toBe('image/png');
        expect(png.headers.get('content-disposition')).toBeNull();
        expect(Buffer.from(await png.arrayBuffer())).toEqual(syntheticRequirementsPng(false));
      }
      const staffCursor = manufacturerTechnicalRequirementsPageSchema.parse(
        await (await check(await staffList(expert, { size: '1' }), 200)).json(),
      ).nextCursor!;
      await check(await staffList(director, { size: '1', cursor: staffCursor }), 409, 'technical_requirements_page_changed');
      await check(await staffList(expert, { size: '1', cursor: firstCursor }), 400, 'technical_requirements_cursor_invalid');
      await check(await get({ size: '1', cursor: staffCursor }), 400, 'technical_requirements_cursor_invalid');
      await check(await http.get(`/api/v1/files/${published.object}/content`, 'administrator'), 403, 'forbidden');
      await expect(restricted.query('select public.technical_requirements_staff_scope($1,$2,$1,$2)',
        [expert.actor.id, imbc])).rejects.toMatchObject({ code: '42501' });
      await expect(restricted.query('select public.technical_requirements_published_pdf_binding($1,$2,$3)',
        [{}, otherGroup, published.id])).rejects.toMatchObject({ code: '42501' });

      async function atStaffHandoff(change: (writer: pg.PoolClient) => Promise<void>, document = published.id) {
        const writer = await owner.connect();
        let pending: Promise<Response> | undefined;
        try {
          await writer.query('begin');
          await writer.query('select id from sessions where token_hash=$1 for update', [sha256(expert.token)]);
          pending = staffPage(expert, document);
          const until = Date.now() + 1500;
          let held = false;
          while (Date.now() < until && !held) {
            const state = await owner.query<{ held: boolean }>(`
              select exists(select 1 from pg_stat_activity where datname=current_database()
                and wait_event_type='Lock' and lower(query) like '%for share of "sessions"%') as held`);
            held = state.rows[0]!.held;
            if (!held) await delay(20);
          }
          expect(held).toBe(true);
          await change(writer);
          await writer.query('commit');
        } finally {
          await writer.query('rollback');
          writer.release();
        }
        return pending!;
      }
      const expertPolicy = "where role='expert' and data_class='f_forecast' and action='forecast.read' and condition='none'";
      const revokedAfterRender = await atStaffHandoff(async writer => {
        await writer.query("update policy_rule set effect='deny' " + expertPolicy);
      });
      await check(revokedAfterRender, 403, 'forbidden');
      expect(revokedAfterRender.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBeNull();
      await check(await staffList(expert), 403, 'forbidden');
      await owner.query("update policy_rule set effect='allow' " + expertPolicy);
      let newPin: Awaited<ReturnType<typeof pin>> | undefined;
      const pinChangedAfterRender = await atStaffHandoff(async () => {
        newPin = await pin(otherGroup, 'str', published.id);
      });
      await check(pinChangedAfterRender, 404, 'technical_requirements_document_unavailable');
      expect(pinChangedAfterRender.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBeNull();
      await populateStorage(newPin!.version);
      const endedAfterRender = await atStaffHandoff(async writer => {
        await writer.query('delete from sessions where id=$1', [expert.sessionId]);
      }, newPin!.id);
      await check(endedAfterRender, 401, 'technical_requirements_session_changed');
      expect(endedAfterRender.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBeNull();
      const denied = (await owner.query<{ object_id: string; count: number }>(`
        select object_id, count(*)::int as count from audit_entries where user_id=$1 and action='forecast.read'
          and outcome='denied' and object_id in ('/api/v1/staff/technical-requirements','technical_requirements.staff.render_binding')
        group by object_id order by object_id`, [expert.actor.id])).rows;
      expect(denied).toEqual([
        { object_id: staffApi, count: 2 },
        { object_id: 'technical_requirements.staff.render_binding', count: 2 },
      ]);
      // The same running session service starts using review lifecycle only once 0074 lands.
      await migrate('0074_manufacturer_portal_lifecycle');
      await applyAppRoleGrants(owner, role);
      expect(await manufacturerMenu(browserSession.token)).toStrictEqual({ published: true, expanded: true });
      const draftSession = await authenticated(draft.actor);
      expect(await manufacturerMenu(draftSession.token)).toStrictEqual({ published: false, expanded: false });
      writeNativeArtifact(
        'technical-requirements-fc08-mounted.json',
        JSON.stringify(
          {
            migrationsBefore: 53,
            migrationsAfter: 54,
            unchangedPrefix: true,
            exactCurrentAccountProfilePolicyNda: true,
            allImbcGroupsAndProducts: true,
            emptyProduct: true,
            signedSnapshotBoundCursor: true,
            exactPrivatePdfBindingAndPostRenderRecheck: true,
            mountedSyntheticSocketAndExactRead: true,
            noPngOnNdaChangeWhileFinalSessionLookupWaits: true,
            publicRawFileRoute: false,
            staffThreeAllowedRolesWithoutManufacturerNda: true,
            staffSessionPolicyAndPinRecheckedAfterRender: true,
            manufacturerCursorAndPinCompatibleThrough0059: true,
          },
          null,
          2,
        ),
      );
    } finally {
      await pageServer?.close();
      await server?.close();
      await renderer?.close();
      await runtime?.end();
      if (roleCreated) await owner.query(`drop owned by ${roleName}; drop role ${roleName}`);
      await owner.end();
    }
  }, 120_000);
});
