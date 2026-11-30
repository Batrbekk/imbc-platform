import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { preparedTechnicalRequirementsStatement } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { AuditService } from '../../src/common/audit.service.js';
import type { Env } from '../../src/config/env.js';
import * as schema from '../../src/database/schema/index.js';
import type { AuthUser } from '../../src/modules/auth/auth.types.js';
import { AgarRequestsController } from '../../src/modules/agar-cdp/agar-requests.controller.js';
import { AgarRequestsService } from '../../src/modules/agar-cdp/agar-requests.service.js';
import { OwnSiteSurveyRequestsController } from '../../src/modules/site-survey/site-survey.controller.js';
import { SiteSurveyRequestsService } from '../../src/modules/site-survey/site-survey-requests.service.js';
import { startHttp } from './http.js';
import type { seedSubmissionProfile } from './profile-submit.js';

type Fixture = Awaited<ReturnType<typeof seedSubmissionProfile>>;
/** A valid signed STR and a real SME approval ensure the pre-return token would actually permit a new request. */
export async function manufacturerDevelopmentHttp(owner: pg.Pool, runtime: pg.Pool, g: Fixture, expert: AuthUser) {
  const db = drizzle(runtime, { schema, casing: 'snake_case' }),
    audit = new AuditService(db);
  const agar = new AgarRequestsService(db, { SESSION_SECRET: randomUUID() } as Env, audit);
  const stable = (
    await owner.query('select identity_id,id from product_line where section_revision_id=$1', [g.revisions.products])
  ).rows[0]!;
  const admin = (
    await owner.query(
      "insert into user_accounts(organization_id,role,state,email) values($1,'administrator','active',$2) returning id",
      [expert.organizationId, randomUUID() + '@catalog.local'],
    )
  ).rows[0]!;
  const group = (
    await owner.query(
      "insert into dictionary_entry(dictionary_id,code,sort_order) select id,$1,1 from dictionary where code='commodity_group' returning id",
      [randomUUID()],
    )
  ).rows[0]!;
  // These PostgreSQL functions retain their historical names. Only an active IMBC expert
  // may publish technical requirements; NDA management does not grant publication.
  const createTechnicalProduct = (actorId: string) =>
    runtime.query(
      "select public.technical_requirements_admin_product($1,$2,null,'create',$3,'Synthetic pump',null,null,null,null) as item",
      [actorId, expert.organizationId, group.id],
    );
  await expect(createTechnicalProduct(admin.id)).rejects.toMatchObject({ code: '42501' });
  const product = (await createTechnicalProduct(expert.id)).rows[0]!.item;
  const pdf = readFileSync(new URL('../fixtures/files/sample.pdf', import.meta.url));
  const file = (
    await owner.query(
      "insert into file_object(organization_id,purpose,data_class) values($1,'technical_requirements','f_forecast') returning id",
      [expert.organizationId],
    )
  ).rows[0]!;
  const version = (
    await owner.query(
      "insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by) values($1,1,'fixture.pdf',$2,'application/pdf','application/pdf',$3,$4,now(),$5) returning id",
      [file.id, pdf.length, createHash('sha256').update(pdf).digest('hex'), randomUUID(), expert.id],
    )
  ).rows[0]!;
  const publishStr = (actorId: string) => runtime.query("select public.technical_requirements_admin_file($1,$2,$3,'str',null,$4,$5,$6,null)", [
    actorId,
    expert.organizationId,
    product.id,
    file.id,
    version.id,
    preparedTechnicalRequirementsStatement,
  ]);
  await expect(publishStr(admin.id)).rejects.toMatchObject({ code: '42501' });
  await publishStr(expert.id);
  await agar.decide(
    expert,
    g.profile,
    stable.identity_id,
    {
      expectedAccountId: expert.id,
      expectedOrganizationId: expert.organizationId,
      expectedProductLineId: stable.id,
      technicalProductId: product.id,
      expectedApprovalId: null,
      decision: 'approve',
    },
    null,
  );
  const http = await startHttp({
    controllers: [AgarRequestsController, OwnSiteSurveyRequestsController],
    actors: { manufacturer: g.actor },
    providers: [
      { provide: AgarRequestsService, useValue: agar },
      { provide: SiteSurveyRequestsService, useValue: new SiteSurveyRequestsService(runtime, audit) },
    ],
  });
  const identity = { expectedAccountId: g.actor.id, expectedOrganizationId: g.org };
  const ag = '/api/v1/profiles/own/agar-requests/' + stable.identity_id,
    ss = '/api/v1/profiles/' + g.profile + '/site-survey-requests';
  const post = (path: string, key: string, body: unknown) =>
    fetch(http.base + path, {
      method: 'POST',
      headers: {
        cookie: 'imbc-session=manufacturer',
        origin: 'https://imbc.example.kz',
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });
  return {
    close: () => http.close(),
    eligibility: async () => {
      const res = await http.get(
        ag +
          '?' +
          new URLSearchParams({
            ...identity,
            expectedRevisionId: g.revisions.products!,
            expectedMainRevisionId: g.revisions.main_information!,
          }),
        'manufacturer',
      );
      expect(res.status).toBe(200);
      return res.json() as Promise<{ status: string; eligibilityToken: string | null }>;
    },
    submitAgar: (token: string, key: string) => post(ag, key, { ...identity, eligibilityToken: token }),
    requestSurvey: (key: string) => post(ss, key, {}),
    count: async () =>
      (
        await owner.query(
          'select (select count(*)::integer from site_survey_request where profile_id=$1) as surveys,(select count(*)::integer from agar_cdp_operation where profile_id=$1) as agar',
          [g.profile],
        )
      ).rows[0] as { surveys: number; agar: number },
  };
}
