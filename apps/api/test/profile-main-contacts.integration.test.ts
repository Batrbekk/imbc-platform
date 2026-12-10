import { captureRevisionFileVersions } from '../src/modules/files/revision-file-snapshot.js';
import { readCatalogSection } from '../src/modules/catalog/catalog-company-projector.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  displayCompleteness,
  FILE_PURPOSES,
  ownContactsSchema,
  ownMainInformationSchema,
  ownSectionsOverviewSchema,
  PROFILE_JSON_MAX_BYTES,
  type ContactsWrite,
  type MainInformationWrite,
  type ProfileContact,
} from '@imbc/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Database } from '../src/database/database.module.js';
import * as s from '../src/database/schema/index.js';
import { ContactsHandler } from '../src/modules/profiles/contacts.handler.js';
import { MainInformationHandler } from '../src/modules/profiles/main-information.handler.js';
import { ProfileSectionsController } from '../src/modules/profiles/profile-sections.controller.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { defineSectionHandler } from '../src/modules/profiles/section-handler.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';

const ROOT = '/api/v1/profiles/own/sections';
const PHONE = '+7 (701) 000-00-00';
const CHECKED_A = new Date('2026-11-15T10:00:00Z');
const CHECKED_B = new Date('2026-11-16T10:00:00Z');

/** Saved source fixtures only: no connector, pg-boss enqueue, email, or quota call. */
function sourcePayload(name = 'Source company', count = 75) {
  return {
    basic: {
      name_ru: name,
      legal_form: 'Unmapped legal form as supplied',
      legal_address: 'Source legal address',
      fullname_director: 'Source director',
      date_registration: '2020-02-29',
      okeds: Array.from({ length: count }, (_, index) => ({
        i: `0${String(index).padStart(4, '0')}`,
        name_ru: `Source OKED ${index}`,
      })),
    },
    founders: { founders_dtl: Array.from({ length: count }, (_, index) => ({ name: `Source founder ${index}` })) },
    kzCoContact: { phones: [{ contact: PHONE }], emails: [{ contact: 'Source@company.local' }] },
  };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('MAN-06–15 main information and contacts with real handlers', () => {
  vi.setConfig({ testTimeout: 30000 });
  let pool: pg.Pool;
  let db: Database;
  let http: HttpStand;
  let profile: typeof s.manufacturerProfile.$inferSelect;
  let foreign: typeof s.manufacturerProfile.$inferSelect;
  let region: string;
  let role: string;
  let binSeed = 0;

  it('keeps every current file purpose in the PostgreSQL enum in contract order', async () => {
    const { rows } = await pool.query<{ values: string[] }>(
      'select enum_range(null::file_purpose)::text[] as values',
    );
    expect(rows[0]?.values).toEqual([...FILE_PURPOSES]);
  });

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema: s, casing: 'snake_case' });
  }, 60000);

  const entry = async (kind: string, code: string) => {
    const [dictionary] = await db.select().from(s.dictionary).where(eq(s.dictionary.code, kind));
    const [existing] = await db
      .select()
      .from(s.dictionaryEntry)
      .where(and(eq(s.dictionaryEntry.dictionaryId, dictionary!.id), eq(s.dictionaryEntry.code, code)));
    if (existing) return existing.id;
    const [row] = await db.insert(s.dictionaryEntry).values({ dictionaryId: dictionary!.id, code }).returning();
    return row!.id;
  };

  beforeEach(async () => {
    const suffix = randomUUID();
    const [org] = await db
      .insert(s.organizations)
      .values({ type: 'manufacturer', name: `Main ${suffix}`, bin: `2412${String(++binSeed).padStart(8, '0')}` })
      .returning();
    const [other] = await db
      .insert(s.organizations)
      .values({ type: 'manufacturer', name: `Foreign ${suffix}`, bin: `2412${String(++binSeed).padStart(8, '0')}` })
      .returning();
    const [account] = await db
      .insert(s.userAccounts)
      .values({ organizationId: org!.id, role: 'manufacturer', state: 'active', email: `owner-${suffix}@test.local` })
      .returning();
    const [own] = await db.insert(s.manufacturerProfile).values({ organizationId: org!.id }).returning();
    const [otherProfile] = await db.insert(s.manufacturerProfile).values({ organizationId: other!.id }).returning();
    profile = own!;
    foreign = otherProfile!;
    region = await entry('region', `KZ-${suffix}`);
    role = await entry('contact_role', 'management');
    const service = new ProfileSectionsService(pool, new AuditService(db), [
      defineSectionHandler(new MainInformationHandler()),
      defineSectionHandler(new ContactsHandler()),
    ]);
    http = await startHttp({
      controllers: [ProfileSectionsController],
      providers: [{ provide: ProfileSectionsService, useValue: service }],
      organizationId: org!.id,
      accountIds: { manufacturer: account!.id },
    });
  });

  afterEach(async () => {
    await http?.close();
  });
  afterAll(async () => {
    await pool?.end();
  });

  const mainRead = async () =>
    ownMainInformationSchema.parse(await (await http.get(`${ROOT}/main_information`, 'manufacturer')).json());
  const contactsRead = async () =>
    ownContactsSchema.parse(await (await http.get(`${ROOT}/contacts`, 'manufacturer')).json());
  const mainSave = async (data: MainInformationWrite, editVersion?: number) =>
    http.send('PUT', `${ROOT}/main_information`, 'manufacturer', {
      editVersion: editVersion ?? (await mainRead()).editVersion,
      data,
    });
  const contactsSave = (data: ContactsWrite, editVersion = 0) =>
    http.send('PUT', `${ROOT}/contacts`, 'manufacturer', { editVersion, data });
  // Обязательность как в прототипе (решение владельца 06.12.2026): описание и контактный email обязательны.
  const main = (sites = 2): MainInformationWrite => ({
    description: 'Fixture company description',
    website: 'https://company.example',
    companyPhone: PHONE,
    contactEmail: 'Company@Test.local',
    sites: Array.from({ length: sites }, (_, index) => ({
      identityId: null,
      address: `Production address ${index}`,
      city: `Production city ${index}`,
      regionId: region,
    })),
  });
  const contact = (index: number, focal = index === 0): ProfileContact => ({
    fullName: `Contact ${index}`,
    position: `Position ${index}`,
    email: `Contact${index}@Test.local`,
    phone: `+44 1234 ${String(index + 1).padStart(6, '0')}`,
    roleId: role,
    isFocalPoint: focal,
  });

  const storedSource = async (target: typeof profile, value: unknown, completedAt = CHECKED_A) => {
    let [check] = await db
      .select()
      .from(s.externalCheck)
      .where(and(eq(s.externalCheck.profileId, target.id), eq(s.externalCheck.connector, 'adata')));
    if (!check)
      [check] = await db
        .insert(s.externalCheck)
        .values({ profileId: target.id, organizationId: target.organizationId, connector: 'adata' })
        .returning();
    const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, target.organizationId));
    const [attempt] = await db
      .insert(s.externalCheckAttempt)
      .values({
        externalCheckId: check!.id,
        trigger: check!.latestAttemptId ? 'quarterly' : 'profile_created',
        state: 'received',
        bin: org!.bin!,
        requestedAt: new Date(completedAt.getTime() - 60000),
        completedAt,
        value: {
          ...(value as Record<string, unknown>),
          basic: { ...((value as { basic?: Record<string, unknown> }).basic ?? {}), biin: org!.bin! },
        },
        source: 'adata.companyInfo',
      })
      .returning();
    await db.update(s.externalCheck).set({ latestAttemptId: attempt!.id }).where(eq(s.externalCheck.id, check!.id));
    return { check: check!, attempt: attempt! };
  };

  const freezeMain = async (revisionId: string) => {
    const [section] = await db
      .select()
      .from(s.profileSection)
      .where(and(eq(s.profileSection.profileId, profile.id), eq(s.profileSection.kind, 'main_information')));
    await db.transaction(async (tx) => {
      await captureRevisionFileVersions(tx as Database, {sectionRevisionId:revisionId, organizationId:profile.organizationId});
      await tx
        .update(s.sectionRevision)
        .set({ state: 'submitted', submittedAt: new Date() })
        .where(eq(s.sectionRevision.id, revisionId));
      await tx
        .update(s.profileSection)
        .set({ workingRevisionId: null, verifiedRevisionId: revisionId })
        .where(eq(s.profileSection.id, section!.id));
      await tx.update(s.sectionRevision).set({ state: 'verified' }).where(eq(s.sectionRevision.id, revisionId));
      await tx
        .update(s.manufacturerProfile)
        .set({ status: 'verified' })
        .where(eq(s.manufacturerProfile.id, profile.id));
    });
  };

  it('persists a scoped brand, pins published logo v1, keeps it on a legacy save and separates the next draft', async () => {
    const [actor]=await db.select().from(s.userAccounts).where(eq(s.userAccounts.organizationId,profile.organizationId));
    async function object(orgId:string,purpose:"company_logo"|"cv"="company_logo") {
      const [f]=await db.insert(s.fileObject).values({organizationId:orgId,purpose,dataClass:"b_manufacturer"}).returning();
      return f!.id;
    }
    async function version(fileId:string,n:number) {
      const [v]=await db.insert(s.fileVersion).values({fileObjectId:fileId,versionNumber:n,originalName:`brand-${n}.png`,byteSize:64,
        declaredMediaType:"image/png",detectedMediaType:"image/png",storageVerifiedAt:sql`now()`,checksum:"d".repeat(64),storageKey:randomUUID(),uploadedBy:actor!.id}).returning();
      return v!.id;
    }
    const mine=await object(profile.organizationId),v1=await version(mine,1);
    const draft=ownMainInformationSchema.parse(await (await mainSave({...main(),description:"Original brand",logoFileId:mine})).json());
    expect(draft.data.logo).toMatchObject({fileId:mine,versionId:v1,versionNumber:1});
    const {description:_text,logoFileId:_logo,...legacy}=draft.data.editable;
    const noop=ownMainInformationSchema.parse(await (await mainSave(legacy,draft.editVersion)).json());
    expect(noop.editVersion).toBe(draft.editVersion);expect(noop.data.editable.description).toBe("Original brand");
    for(const forbidden of [await object(foreign.organizationId),await object(profile.organizationId,"cv")]){
      const bad=await mainSave({...legacy,logoFileId:forbidden},draft.editVersion);expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({errors:[{path:"logoFileId",code:"file_invalid"}]});
    }
    await freezeMain(draft.revisionId);await version(mine,2);
    const [section]=await db.select().from(s.profileSection).where(eq(s.profileSection.verifiedRevisionId,draft.revisionId));
    const context={profileId:profile.id,organizationId:profile.organizationId,sectionId:section!.id,revisionId:draft.revisionId,verifiedReview:true as const};
    const next=ownMainInformationSchema.parse(await (await mainSave({...legacy,description:"New private text",logoFileId:null},draft.editVersion)).json());
    expect(next.revisionId).not.toBe(draft.revisionId);expect(next.data.logo).toBeNull();
    expect(await readCatalogSection(db,context,"main_information",true)).toMatchObject({description:"Original brand",logo:{fileId:mine,versionId:v1,versionNumber:1}});
    expect((await mainRead()).data.editable.description).toBe("New private text");
    const history=await http.get(`${ROOT}/main_information/files/history`,"manufacturer");
    expect((await history.json()) as object).toMatchObject({items:expect.arrayContaining([expect.objectContaining({file:expect.objectContaining({fileId:mine,versionId:v1})})])});
  });
  it('QA-04: invalid company numbers cannot change the stored draft', async () => {
    const saved = ownMainInformationSchema.parse(await (await mainSave(main())).json());
    for (const companyPhone of ['+7701000000', '+74951234567', '+442079460958', '+770100000001']) {
      const response = await mainSave({ ...saved.data.editable, companyPhone }, saved.editVersion);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ errors: [{ path: 'companyPhone', code: 'company_phone_format' }] });
    }
    expect(await mainRead()).toMatchObject({ editVersion: saved.editVersion, data: { editable: { companyPhone: '+77010000000' } } });
  });
  it('two complete production sites and a Kazakhstan phone reach 100 without source data; identities survive correction and no-op', async () => {
    const firstResponse = await mainSave(main());
    expect(firstResponse.status).toBe(200);
    const first = ownMainInformationSchema.parse(await firstResponse.json());
    expect(first.completeness).toEqual({ percent: 100, missing: [] });
    expect(first.data.source.state).toBe('not_requested');
    expect(first.data.legalInformation.legalName).toBeNull();
    expect(first.data.editable).toMatchObject({
      companyPhone: '+77010000000',
      contactEmail: 'company@test.local',
      website: 'https://company.example/',
    });
    expect(new Set(first.data.editable.sites.map(({ identityId }) => identityId)).size).toBe(2);
    const ids = first.data.editable.sites.map(({ identityId }) => identityId);
    const corrected = structuredClone(first.data.editable);
    corrected.sites[0]!.address = 'Corrected production address';
    const next = ownMainInformationSchema.parse(await (await mainSave(corrected, first.editVersion)).json());
    expect(next.data.editable.sites.map(({ identityId }) => identityId)).toEqual(ids);
    const noOp = ownMainInformationSchema.parse(await (await mainSave(next.data.editable, next.editVersion)).json());
    expect(noOp).toMatchObject({ editVersion: next.editVersion, revisionId: next.revisionId, savedAt: next.savedAt });
    expect((await mainRead()).data.editable).toEqual(next.data.editable);
  });

  it('rejects a second site with the same normalized address, city and region', async () => {
    const input = main(1);
    const first = ownMainInformationSchema.parse(await (await mainSave(input)).json());
    const original = first.data.editable.sites[0]!;
    const response = await mainSave({ ...first.data.editable, sites: [
      original, { ...original, identityId: null, address: ' PRODUCTION   ADDRESS 0 ' },
    ] }, first.editVersion);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ errors: [{ path: 'sites.1.address', code: 'duplicate_site' }] });
    expect((await mainRead()).data.editable.sites).toEqual([original]);
  });

  // P2-08 (QA 02.12.2026), MAN-11: the form edits one field «city and address»: an edited site is written with the
  // whole text in address and city cleared. A site is complete with a region and that field; an imported row
  // with only a region stays incomplete; the edited copy of an existing site is still a duplicate.
  it('a site with region and one «city and address» field is complete; a region-only site misses only the address', async () => {
    const single = { ...main(0), sites: [{ identityId: null, address: 'Алматы, ул. Синтетическая, 1', city: null, regionId: region }] };
    const saved = ownMainInformationSchema.parse(await (await mainSave(single)).json());
    expect(saved.completeness).toEqual({ percent: 100, missing: [] });
    const regionOnly = { ...main(0), sites: [{ identityId: null, address: null, city: null, regionId: region }] };
    const partial = ownMainInformationSchema.parse(await (await mainSave(regionOnly, saved.editVersion)).json());
    expect(partial.completeness.missing).toEqual([{ path: 'sites.0.address', code: 'required' }]);
    expect(partial.data.editable.sites).toMatchObject([{ address: null, city: null, regionId: region }]);
  });

  it('rejects a second site whose single «city, address» text repeats a stored city and address', async () => {
    const first = ownMainInformationSchema.parse(await (await mainSave(main(1))).json());
    const original = first.data.editable.sites[0]!;
    const response = await mainSave({ ...first.data.editable, sites: [
      original, { identityId: null, address: ' production CITY 0,  Production address 0 ', city: null, regionId: region },
    ] }, first.editVersion);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ errors: [{ path: 'sites.1.address', code: 'duplicate_site' }] });
    expect((await mainRead()).data.editable.sites).toEqual([original]);
  });

  it('partial drafts save; source fields, BIN/login, OKED and founders are refused rather than overwritten', async () => {
    const partial: MainInformationWrite = {
      website: null,
      companyPhone: null,
      contactEmail: null,
      // SYS-06: a partial site has at least one value; a fully empty row is refused (see the A-18 test below).
      sites: [{ identityId: null, address: 'Draft site address', city: null, regionId: null }],
    };
    expect((await mainSave(partial)).status).toBe(200);
    const before = await mainRead();
    expect(before.completeness.percent).toBeLessThan(100);
    for (const key of ['bin', 'loginEmail', 'legalInformation', 'legalName', 'oked', 'founders']) {
      const response = await http.send('PUT', `${ROOT}/main_information`, 'manufacturer', {
        editVersion: before.editVersion,
        data: { ...partial, [key]: 'cannot write' },
      });
      expect(response.status).toBe(400);
    }
    expect(await mainRead()).toEqual(before);
  });

  // Owner decision 30.11.2026 (delta v1.4): data received from Adata cannot be changed by any role. The section write
  // contract has no such field, and no role other than the producer has a write route to the section at all.
  it('Adata legal data stays as received: every Adata field is refused for the producer and every other role is denied', async () => {
    await storedSource(profile, sourcePayload('Adata legal name', 2));
    const saved = ownMainInformationSchema.parse(await (await mainSave(main())).json());
    const before = await mainRead();
    expect(before.data.legalInformation).toMatchObject({
      legalName: 'Adata legal name', legalForm: 'Unmapped legal form as supplied', directorFullName: 'Source director',
      stateRegisteredOn: '2020-02-29', legalAddress: 'Source legal address',
    });
    const attempts: Record<string, unknown> = {
      legalName: 'Changed', alternativeName: 'Changed', nameEn: 'Changed', legalForm: 'Changed', legalFormId: randomUUID(),
      directorFullName: 'Changed', stateRegisteredOn: '2001-01-01', legalAddress: 'Changed', founders: ['Changed'],
      shareholders: ['Changed'], oked: [{ code: '99999', name: 'Changed' }], activity: ['99999'], bin: '000000000000',
      source: { state: 'received' }, legalInformation: { legalName: 'Changed' },
    };
    for (const [key, value] of Object.entries(attempts)) {
      const response = await http.send('PUT', `${ROOT}/main_information`, 'manufacturer', {
        editVersion: before.editVersion,
        data: { ...main(), [key]: value },
      });
      expect(response.status, key).toBe(400);
    }
    for (const role of ['expert', 'administrator', 'director', 'operator', 'observer'] as const) {
      const response = await http.send('PUT', `${ROOT}/main_information`, role, {
        editVersion: before.editVersion,
        data: { ...main(), legalName: 'Changed' },
      });
      expect(response.status, role).toBe(403);
    }
    expect((await mainRead()).data.legalInformation).toEqual(before.data.legalInformation);
    const [stored] = await db.select().from(s.mainInformation).where(eq(s.mainInformation.sectionRevisionId, saved.revisionId));
    expect(stored).toMatchObject({ legalName: 'Adata legal name', directorFullName: 'Source director', legalAddress: 'Source legal address' });
  });

  it('unavailable Adata is a source state, never a completeness requirement or leaked diagnostic payload', async () => {
    const source = await storedSource(profile, sourcePayload('Unavailable private payload', 1));
    await db
      .update(s.externalCheckAttempt)
      .set({ state: 'unavailable', failure: 'private-diagnostic-marker' })
      .where(eq(s.externalCheckAttempt.id, source.attempt.id));
    const result = ownMainInformationSchema.parse(await (await mainSave(main())).json());
    expect(result.completeness.percent).toBe(100);
    expect(result.data.source.state).toBe('unavailable');
    expect(result.data.legalInformation.legalName).toBeNull();
    expect(JSON.stringify(result)).not.toContain('Unavailable private payload');
    expect(JSON.stringify(result)).not.toContain('private-diagnostic-marker');
  });

  it('clearing unsaved source phone/email records the explicit blank choice once and never re-applies prefills', async () => {
    await storedSource(profile, sourcePayload());
    const initial = await mainRead();
    expect(initial.data.editable).toMatchObject({
      companyPhone: '+77010000000',
      contactEmail: 'source@company.local',
    });
    const blank: MainInformationWrite = { website: null, companyPhone: null, contactEmail: null, sites: [] };
    const cleared = ownMainInformationSchema.parse(await (await mainSave(blank, initial.editVersion)).json());
    expect(cleared).toMatchObject({
      editVersion: initial.editVersion + 1,
      savedAt: expect.any(String),
      revisionId: initial.revisionId,
    });
    expect(cleared.data.editable).toEqual({...blank,description:null,logoFileId:null});
    expect((await mainRead()).data.editable).toEqual({...blank,description:null,logoFileId:null});
    const repeated = ownMainInformationSchema.parse(await (await mainSave(blank, cleared.editVersion)).json());
    expect(repeated).toMatchObject({
      editVersion: cleared.editVersion,
      savedAt: cleared.savedAt,
      revisionId: cleared.revisionId,
    });
  });

  it('wrong dictionary kind and another profile site identity are rejected with field paths', async () => {
    const wrong = main(1);
    wrong.sites[0]!.regionId = role;
    expect(await (await mainSave(wrong)).json()).toMatchObject({
      status: 400,
      code: 'validation',
      errors: [{ path: 'sites.0.regionId', code: 'reference_invalid' }],
    });
    const [identity] = await db
      .insert(s.productionSiteIdentity)
      .values({ profileId: foreign.id, organizationId: foreign.organizationId })
      .returning();
    wrong.sites[0]!.regionId = region;
    wrong.sites[0]!.identityId = identity!.id;
    expect(await (await mainSave(wrong)).json()).toMatchObject({
      status: 400,
      code: 'validation',
      errors: [{ path: 'sites.0.identityId', code: 'site_invalid' }],
    });
    expect((await mainRead()).editVersion).toBe(1);
  });

  it('retired region can be retained on an existing site but cannot be selected for a new site', async () => {
    const first = ownMainInformationSchema.parse(await (await mainSave(main(1))).json());
    await db.update(s.dictionaryEntry).set({ retiredAt: new Date() }).where(eq(s.dictionaryEntry.id, region));
    const retained = structuredClone(first.data.editable);
    retained.sites[0]!.city = 'Corrected city';
    const second = ownMainInformationSchema.parse(await (await mainSave(retained, first.editVersion)).json());
    second.data.editable.sites.push({ identityId: null, address: 'New address', city: 'New city', regionId: region });
    expect(await (await mainSave(second.data.editable, second.editVersion)).json()).toMatchObject({
      status: 400,
      errors: [{ path: 'sites.1.regionId', code: 'reference_retired' }],
    });
  });

  it('current product links preserve a site identity and prevent removing the site', async () => {
    const first = ownMainInformationSchema.parse(await (await mainSave(main())).json());
    const [products] = await db
      .select()
      .from(s.profileSection)
      .where(and(eq(s.profileSection.profileId, profile.id), eq(s.profileSection.kind, 'products')));
    const [identity] = await db
      .insert(s.productLineIdentity)
      .values({ profileId: profile.id, organizationId: profile.organizationId })
      .returning();
    const [product] = await db
      .insert(s.productLine)
      .values({
        sectionRevisionId: products!.workingRevisionId!,
        organizationId: profile.organizationId,
        identityId: identity!.id,
        productionSiteIdentityId: first.data.editable.sites[0]!.identityId,
      })
      .returning();
    const correction = structuredClone(first.data.editable);
    correction.sites[0]!.address = 'Shared corrected address';
    const updated = ownMainInformationSchema.parse(await (await mainSave(correction, first.editVersion)).json());
    const remove = structuredClone(updated.data.editable);
    remove.sites.shift();
    expect(await (await mainSave(remove, updated.editVersion)).json()).toMatchObject({
      status: 400,
      errors: [{ path: 'sites', code: 'site_in_use' }],
    });
    expect((await mainRead()).data.editable.sites).toEqual(updated.data.editable.sites);
    const [stillLinked] = await db.select().from(s.productLine).where(eq(s.productLine.id, product!.id));
    expect(stillLinked!.productionSiteIdentityId).toBe(first.data.editable.sites[0]!.identityId);
  });

  it('reads complete source lists, anchors the first save, and never replaces a frozen or copied legal snapshot with a newer source response', async () => {
    await storedSource(profile, sourcePayload());
    const initial = await mainRead();
    expect(initial.data.legalInformation.oked).toHaveLength(75);
    expect(initial.data.legalInformation.founders).toHaveLength(75);
    expect(initial.data.legalInformation.oked[0]).toEqual({ code: '00000', name: 'Source OKED 0' });
    expect(initial.data.source).toEqual({ state: 'received', readAt: CHECKED_A.toISOString(), provenance: 'adata' });
    const first = ownMainInformationSchema.parse(await (await mainSave(main())).json());
    expect(first.completeness.percent).toBe(100);
    const [anchored] = await db
      .select()
      .from(s.mainInformation)
      .where(eq(s.mainInformation.sectionRevisionId, first.revisionId));
    expect(anchored).toMatchObject({ legalFormId: null, legalFormSourceName: 'Unmapped legal form as supplied' });
    expect(anchored!.legalDataCheckedAt?.toISOString()).toBe(CHECKED_A.toISOString());
    await freezeMain(first.revisionId);
    await storedSource(profile, sourcePayload('New source company', 1), CHECKED_B);
    const frozen = await mainRead();
    expect(frozen.data.legalInformation).toEqual(first.data.legalInformation);
    const workingInput = structuredClone(frozen.data.editable);
    workingInput.sites[0]!.address = 'Working corrected address';
    const copy = ownMainInformationSchema.parse(await (await mainSave(workingInput, frozen.editVersion)).json());
    expect(copy.revisionId).not.toBe(first.revisionId);
    expect(copy.data.legalInformation).toEqual(first.data.legalInformation);
    expect(copy.data.source.readAt).toBe(CHECKED_A.toISOString());
    const [oldSite] = await db
      .select()
      .from(s.productionSite)
      .where(eq(s.productionSite.mainInformationId, anchored!.id));
    expect(oldSite!.address).toBe('Production address 0');
    expect(copy.data.editable.sites[0]!.identityId).toBe(first.data.editable.sites[0]!.identityId);
  });

  it('a frozen revision without a source snapshot never reads a later global Adata response', async () => {
    const first = ownMainInformationSchema.parse(await (await mainSave(main())).json());
    await freezeMain(first.revisionId);
    await storedSource(profile, sourcePayload('Later source'));
    const frozen = await mainRead();
    expect(frozen.data.legalInformation.legalName).toBeNull();
    expect(frozen.data.legalInformation.founders).toEqual([]);
    expect(frozen.data.source.state).toBe('not_requested');
  });

  it('a legacy latest-attempt pointer to another check fails closed instead of exposing that company source payload', async () => {
    const otherSource = await storedSource(foreign, sourcePayload('Other private company', 1));
    await db.insert(s.externalCheck).values({
      profileId: profile.id,
      organizationId: profile.organizationId,
      connector: 'adata',
      latestAttemptId: otherSource.attempt.id,
    });
    const result = await mainRead();
    expect(result.data.legalInformation.legalName).toBeNull();
    expect(result.data.legalInformation.founders).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('Other private company');
  });

  it('two full contacts save with missing minimum count; three repeated roles and one focal point reach 100', async () => {
    const two = ownContactsSchema.parse(await (await contactsSave({ contacts: [contact(0), contact(1)] })).json());
    expect(two.completeness.missing).toEqual([{ path: 'contacts', code: 'contacts_too_few' }]);
    expect(two.data.contacts[0]).toMatchObject({ email: 'contact0@test.local', phone: '+441234000001' });
    const three = ownContactsSchema.parse(
      await (await contactsSave({ contacts: [...two.data.contacts, contact(2)] }, two.editVersion)).json(),
    );
    expect(three.completeness).toEqual({ percent: 100, missing: [] });
    expect(new Set(three.data.contacts.map(({ roleId }) => roleId)).size).toBe(1);
    await mainSave(main());
    const overview = ownSectionsOverviewSchema.parse(await (await http.get(ROOT, 'manufacturer')).json());
    // Семь равных весов (решение владельца 06.12.2026: «Производство» обязательно): 2 из 7 разделов.
    expect(displayCompleteness(overview.completenessPct)).toBe(28);
  });

  it('more than fifty contacts are supported and their saved order is retained', async () => {
    const contacts = Array.from({ length: 75 }, (_, index) => contact(index));
    const response = await contactsSave({ contacts });
    expect(response.status).toBe(200);
    const result = ownContactsSchema.parse(await response.json());
    expect(result.data.contacts).toHaveLength(75);
    expect(result.completeness).toEqual({ percent: 100, missing: [] });
    expect((await contactsRead()).data.contacts.map(({ fullName }) => fullName)).toEqual(
      contacts.map(({ fullName }) => fullName),
    );
  });

  it('a valid HTTP draft with 8000 partial contacts is saved despite exceeding a single-query PostgreSQL bind budget', async () => {
    const data: ContactsWrite = {
      // SYS-06: partial, not empty — one value per row (an empty row is refused, see the A-17 test below).
      contacts: Array.from({ length: 8000 }, () => ({
        fullName: null,
        position: 'Draft',
        email: null,
        phone: null,
        roleId: null,
        isFocalPoint: false,
      })),
    };
    expect(Buffer.byteLength(JSON.stringify({ editVersion: 0, data }))).toBeLessThan(PROFILE_JSON_MAX_BYTES);
    const response = await contactsSave(data);
    expect(response.status).toBe(200);
    const result = ownContactsSchema.parse(await response.json());
    expect(result.editVersion).toBe(1);
    expect(result.data.contacts).toHaveLength(8000);
    expect(result.completeness.percent).toBeLessThan(100);
    expect(result.completeness.missing).toContainEqual({ path: 'contacts', code: 'focal_point_required' });
    expect((await contactsRead()).data.contacts).toHaveLength(8000);
  });

  it('a valid HTTP draft with 10000 partial sites is saved despite exceeding a single-query PostgreSQL bind budget', async () => {
    const data: MainInformationWrite = {
      website: null,
      companyPhone: null,
      contactEmail: null,
      // SYS-06: partial, not empty — one value per row (an empty row is refused, see the A-18 test below).
      sites: Array.from({ length: 10000 }, () => ({ identityId: null, address: 'Draft', city: null, regionId: null })),
    };
    expect(Buffer.byteLength(JSON.stringify({ editVersion: 0, data }))).toBeLessThan(PROFILE_JSON_MAX_BYTES);
    const response = await mainSave(data);
    expect(response.status).toBe(200);
    const result = ownMainInformationSchema.parse(await response.json());
    expect(result.editVersion).toBe(2);
    expect(result.data.editable.sites).toHaveLength(10000);
    expect(new Set(result.data.editable.sites.map(({ identityId }) => identityId)).size).toBe(10000);
    expect(result.completeness.percent).toBeLessThan(100);
    expect(result.completeness.missing).toContainEqual({ path: 'companyPhone', code: 'required' });
    expect((await mainRead()).data.editable.sites).toHaveLength(10000);
  });

  it.each([
    [
      'email',
      'duplicate_email',
      (rows: ProfileContact[]) => {
        rows[1]!.email = ' CONTACT0@TEST.LOCAL ';
      },
    ],
    [
      'phone',
      'duplicate_phone',
      (rows: ProfileContact[]) => {
        rows[1]!.phone = '00 44 (1234) 000001';
      },
    ],
    [
      'isFocalPoint',
      'multiple_focal_points',
      (rows: ProfileContact[]) => {
        rows[1]!.isFocalPoint = true;
      },
    ],
  ] as const)('rejects normalized duplicate/focal %s before any row is saved', async (field, code, change) => {
    const rows = [contact(0), contact(1), contact(2)];
    change(rows);
    const response = await contactsSave({ contacts: rows });
    expect(response.status).toBe(400);
    const error = await response.json();
    expect(error).toMatchObject({ code: 'validation', errors: [{ path: `contacts.1.${field}`, code }] });
    expect(JSON.stringify(error)).not.toContain('Contact 0');
    expect((await contactsRead()).data.contacts).toEqual([]);
    expect((await contactsRead()).editVersion).toBe(0);
  });

  it('saves incomplete contact fields but rejects invalid phone format and reference kind with stable field errors', async () => {
    const row: ProfileContact = {
      fullName: null,
      // SYS-06: incomplete, not empty (an empty contact is refused, see the A-17 test).
      position: 'Draft position',
      email: null,
      phone: null,
      roleId: null,
      isFocalPoint: false,
    };
    const partial = ownContactsSchema.parse(await (await contactsSave({ contacts: [row] })).json());
    expect(partial.data.contacts).toEqual([row]);
    const invalid = { ...row, phone: '87010000000' };
    expect(await (await contactsSave({ contacts: [invalid] }, partial.editVersion)).json()).toMatchObject({
      status: 400,
      errors: [{ path: 'contacts.0.phone', code: 'phone_format' }],
    });
    expect(
      await (await contactsSave({ contacts: [{ ...row, roleId: region }] }, partial.editVersion)).json(),
    ).toMatchObject({ status: 400, errors: [{ path: 'contacts.0.roleId', code: 'reference_invalid' }] });
    expect((await contactsRead()).data.contacts).toEqual([row]);
  });
  // SYS-06, A-17: an empty contact row is not an entity — the save is refused with a field path and nothing is written.
  it('A-17: refuses an empty or blank-only contact row and creates no revision', async () => {
    const saved = ownContactsSchema.parse(await (await contactsSave({ contacts: [contact(0)] })).json());
    for (const blank of [
      { fullName: null, position: null, email: null, phone: null, roleId: null, isFocalPoint: false },
      { fullName: '   ', position: ' ', email: '  ', phone: ' ', roleId: null, isFocalPoint: false },
    ]) {
      const response = await contactsSave({ contacts: [contact(0), blank] }, saved.editVersion);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'validation', errors: [{ path: 'contacts.1', code: 'empty_entry' }] });
    }
    const after = await contactsRead();
    expect(after.editVersion).toBe(saved.editVersion);
    expect(after.data.contacts).toEqual(saved.data.contacts);
  });

  // SYS-06, A-18: an empty site row is refused; a region-only imported site stays a valid partial row.
  it('A-18: refuses an empty or blank-only site row and keeps the stored sites', async () => {
    const saved = ownMainInformationSchema.parse(await (await mainSave(main(1))).json());
    for (const blank of [
      { identityId: null, address: null, city: null, regionId: null },
      { identityId: null, address: '   ', city: ' ', regionId: null },
    ]) {
      const response = await mainSave({ ...saved.data.editable, sites: [...saved.data.editable.sites, blank] }, saved.editVersion);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'validation', errors: [{ path: 'sites.1', code: 'empty_entry' }] });
    }
    const after = await mainRead();
    expect(after.editVersion).toBe(saved.editVersion);
    expect(after.data.editable.sites).toEqual(saved.data.editable.sites);
  });
});
