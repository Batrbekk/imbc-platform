import { SmeTasksService } from '../src/modules/sme-tasks/sme-tasks.service.js';
import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  agarApplicabilityReadSchema,
  agarApplicabilityReceiptSchema,
  agarCdpHistorySchema,
  catalogDownloadContext,smeAgarFieldSchema,
  agarRequestEligibilitySchema,
  agarRequestInboxSchema,
  agarRequestReceiptSchema,
  agarVerifiedProductChoicesSchema,
  ownMainInformationSchema,
  ownProductsSchema,
  preparedTechnicalRequirementsStatement,
} from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import { AgarCdpController } from '../src/modules/agar-cdp/agar-cdp.controller.js';
import { AgarCdpPublicationService } from '../src/modules/agar-cdp/agar-cdp-publication.service.js';
import { AgarCdpService } from '../src/modules/agar-cdp/agar-cdp.service.js';
import { AgarRequestsController } from '../src/modules/agar-cdp/agar-requests.controller.js';
import { AgarRequestsService } from '../src/modules/agar-cdp/agar-requests.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { ProductsHandler } from '../src/modules/profiles/products.handler.js';
import { ProfileSectionsController } from '../src/modules/profiles/profile-sections.controller.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { defineSectionHandler } from '../src/modules/profiles/section-handler.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile, submissionHandlers } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const tag = '0056_agar_request_applicability';
const pdf = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url));
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const hints = (user: AuthUser) => ({ expectedAccountId: user.id, expectedOrganizationId: user.organizationId });
type Fixture = Awaited<ReturnType<typeof seedSubmissionProfile>>;
type Maker = { fixture: Fixture; stable: string; exact: string; session: string };
type HistoryCase = { id: string; status: string; comment: string | null };

describe.skipIf(!process.env.TEST_DATABASE_URL)('IMBC-25 AGAR requests on the restricted native runtime', () => {
  const role = 'request_fixture_' + randomUUID().replaceAll('-', '');
  const roleName = pg.escapeIdentifier(role);
  const label = 'Synthetic requirements for unrelated product designation';
  let owner: pg.Pool;
  let runtime: pg.Pool;
  let rolePresent = false;
  let http: HttpStand;
  let expert: AuthUser;
  let admin: AuthUser;
  let a: Maker;
  let b: Maker;
  let draft: Maker;
  let rollover: Maker;
  let siteRollover: Maker;
  let member:Maker, nonmember:Maker, assessing:Maker;
  let advanced: HistoryCase;
  let sections: ProfileSectionsService;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  const productHandler = new ProductsHandler();

  const makerPath = (m: Maker) => `/api/v1/profiles/own/agar-requests/${m.stable}`;
  const mappingPath = (m: Maker) => `/api/v1/profiles/${m.fixture.profile}/agar-applicability/${m.stable}`;
  const legacyVerified = '/api/v1/profiles/own/sections/products/verified';
  const choicesPath = `${legacyVerified}/agar-choices`;
  const choiceHints = (m: Maker) => ({ ...hints(m.fixture.actor), expectedProfileId: m.fixture.profile });
  const eligibilityHints = (m: Maker, expectedRevisionId = m.fixture.revisions.products!,
    expectedMainRevisionId = m.fixture.revisions.main_information!) => ({ ...hints(m.fixture.actor), expectedRevisionId, expectedMainRevisionId });
  const inbox = '/api/v1/imbc/agar-requests';
  const fetchFor = (path: string, params: Record<string, string>, session?: string) =>
    fetch(`${http.base}${path}?${new URLSearchParams(params)}`, { headers: session ? { cookie: `imbc-session=${session}` } : {} });
  function post(path: string, session: string, body: Record<string, unknown>, key?: string) {
    const headers = new Headers({ origin: 'https://imbc.example.kz', 'content-type': 'application/json', cookie: `imbc-session=${session}` });
    if (key !== undefined) headers.set('idempotency-key', key);
    return fetch(http.base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  }
  const makerGet = (m: Maker, revision?: string, mainRevision?: string) =>
    fetchFor(makerPath(m), eligibilityHints(m, revision, mainRevision), m.session);
  const submit = (m: Maker, eligibilityToken: string, key: string) =>
    post(makerPath(m), m.session, { ...hints(m.fixture.actor), eligibilityToken }, key);
  async function check(response: Response, status: number, code?: string) {
    const data: unknown = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    expect(response.headers.get('cache-control')).toContain('no-store');
    if (code) expect(data).toMatchObject({ code });
    return data;
  }
  async function eligibility(m: Maker) {
    return agarRequestEligibilitySchema.parse(await check(await makerGet(m), 200));
  }
  async function decide(m: Maker, technicalProductId: string, expectedApprovalId: string | null, decision: 'approve' | 'revoke' = 'approve') {
    return agarApplicabilityReceiptSchema.parse(await check(await post(mappingPath(m), 'expert', {
      ...hints(expert), expectedProductLineId: m.exact, technicalProductId, expectedApprovalId, decision,
    }), 200));
  }
  async function technical(code: string = randomUUID(), name?: string) {
    const { id: group } = (await owner.query<{ id: string }>(
      "insert into dictionary_entry(dictionary_id,code,sort_order) select id,$1,10 from dictionary where code='commodity_group' returning id",
      [code],
    )).rows[0]!;
    if (name) await owner.query(
      "insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'en',$2),($1,'ru',$3),($1,'kk',$4)",
      [group, name, `${name} RU`, `${name} KK`],
    );
    return (await runtime.query<{ value: { id: string } }>(
      "select public.technical_requirements_admin_product($1,$2,null,'create',$3,$4,null,null,null,null) value",
      [admin.id, admin.organizationId, group, label],
    )).rows[0]!.value.id;
  }
  async function pin(t: string, previous: string | null) {
    const { id: f } = (await owner.query<{ id: string }>(
      "insert into file_object(organization_id,purpose,data_class) values($1,'technical_requirements','f_forecast') returning id",
      [admin.organizationId],
    )).rows[0]!;
    const { id: v } = (await owner.query<{ id: string }>(`insert into file_version(file_object_id,version_number,original_name,byte_size,
      declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by)
      values($1,1,'Synthetic unpublished filename.pdf',$2,'application/pdf','application/pdf',$3,$4,now(),$5) returning id`,
    [f, pdf.length, sha(pdf), randomUUID(), admin.id])).rows[0]!;
    return (await runtime.query<{ value: { file: { id: string } } }>(
      "select public.technical_requirements_admin_file($1,$2,$3,'str',$4,$5,$6,$7,null) value",
      [admin.id, admin.organizationId, t, previous, f, v, preparedTechnicalRequirementsStatement],
    )).rows[0]!.value.file.id;
  }
  async function stats() {
    return (await owner.query(`select
      (select count(*) from notification) as notifications,(select count(*) from site_survey_record) as surveys,
      (select count(*) from site_survey_request) as survey_requests,
      (select count(*) from site_survey_notice_outbox) as survey_outbox,
      (select count(*) from pgboss_auth_test.job where name='notify') as notify_jobs,
      (select count(*) from nda_version) as nda_versions,
      (select count(*) from catalog_tier3_product) as tier3`)).rows[0];
  }

  beforeAll(async () => {
    expect(nativeContext().mode).toBe('current');
    owner = openTestPool();
    await resetDatabase(owner);
    const migrate = (untilTag: string) => applyMigrations(owner, migrations, undefined, { untilTag });
    await migrate('0032_file_cutover_prepare');
    const drain = absentLegacyFixtureProcesses(owner);
    await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
    await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), { filesBucket: 'synthetic-agar', legacyBucket: 'synthetic-agar-legacy', drain });
    await migrate('0055_forecast_admin_workspace');
    const journal = async () => (await owner.query<{ hash: string; created_at: string }>(
      'select hash,created_at from drizzle.__drizzle_migrations order by id',
    )).rows;
    const prior = await journal();
    expect(prior).toHaveLength(56);
    workflow = await createVerifiedFixtureWorkflow(owner);
    expert = workflow.expert;
    async function manufacturer(session: string, verified: boolean): Promise<Maker> {
      const fixture = await seedSubmissionProfile(owner);
      if (verified) await workflow.verify(fixture);
      const line = (await owner.query<{ id: string; identity_id: string }>(
        'select id,identity_id from product_line where section_revision_id=$1',
        [fixture.revisions.products],
      )).rows[0]!;
      return { fixture, stable: line.identity_id, exact: line.id, session };
    }
    member=await manufacturer('field-member',true);nonmember=await manufacturer('field-nonmember',true);assessing=await manufacturer('field-assessing',true);
    a = await manufacturer('maker-a', true);
    b = await manufacturer('maker-b', true);
    draft = await manufacturer('maker-draft', false);
    rollover = await manufacturer('maker-rollover', false);
    siteRollover = await manufacturer('maker-site-rollover', false);
    const { id } = (await owner.query<{ id: string }>(
      "insert into user_accounts(organization_id,role,state,email) values($1,'administrator','active','administrator@agar-request.local') returning id",
      [expert.organizationId],
    )).rows[0]!;
    admin = { id, role: 'administrator', organizationId: expert.organizationId, organizationType: 'imbc', locale: 'en', email: 'administrator@agar-request.local', fullName: null };

    await owner.query(`create role ${roleName} nologin`);
    rolePresent = true;
    await applyAppRoleGrants(owner, role);
    runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 5 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' });
    const audit = new AuditService(db);
    const cdp = new AgarCdpService(runtime, audit, new AgarCdpPublicationService());
    advanced = await cdp.create(expert, b.fixture.profile, {
      productLineIdentityId: b.stable, status: 'report_issued', executionPercent: '70.00', reportFileId: null, comment: 'Preexisting expert work',
    }, randomUUID());
    const historyBefore = await cdp.history(expert, b.fixture.profile, advanced.id, {});
    await migrate(tag);
    const complete = await journal();
    expect(complete).toHaveLength(57);
    expect(complete.slice(0, 56)).toEqual(prior);
    expect(complete.at(-1)?.hash).toBe(sha(readFileSync(`${migrations}/${tag}.sql`)));
    expect(await cdp.history(expert, b.fixture.profile, advanced.id, {})).toEqual(historyBefore);
    await migrate(tag);
    expect(await journal()).toEqual(complete);
    // The upgrade proof above freezes 0056; exercise the current HTTP service with its lifecycle migration.
    await migrate('0078_manufacturer_development_access');
    await migrate('0079_sme_task_assignments');
    await migrate('0087_sme_inspection_sites'); // The current section reader uses the accepted logo and personnel fields.
    await workflow.close();workflow=await createVerifiedFixtureWorkflow(owner);
    await workflow.verify(rollover.fixture);await workflow.verify(siteRollover.fixture);
    await applyAppRoleGrants(owner, role);
    sections = new ProfileSectionsService(runtime, audit, submissionHandlers().map((handler) =>
      handler.kind === 'products' ? defineSectionHandler(productHandler) : handler));
    http = await startHttp({
      controllers: [AgarRequestsController, AgarCdpController, ProfileSectionsController],
      actors: { expert, administrator: admin },
      actorsBySession: { [member.session]:member.fixture.actor,[nonmember.session]:nonmember.fixture.actor,[assessing.session]:assessing.fixture.actor,[a.session]: a.fixture.actor, [b.session]: b.fixture.actor, [draft.session]: draft.fixture.actor,
        [rollover.session]: rollover.fixture.actor, [siteRollover.session]: siteRollover.fixture.actor },
      providers: [
        { provide: AgarRequestsService, useValue: new AgarRequestsService(db, { SESSION_SECRET: randomUUID() } as Env, audit) },
        { provide: AgarCdpService, useValue: cdp },
        { provide: ProfileSectionsService, useValue: sections },
      ],
    });
    writeNativeArtifact('agar-56-prefix.json', JSON.stringify({ prefix: prior.length, current: complete.length, latest: complete.at(-1)?.hash, retainedOperations: historyBefore.items.length, replayUnchanged: true }) + '\n');
  });

  afterAll(async () => {
    await http?.close();
    await workflow?.close();
    await runtime?.end();
    if (rolePresent) {
      await owner.query(`drop owned by ${roleName}`);
      await owner.query(`drop role ${roleName}`);
    }
    await owner?.end();
  });

  it('binds the browser to active own identity and refuses suggestions based on product names alone', async () => {
    await check(await fetchFor(makerPath(a), eligibilityHints(a)), 401, 'unauthenticated');
    await check(await fetchFor(makerPath(a), eligibilityHints(b), a.session), 409, 'agar_request_account_changed');
    await check(await fetchFor(mappingPath(a), hints(admin), 'administrator'), 403, 'forbidden');
    await check(await fetchFor(inbox, hints(a.fixture.actor), a.session), 403, 'forbidden');
    expect(agarRequestEligibilitySchema.parse(await check(await fetchFor(makerPath(a), eligibilityHints(b), b.session), 200)))
      .toMatchObject({ status: 'product_not_current', profileId: b.fixture.profile, eligibilityToken: null });
    expect(await eligibility(draft)).toMatchObject({ status: 'profile_not_verified', eligibilityToken: null });
    expect(await eligibility(a)).toMatchObject({ status: 'no_current_match', eligibilityToken: null });
    const available = (await runtime.query(`select
      has_table_privilege(current_user,'agar_cdp_request_evidence','SELECT,INSERT') as evidence,
      has_table_privilege(current_user,'product_line_requirements_product','SELECT,INSERT') as mapping,
      has_function_privilege(current_user,'agar_request_lock_str(uuid)','EXECUTE') as private_pin`)).rows[0];
    expect(available).toEqual({ evidence: false, mapping: false, private_pin: false });
  });

  it('rejects a crossed browser session or profile before reading the verified product section', async () => {
    const read = vi.spyOn(productHandler, 'read');
    try {
      const crossed = await check(await fetchFor(choicesPath, choiceHints(a), b.session), 409, 'agar_request_account_changed');
      expect(JSON.stringify(crossed)).not.toContain(b.stable);
      expect(JSON.stringify(crossed)).not.toContain(b.fixture.revisions.products);
      expect(JSON.stringify(crossed)).not.toContain('Widget');
      await check(await fetchFor(choicesPath, { ...choiceHints(a), expectedProfileId: b.fixture.profile }, a.session),
        409, 'agar_request_account_changed');
      await check(await fetchFor(choicesPath, hints(a.fixture.actor), a.session), 400, 'validation');
      expect(read).not.toHaveBeenCalled();
      const own = await check(await fetchFor(choicesPath, choiceHints(a), a.session), 200);
      expect(agarVerifiedProductChoicesSchema.parse(own)).toMatchObject({
        reviewer: hints(a.fixture.actor), profileId: a.fixture.profile, revisionId: a.fixture.revisions.products,
        mainRevisionId: a.fixture.revisions.main_information, items: [{ productLineIdentityId: a.stable, nameEn: 'Widget',
          tnVedCode: '0012345678', site: { city: 'Almaty', address: 'Factory street' } }],
      });
      expect(JSON.stringify(own)).not.toContain('editable');
      expect(read).toHaveBeenCalledTimes(1);
      expect(await check(await fetchFor(legacyVerified, {}, b.session), 200)).toMatchObject({
        profileId: b.fixture.profile, section: { kind: 'products', revisionId: b.fixture.revisions.products },
      });
    } finally {
      read.mockRestore();
    }
  });

  it('rejects the displayed prior revision after the same stable product is verified and matched again', async () => {
    const t = await technical();
    const reviewedBefore = await decide(rollover, t, null);
    await pin(t, null);
    const before = agarVerifiedProductChoicesSchema.parse(await check(await fetchFor(choicesPath, choiceHints(rollover), rollover.session), 200));
    expect(before.items[0]?.nameEn).toBe('Widget');
    const existing = await eligibility(rollover);
    expect(existing.status).toBe('eligible');
    const current = ownProductsSchema.parse(await sections.read(rollover.fixture.actor, 'products'));
    const editable = current.data!.editable;
    await sections.save(rollover.fixture.actor, 'products', {
      editVersion: current.editVersion,
      data: { ...editable, products: editable.products.map((line) => ({ ...line, nameEn: 'Revised own Widget' })) },
    });
    // The draft does not invalidate either the visible verified label or the old exact match.
    expect(await eligibility(rollover)).toEqual(existing);
    await workflow.verify(rollover.fixture);
    const refreshed = agarVerifiedProductChoicesSchema.parse(await check(await fetchFor(choicesPath, choiceHints(rollover), rollover.session), 200));
    expect(refreshed.revisionId).not.toBe(before.revisionId);
    expect(refreshed.items[0]).toMatchObject({ productLineIdentityId: rollover.stable, nameEn: 'Revised own Widget' });
    const exact = (await owner.query<{ id: string }>('select id from product_line where identity_id=$1 and section_revision_id=$2',
      [rollover.stable, refreshed.revisionId])).rows[0]!.id;
    await decide({ ...rollover, exact }, t, reviewedBefore.approval.id);
    const conflict = await check(await makerGet(rollover, before.revisionId), 409, 'agar_request_revision_changed');
    expect(conflict).not.toHaveProperty('eligibilityToken');
    expect(agarRequestEligibilitySchema.parse(await check(await makerGet(rollover, refreshed.revisionId), 200)))
      .toMatchObject({ status: 'eligible', eligibilityToken: expect.any(String) });
  });

  it('requires live Class F read for SME setup without changing Class C history or the manufacturer evidence lane', async () => {
    const t = await technical('AGAR-METAL', 'Synthetic metal group');
    const other = await technical('AGAR-ENERGY', 'Synthetic energy group');
    const ownC = `/api/v1/profiles/${b.fixture.profile}/agar-cdp`;
    const chooser = () => fetchFor(mappingPath(a), hints(expert), 'expert');
    const permitted = agarApplicabilityReadSchema.parse(await check(await chooser(), 200));
    for (const [technicalProductId, code, name] of [[t, 'AGAR-METAL', 'Synthetic metal group'], [other, 'AGAR-ENERGY', 'Synthetic energy group']] as const)
      expect(permitted.candidates.find((item) => item.technicalProductId === technicalProductId)).toMatchObject({
        productLabel: label, commodityGroupCode: code, commodityGroupNames: { en: name, kk: `${name} KK`, ru: `${name} RU` },
      });
    await owner.query("update policy_rule set effect='deny' where role='expert' and action='forecast.read' and data_class='f_forecast'");
    try {
      const denied = await check(await chooser(), 403, 'agar_request_forbidden');
      expect(JSON.stringify(denied)).not.toContain(label);
      expect(JSON.stringify(denied)).not.toContain('AGAR-METAL');
      await check(await post(mappingPath(a), 'expert', {
        ...hints(expert), technicalProductId: t, expectedProductLineId: a.exact, expectedApprovalId: null, decision: 'approve',
      }), 403, 'agar_request_forbidden');
      expect((await owner.query('select count(*)::int n from product_line_requirements_product where technical_requirements_product_id=$1', [t])).rows[0]?.n).toBe(0);
      await check(await fetchFor(ownC, {}, 'expert'), 200);
      await check(await fetchFor(inbox, hints(expert), 'expert'), 200);
      expect(await eligibility(a)).toMatchObject({ status: 'no_current_match', eligibilityToken: null });
    } finally {
      await owner.query("update policy_rule set effect='allow' where role='expert' and action='forecast.read' and data_class='f_forecast'");
    }
  });

  it('needs explicit SME approval and an exact live STR; simultaneous submits record one fact and replay after replacement', async () => {
    const t = await technical();
    const page = agarApplicabilityReadSchema.parse(await check(await fetchFor(mappingPath(a), hints(expert), 'expert'), 200));
    expect(page.verifiedProduct).toMatchObject({ id: a.exact });
    expect(page.candidates.find((entry) => entry.technicalProductId === t)).toMatchObject({ approval: null, hasLiveStr: false });
    const approval = await decide(a, t, null);
    expect(await eligibility(a)).toMatchObject({ status: 'no_current_str', eligibilityToken: null });
    await check(await post(mappingPath(a), 'expert', { ...hints(expert), technicalProductId: t, expectedProductLineId: a.exact, expectedApprovalId: null, decision: 'approve' }), 409, 'agar_request_evidence_changed');
    const old = await pin(t, null);
    const previousToken = (await eligibility(a)).eligibilityToken!;
    const live = await pin(t, old);
    const observed = await eligibility(a);
    const token = observed.eligibilityToken!;
    expect(token).not.toBe(previousToken);
    expect(observed).toEqual({ reviewer: hints(a.fixture.actor), profileId: a.fixture.profile, productLineIdentityId: a.stable, status: 'eligible', eligibilityToken: token });
    expect(JSON.stringify(observed)).not.toContain(label);
    expect(JSON.stringify(observed)).not.toContain(live);
    await check(await submit(a, previousToken, randomUUID()), 409, 'agar_request_evidence_changed');
    const before = await stats();
    const key = randomUUID();
    const [x, y] = await Promise.all([submit(a, token, key), submit(a, token, key)]);
    const receipt = agarRequestReceiptSchema.parse(await check(x, 200));
    expect(await check(y, 200)).toEqual(receipt);
    expect(receipt).toEqual({ id: receipt.id, profileId: a.fixture.profile, productLineIdentityId: a.stable, kind: 'agar', status: 'requested', disposition: 'created' });
    expect(await stats()).toEqual(before);
    await decide(a, t, approval.approval.id, 'revoke');
    await pin(t, live);
    expect(await check(await submit(a, token, key), 200)).toEqual(receipt);
    await check(await submit(a, previousToken, key), 409, 'agar_request_key_conflict');
    await check(await submit(a, token, randomUUID()), 409, 'agar_request_already_recorded');
    const proof = (await owner.query(`select e.str_attachment_id,e.mapping_approval_id,count(*) over()::int total
      from agar_cdp_request_evidence e where e.record_id=$1`, [receipt.id])).rows;
    expect(proof).toEqual([{ str_attachment_id: live, mapping_approval_id: approval.approval.id, total: 1 }]);
    const sme=new SmeTasksService(runtime,new AuditService(workflow.db));
    const task=await sme.detail(expert,'expert','agar_assessment',receipt.id,null);
    expect(task.task).toMatchObject({id:receipt.id,kind:'agar_assessment',profileId:a.fixture.profile,productId:a.stable,status:'free',revision:'0'});
    const duplicates=await sme.list(expert,'expert',{kind:'agar_assessment',q:receipt.id},null);expect(duplicates.items.map(t=>t.id)).toEqual([receipt.id]);
    const own=await sme.change(expert,'agar_assessment',receipt.id,'claim',{expectedRevision:'0'},null);expect(own.task.owner?.id).toBe(expert.id);

    const history = agarCdpHistorySchema.parse(await check(await fetchFor(`/api/v1/profiles/${a.fixture.profile}/agar-cdp/${receipt.id}/history`, {}, 'expert'), 200));
    expect(history.items).toEqual([expect.objectContaining({ action: 'agar_cdp.requested', before: null, after: expect.objectContaining({
      source: 'manufacturer_request', status: 'requested', requestedByManufacturer: true, recordedBy: null,
    }) })]);
  });

  it('adds the manufacturer fact to advanced SME records without rewriting any existing business fields', async () => {
    const t = await technical();
    await decide(b, t, null);
    await pin(t, null);
    const exactBefore = (await owner.query("select to_jsonb(r)-'requested_by_manufacturer' val from agar_cdp_record r where id=$1", [advanced.id])).rows[0]?.val;
    const token = (await eligibility(b)).eligibilityToken!;
    const key = randomUUID();
    const before = await stats();
    expect(agarRequestReceiptSchema.parse(await check(await submit(b, token, key), 200)))
      .toMatchObject({ id: advanced.id, kind: 'agar', status: 'report_issued', disposition: 'attached' });
    expect(await stats()).toEqual(before);
    expect((await owner.query("select to_jsonb(r)-'requested_by_manufacturer' val,r.requested_by_manufacturer from agar_cdp_record r where id=$1", [advanced.id])).rows[0])
      .toEqual({ val: exactBefore, requested_by_manufacturer: true });
    const history = agarCdpHistorySchema.parse(await check(await fetchFor(`/api/v1/profiles/${b.fixture.profile}/agar-cdp/${advanced.id}/history`, {}, 'expert'), 200));
    expect(history.items.map(({ action, before, after }) => [action, before?.requestedByManufacturer, after.requestedByManufacturer, after.status])).toEqual([
      ['agar_cdp.requested', false, true, 'report_issued'],
      ['agar_cdp.created', undefined, false, 'report_issued'],
    ]);
    const first = agarRequestInboxSchema.parse(await check(await fetchFor(inbox, { ...hints(expert), size: '1' }, 'expert'), 200));
    expect(first.items).toEqual([expect.objectContaining({ id: advanced.id, status: 'report_issued', productLineIdentityId: b.stable })]);
    const rest = agarRequestInboxSchema.parse(await check(await fetchFor(inbox, { ...hints(expert), after: first.nextAfter! }, 'expert'), 200));
    expect(rest.items).toEqual([expect.objectContaining({ status: 'requested', productLineIdentityId: a.stable })]);
    await owner.query("update policy_rule set effect='deny' where role='manufacturer' and action='tier.request' and data_class='c_imbc'");
    try {
      await check(await submit(b, token, key), 403, 'agar_request_forbidden');
    } finally {
      await owner.query("update policy_rule set effect='allow' where role='manufacturer' and action='tier.request' and data_class='c_imbc'");
    }
  });

  it('binds a verified site address into the token and retains committed replay after Main-only verification', async () => {
    const m = siteRollover;
    const t = await technical();
    const match = await decide(m, t, null);
    await pin(t, null);
    const chooser = async () => agarVerifiedProductChoicesSchema.parse(await check(await fetchFor(choicesPath, choiceHints(m), m.session), 200));
    const before = await chooser();
    const oldToken = (await eligibility(m)).eligibilityToken!;
    expect(oldToken).toMatch(/^[0-9a-f]{64}$/u);
    expect(before.items[0]?.site?.address).toBe('Factory street');
    const verifiedAt = async () => (await owner.query<{ verified_at: Date }>(
      'select verified_at from manufacturer_profile where id=$1', [m.fixture.profile])).rows[0]?.verified_at;
    const previousVerifiedAt = await verifiedAt();
    const editAddress = async (address: string) => {
      const main = ownMainInformationSchema.parse(await sections.read(m.fixture.actor, 'main_information'));
      const editable = main.data!.editable;
      await sections.save(m.fixture.actor, 'main_information', { editVersion: main.editVersion,
        data: { ...editable, sites: editable.sites.map((site) => ({ ...site, address })) } });
    };
    await editAddress('Revised factory street');
    expect(await chooser()).toEqual(before);
    expect((await eligibility(m)).eligibilityToken).toBe(oldToken);
    await workflow.verify(m.fixture);
    const after = await chooser();
    expect(after.revisionId).toBe(before.revisionId);
    expect(after.mainRevisionId).not.toBe(before.mainRevisionId);
    expect(after.items[0]).toMatchObject({ productLineIdentityId: m.stable,
      site: { city: 'Almaty', address: 'Revised factory street' } });
    expect(await verifiedAt()).toEqual(previousVerifiedAt);
    const applicability = agarApplicabilityReadSchema.parse(await check(await fetchFor(mappingPath(m), hints(expert), 'expert'), 200));
    expect(applicability.candidates.find((candidate) => candidate.technicalProductId === t)?.approval)
      .toEqual(match.approval);
    const staleGet = await check(await makerGet(m, before.revisionId, before.mainRevisionId), 409, 'agar_request_revision_changed');
    expect(staleGet).not.toHaveProperty('eligibilityToken');
    await check(await submit(m, oldToken, randomUUID()), 409, 'agar_request_evidence_changed');
    const fresh = agarRequestEligibilitySchema.parse(await check(await makerGet(m, after.revisionId, after.mainRevisionId), 200));
    expect(fresh.eligibilityToken).not.toBe(oldToken);
    const key = randomUUID();
    const receipt = agarRequestReceiptSchema.parse(await check(await submit(m, fresh.eligibilityToken!, key), 200));
    await editAddress('Newest factory street');
    await workflow.verify(m.fixture);
    expect((await chooser()).mainRevisionId).not.toBe(after.mainRevisionId);
    expect(await check(await submit(m, fresh.eligibilityToken!, key), 200)).toEqual(receipt);
  });
  it('protects an active requested assessment on transfer and retains independent SME programme maintenance after its first real outcome',async()=>{
    const sme=new SmeTasksService(runtime,new AuditService(workflow.db)),cdp=new AgarCdpService(runtime,new AuditService(workflow.db),new AgarCdpPublicationService());
    const other={...expert,id:randomUUID(),email:randomUUID()+'@agar.local'};
    await owner.query("insert into user_accounts(id,organization_id,role,state,email)values($1,$2,'expert','active',$3)",[other.id,other.organizationId,other.email]);
    const requested=(await sme.list(expert,'expert',{kind:'agar_assessment'},null)).items.find(t=>t.profileId===a.fixture.profile)!;
    const transferred=await sme.change(admin,'agar_assessment',requested.id,'assign',{expectedRevision:requested.revision,expertId:other.id,comment:'Product assessment'},null);
    const native=await cdp.read(other,a.fixture.profile,requested.id);
    const input={expectedUpdatedAt:native.updatedAt,status:'technical_assessment_done',executionPercent:null,reportFileId:null,comment:null};
    await expect(cdp.update(expert,a.fixture.profile,requested.id,input,randomUUID())).rejects.toMatchObject({status:403});
    const done=await cdp.update(other,a.fixture.profile,requested.id,input,randomUUID());
    expect((await sme.detail(other,'expert','agar_assessment',requested.id,null)).task).toMatchObject({status:'completed',owner:{id:other.id},productId:a.stable});
    await expect(sme.change(other,'agar_assessment',requested.id,'release',{expectedRevision:transferred.task.revision},null)).rejects.toMatchObject({status:409});
    expect((await cdp.update(expert,a.fixture.profile,requested.id,{...input,expectedUpdatedAt:done.updatedAt,status:'paused'},randomUUID())).status).toBe('paused');
  });

  it('records a fresh assessment with the exact STR and plan; only an existing annual participant changes',async()=>{
    await applyMigrations(owner,migrations,undefined,{untilTag:'0089_sme_agar_decision'});
    await applyAppRoleGrants(owner,role);
    const yr=(await owner.query("select extract(year from now() at time zone 'Asia/Almaty')::int y")).rows[0].y;
    await owner.query("insert into agar_program_participant(program_year,profile_id,status)values($1,$2,'under_assessment')",[yr,member.fixture.profile]);
    const sme=new SmeTasksService(runtime,new AuditService(workflow.db));
    const reads=(p:string)=>fetchFor(p,{},'expert');
    for (const m of [member,nonmember,assessing]){
      const tech=await technical(),doc=await pin(tech,null);
      const approval=await decide(m,tech,null);const eligibilityRow=await eligibility(m);
      const requested=agarRequestReceiptSchema.parse(await check(await submit(m,eligibilityRow.eligibilityToken!,randomUUID()),200));
      const rid=requested.id;const p='/api/v1/profiles/'+m.fixture.profile+'/agar-cdp/'+rid+'/assessment';
      expect((await reads(p)).status).toBe(404);
      const taken=await sme.change(expert,'agar_assessment',rid,'claim',{expectedRevision:'0'},null);
      const view=smeAgarFieldSchema.parse(await check(await reads(p),200));
      expect(view.product).toMatchObject({id:m.stable,productLineId:m.exact,current:true});
      expect(view.str).toMatchObject({productId:tech,documentId:doc});expect(view.decision).toBeNull();
      const dto={expectedRevision:taken.task.revision,expectedUpdatedAt:view.expectedUpdatedAt,productLineId:m.exact,documentId:doc,status:'in_implementation',plan:'Check the pilot batch',reportFileId:null};
      const send=(data:object,key:string,actor=expert)=>fetch(http.base+p,{method:'POST',headers:{origin:'https://imbc.example.kz',cookie:'imbc-session=expert','content-type':'application/json','x-imbc-catalog-context':catalogDownloadContext(actor),'idempotency-key':key},body:JSON.stringify(data)});
      expect((await send({...dto,status:'recommendations_issued'},randomUUID())).status).toBe(400);
      expect((await send({...dto,productLineId:a.exact},randomUUID())).status).toBe(409);
      expect((await send(dto,randomUUID(),admin)).status).toBe(409);
      const revoked=await decide(m,tech,approval.approval.id,'revoke');
      expect(smeAgarFieldSchema.parse(await check(await reads(p),200)).str).toBeNull();
      expect((await send(dto,randomUUID())).status).toBe(409);
      await decide(m,tech,revoked.approval.id);
      const newer=await pin(tech,doc);
      expect((await send(dto,randomUUID())).status).toBe(409);
      const submitted={...dto,documentId:newer,reportFileId:null as string|null};
      if(m===assessing)submitted.status='under_assessment';
      if(m===nonmember){
        submitted.status='recommendations_issued';
        const createReport=async(media:string)=>{const object=(await owner.query("insert into file_object(organization_id,purpose,data_class) values($1,'agar_cdp_report','c_imbc') returning id",[m.fixture.org])).rows[0].id;
          await owner.query("insert into file_version(file_object_id,version_number,original_name,byte_size,detected_media_type,declared_media_type,checksum,storage_key,storage_verified_at,uploaded_by) values($1,1,'Assessment',$2,$3,$3,$4,$5,now(),$6)",[object,pdf.length,media,sha(pdf),randomUUID(),expert.id]);return object;};
        const image=await createReport('image/png');expect((await send({...submitted,reportFileId:image},randomUUID())).status).toBe(400);
        submitted.reportFileId=await createReport('application/pdf');
      }
      const key=randomUUID(),result=await Promise.all([send(submitted,key),send(submitted,key)]);
      for(const response of result){const v=smeAgarFieldSchema.parse(await check(response,201));expect(v.decision).toMatchObject({status:submitted.status,plan:dto.plan,programYear:m===member?yr:null});}
      expect((await send({...dto,documentId:newer},randomUUID())).status).toBe(409);
      expect((await sme.detail(expert,'expert','agar_assessment',rid,null)).task.status).toBe('completed');
      const scoped=new AgarCdpService(runtime,new AuditService(workflow.db),new AgarCdpPublicationService());
      const oldRows=await scoped.ownStatuses(m.fixture.actor,{});const newRows=await scoped.ownStatuses(m.fixture.actor,{},null,true);
      expect(oldRows.items[0]).not.toHaveProperty('assessmentStatus');
      expect(newRows.items[0]).toMatchObject({id:rid,assessmentStatus:submitted.status});
      expect(newRows.items[0]).not.toHaveProperty('plan');
      if(m===assessing)expect(oldRows.items[0]?.status).toBe('requested'); // No evidence that a technical assessment was completed.

      expect((await owner.query('select status from agar_program_participant where profile_id=$1 and program_year=$2',[m.fixture.profile,yr])).rows).toEqual(m===member?[{status:'in_implementation'}]:[]);
    }
  });

});
