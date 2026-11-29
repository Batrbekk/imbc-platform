import assert from 'node:assert/strict';
import {
  manufacturerProfileReview,
  anonymousManufacturerInquiry,
  confirmedCooperation,
  manufacturerSurvey,
  caseNames,
} from './index.mjs';
import { prepareProfile } from '../manufacturer-request/profile.mjs';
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
  const raw = process.env.PORTAL_MFR_MATRIX_CASES;
  const wanted = new Set(raw ? raw.split(',') : caseNames);
  assert(wanted.size > 0 && [...wanted].every((v) => caseNames.includes(v)));
  const ctx = { ...runner, verifyTarget: runner.assertQaWrite, runId: identity.runId, writeCases: wanted, mark };
  const code = 'qa_cabinet_' + identity.runId.replaceAll('-', '');
  if (wanted.has('manufacturer-profile-review')) {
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
  } else {
    // Only a precondition for these three separately runnable cases, never recorded as E2E profile proof.
    await prepareProfile({
      api,
      owner,
      administrator,
      expert,
      info,
      identity: { ...identity, siteAddress: marker(identity, 'workshop') },
      receipt,
      mark,
    });
    receipt.isolatedApiProfilePrecondition = 1;
  }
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
  if (wanted.has('manufacturer-profile-review')) receipt.profileReview = await manufacturerProfileReview(ctx, f);
  if (wanted.has('anonymous-manufacturer-inquiry')) {
    mark('native-private-inquiry');
    receipt.nativeInquiry = await anonymousManufacturerInquiry(ctx, f);
  }
  if (wanted.has('manufacturer-survey')) {
    mark('inspection-request');
    receipt.survey = await manufacturerSurvey(ctx, f);
  }
  if (!wanted.has('confirmed-cooperation')) return;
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
