import assert from 'node:assert/strict';
import {
  manufacturerProfileReview,
  anonymousManufacturerInquiry,
  confirmedCooperation,
  manufacturerSurvey,
  caseNames,
} from './index.mjs';
import { withDisposableMajor } from './disposable-major.mjs';
import { en, button, choose, got, marker } from './common.mjs';
export async function runLocalCases({
  runner,
  api,
  owner,
  expert,
  administrator,
  operator,
  other,
  info,
  identity,
  mark,
  receipt,
  project,
}) {
  assert(process.env.PORTAL_QA_SCOPE === 'isolated-local' && /^portalmfrqa_[0-9a-f]{12}$/.test(project));
  const ctx = {
    ...runner,
    verifyTarget: runner.assertQaWrite,
    runId: identity.runId,
    writeCases: new Set(caseNames),
    mark,
  };
  const code = 'qa_cabinet_' + identity.runId.replaceAll('-', '');
  const source = '/api/v1/dictionaries/commodity_type/entries';
  const prior = await api(administrator, source + '?status=all&q=' + code);
  assert.equal(prior.total, 0);
  const entry = await api(administrator, source, {
    method: 'POST',
    status: 201,
    data: {
      code,
      parentCode: 'A',
      names: { en: 'Synthetic fixture equipment', ru: 'Тестовое оборудование', kk: 'Сынақ жабдығы' },
    },
  });
  assert.equal(entry.entry.code, code);
  const f = {
    ...identity,
    profileId: info.profileId,
    owner,
    outsider: other,
    sessions: { operator, expert, administrator },
    commodityCode: code,
    preparePublication: async (session) => {
      const e = session.page;
      const path = '/api/v1/profiles/' + info.profileId + '/due-diligence';
      const dd = await got(ctx, e, path, 'GET', () =>
        e.goto(ctx.base + '/imbc/profiles/' + info.profileId + '/due-diligence'),
      );
      assert(!dd.record?.result);
      await button(e, en.diligence.overrideTitle).click();
      await choose(e, e.locator('#diligence-choice'), en.diligence.results.green);
      await e.locator('#diligence-comment').fill(marker(identity, 'local fixture visibility only, no provider'));
      await got(ctx, e, path + '/override', 'PUT', () => e.locator('button[form="diligence-editor"]').click());
    },
  };
  receipt.profileReview = await manufacturerProfileReview(ctx, f);
  mark('native-private-inquiry');
  receipt.nativeInquiry = await anonymousManufacturerInquiry(ctx, f);
  mark('inspection-request');
  receipt.survey = await manufacturerSurvey(ctx, f);
  mark('canonical-cooperation');
  await withDisposableMajor({ project, ctx, api, administrator, f }, async (major, org, account) => {
    receipt.cooperation = await confirmedCooperation(ctx, {
      ...f,
      majorOrganizationId: org,
      majorAccountId: account,
      sessions: { ...f.sessions, majorOperator: major },
    });
  });
}
