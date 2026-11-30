import assert from 'node:assert/strict';
import { ProducerPrerequisite } from './outcomes.mjs';
import { inspectApprovedMajorOperator } from './major-membership.mjs';
import { ownedFixture, participants, read, actor, got, button, pageCard, en, uuid, marker } from './common.mjs';
const threads = '/api/v1/inquiries',
  tasks = '/api/v1/sme/tasks';

// Observe the request made by the visible form as well as its response. The write still comes only from the click.
async function submitForm(ctx, page, path, click, status) {
  await ctx.verifyTarget();
  const [request, result] = await Promise.all([
    page.waitForRequest(
      (r) => r.method() === 'POST' && new URL(r.url()).origin === ctx.base && new URL(r.url()).pathname === path,
    ),
    got(ctx, page, path, 'POST', click, status),
  ]);
  return { input: request.postDataJSON(), result };
}

export async function anonymousManufacturerInquiry(ctx, fixture) {
  const f = await ownedFixture(ctx, 'anonymous-manufacturer-inquiry', fixture);
  return participants(ctx, f, ['operator', 'expert'], async ({ owner, expert, operator }) => {
    const o = operator.page,
      m = owner.page,
      e = expert.page,
      question = marker(f, 'private operator question'),
      reply = marker(f, 'manufacturer answer');
    const operatorAccount = await actor(ctx, operator, 'operator');
    await o.goto(ctx.base + '/operator/requests');
    await o.locator('[data-fa="request-new"][data-fv="manufacturer"]').click();
    const form = o.getByRole('dialog').locator('form[data-request-kind="manufacturer"]');
    const picker = form.getByRole('combobox');
    const matches = await got(ctx, o, '/api/v1/catalog/search', 'GET', () => picker.fill(f.bin));
    // With no external provider, the published name can legitimately fall back to BIN.
    const owned = matches.items.filter((row) => row.profileId === f.profileId && row.bin === f.bin);
    assert.equal(owned.length, 1);
    const name = owned[0].nameEn || owned[0].nameRu;
    assert(name);
    await form.getByRole('listbox').getByRole('option', { name, exact: true }).click();
    assert.equal(await picker.inputValue(), name);
    assert(await form.locator('#final-request-private').isChecked());
    await form.locator('#final-request-message').fill(question);
    const { input, result: sent } = await submitForm(
      ctx,
      o,
      threads,
      () => o.locator('#final-request-submit').click(),
      201,
    );
    assert(
      input.counterparty === 'manufacturer' &&
        input.profileId === f.profileId &&
        input.anonymous === true &&
        input.body === question,
    );
    const id = sent.thread.id;
    assert(uuid(id) && sent.thread.anonymous && sent.thread.profile.id === f.profileId);
    const path = threads + '/' + id;
    const open = async (p, link) => got(ctx, p, path, 'GET', () => p.goto(ctx.base + link + '?inquiry=' + id));
    const inside = await open(e, '/imbc/requests');
    assert(inside.thread.staffDirect?.operator && inside.thread.staffDirect?.manufacturer);
    const mine = await open(m, '/manufacturer/requests');
    assert.equal(mine.thread.profile.id, f.profileId);
    assert.equal(mine.thread.counterpartyName, null);
    assert.equal(mine.thread.staffDirect ?? null, null);
    assert.equal(mine.messages.find((x) => x.body === question)?.authorName, null);
    if (f.outsider) {
      const outsider = await actor(ctx, f.outsider, 'manufacturer');
      assert(
        f.outsider.context !== owner.context &&
          outsider.organizationId !== (await actor(ctx, owner, 'manufacturer')).organizationId,
      );
      await read(ctx, f.outsider.page, path, 404);
    }
    const dialog = m.getByRole('dialog');
    await dialog.getByText(question, { exact: true }).waitFor();
    await dialog.getByText(en.portalInquiries.anonymous, { exact: true }).first().waitFor();
    for (const term of [
      inside.thread.staffDirect.operator,
      operatorAccount.email,
      operatorAccount.fullName,
      operatorAccount.id,
      operatorAccount.organizationId,
    ].filter(Boolean)) {
      assert(!JSON.stringify(mine).includes(term), 'operator identity disclosed in manufacturer response');
      assert(!(await dialog.innerHTML()).includes(term), 'operator identity disclosed in manufacturer DOM');
    }
    await dialog.locator('textarea').fill(reply);
    await ctx.verifyTarget();
    const answered = await got(
      ctx,
      m,
      path + '/messages',
      'POST',
      () => m.locator('#manufacturer-reply-submit').click(),
      200,
    );
    assert.equal(answered.thread.id, id);
    const actual = await open(o, '/operator/requests');
    assert(actual.messages.some((x) => x.body === reply && x.senderRole === 'manufacturer'));
    await o.getByRole('dialog').getByText(reply, { exact: true }).waitFor();
    const staffAfter = await open(e, '/imbc/requests');
    assert(staffAfter.messages.some((x) => x.body === reply));
    await e.getByRole('dialog').getByText(reply, { exact: true }).waitFor();
    return {
      created: true,
      ownerAnonymityInDtoAndDom: true,
      manufacturerReplied: true,
      operatorAndExpertSawReply: true,
    };
  });
}
export async function confirmedCooperation(ctx, fixture) {
  const f = await ownedFixture(ctx, 'confirmed-cooperation', fixture);
  if (!uuid(f.majorOrganizationId) || !uuid(f.majorAccountId))
    throw new ProducerPrerequisite('missing_explicit_synthetic_membership');
  return participants(
    ctx,
    f,
    ['majorOperator', 'expert', 'administrator'],
    async ({ expert, majorOperator, administrator }) => {
      const o = majorOperator.page,
        e = expert.page,
        user = await actor(ctx, majorOperator, 'operator');
      if (
        user.id !== f.majorAccountId ||
        user.organizationId !== f.majorOrganizationId ||
        !/@[^@]+[.]local$/i.test(user.email)
      )
        throw new ProducerPrerequisite('approved_canonical_membership_unavailable');
      const membership = await inspectApprovedMajorOperator(
        ctx,
        { id: user.id, organizationId: user.organizationId, email: user.email },
        administrator,
      );
      if (!membership.eligible) throw new ProducerPrerequisite('approved_canonical_membership_unavailable');
      const prefix = '/api/v1/profiles/' + f.profileId,
        staff = prefix + '/operator-cooperation-reviews',
        work = '/api/v1/operator/companies/' + f.profileId + '/work',
        link = '/imbc/profiles/' + f.profileId + '/operator-cooperation';
      const before = await pageCard(ctx, o, f);
      assert.equal(before.worksWithCount, 0);
      await o.getByText(en.company.worksWithValue.replace('{count}', '0'), { exact: true }).first().waitFor();
      const fresh = await got(ctx, e, staff, 'GET', () => e.goto(ctx.base + link));
      assert.equal(fresh.confirmedMajorCount, 0);
      assert.equal(fresh.total, 0, 'only a fresh profile may be marked');
      await button(o.locator('.profile-work-quick-actions'), en.privateWork.short.cooperation).click();
      const edit = o.locator('[role="dialog"][data-panel-kind="company-form"]');
      const yes = edit.getByRole('radiogroup').locator('input[value="yes"]');
      await yes.check();
      assert(await yes.isChecked());
      const token = marker(f, 'cooperation confirmation');
      await edit.locator('#final-company-comment').fill(token);
      const { input: mark, result: saved } = await submitForm(
        ctx,
        o,
        work,
        () => edit.locator('button[form="final-company-form"]').click(),
        201,
      );
      assert(mark.kind === 'cooperation' && mark.cooperation === true && mark.text === token);
      assert(uuid(saved.id) && saved.kind === 'cooperation' && saved.cooperation === true && saved.text === token);
      assert.equal((await pageCard(ctx, o, f)).worksWithCount, 0);
      await o.getByText(en.company.worksWithValue.replace('{count}', '0'), { exact: true }).first().waitFor();
      await o.locator('[data-cooperation-review="waiting"]').waitFor();
      const pending = await got(ctx, e, staff, 'GET', () => e.reload());
      assert.equal(pending.total, 1);
      const canonical = pending.items[0];
      assert(
        uuid(canonical.id) &&
          canonical.profileId === f.profileId &&
          canonical.operatorOrganizationId === user.organizationId &&
          canonical.pending &&
          canonical.confirmed === null,
      );
      assert.equal(pending.confirmedMajorCount, 0);
      await button(
        e.getByRole('listitem').filter({ hasText: canonical.operatorOrganizationName }),
        en.operatorCooperation.details,
      ).click();
      const dlg = e.getByRole('dialog');
      await button(dlg, en.operatorCooperation.states.validated).click();
      const { input: decision, result: approved } = await submitForm(
        ctx,
        e,
        staff + '/' + canonical.id + '/decision',
        () => button(dlg, en.operatorCooperation.saveDecision).click(),
        201,
      );
      assert.equal(decision.requestId, canonical.requestId);
      assert.equal(decision.decision, 'validated');
      assert.equal(approved.id, canonical.id);
      assert.equal(approved.confirmed, true);
      assert.equal(approved.pending, false);
      const accepted = await pageCard(ctx, o, f);
      assert.equal(accepted.worksWithCount, 1);
      await o.getByText(en.company.worksWithValue.replace('{count}', '1'), { exact: true }).first().waitFor();
      const reflected = await got(ctx, e, staff, 'GET', () => e.reload());
      assert.equal(reflected.confirmedMajorCount, 1);
      assert.equal(reflected.items.filter((x) => x.id === canonical.id && x.confirmed).length, 1);
      return { operatorRegistered: true, pendingCount: 0, expertValidated: true, confirmedCount: 1, denominator: 3 };
    },
  );
}
export async function manufacturerSurvey(ctx, fixture) {
  const f = await ownedFixture(ctx, 'manufacturer-survey', fixture);
  return participants(ctx, f, ['expert'], async ({ owner, expert }) => {
    const m = owner.page,
      e = expert.page,
      route = '/api/v1/profiles/' + f.profileId + '/site-survey-requests';
    const site = marker(f, 'workshop');
    const before = await got(ctx, m, route, 'GET', () => m.goto(ctx.base + '/manufacturer/development'));
    assert.equal(before.total, 0, 'refusing to use an earlier survey request');
    const siteList = await got(ctx, m, route + '/sites', 'GET', () =>
      button(m, en.manufacturerPortal.development.surveyRequest).click(),
    );
    assert.equal(siteList.profileId, f.profileId);
    const ownedSites = siteList.sites.filter((s) => s.address === site);
    assert.equal(ownedSites.length, 1);
    const selected = ownedSites[0];
    assert(uuid(selected.revisionId) && uuid(selected.siteId));
    const dlg = m.getByRole('dialog'),
      sel = dlg.locator('#inspection-request-site');
    const loc = sel.locator('option').filter({ hasText: site });
    await loc.waitFor({ state: 'attached' });
    const value = await loc.getAttribute('value');
    assert.equal(value, selected.revisionId + '|' + selected.siteId);
    await sel.selectOption(value);
    const { input, result: sent } = await submitForm(
      ctx,
      m,
      route,
      () => button(dlg, en.manufacturerPortal.development.send).click(),
      201,
    );
    assert.deepEqual(input.site, { siteId: selected.siteId, revisionId: selected.revisionId });
    assert(uuid(sent.id) && sent.profileId === f.profileId);
    assert.equal(sent.requestedBy, (await actor(ctx, owner, 'manufacturer')).id);
    const seen = await got(ctx, e, tasks, 'GET', () =>
      e.goto(ctx.base + '/reviews?kind=site_inspection&tab=free&q=' + f.bin),
    );
    const row = seen.items.find((x) => x.id === sent.id);
    assert(
      row?.kind === 'site_inspection' &&
        row.profileId === f.profileId &&
        row.bin === f.bin &&
        row.status === 'free' &&
        row.owner === null,
    );
    const task = e.locator('tr').filter({ has: e.locator('[data-task-id="' + sent.id + '"]') });
    await task.getByText(f.company, { exact: true }).waitFor();
    await task.locator('[data-fa="task-menu"]').click();
    await e.locator('[role="menuitem"][data-fa="task-details"]').click();
    await e.getByRole('dialog').getByText(f.company, { exact: true }).first().waitFor();
    const reloaded = await got(ctx, m, route, 'GET', () => m.reload());
    assert.equal(reloaded.items[0]?.id, sent.id);
    const submittedAt = m.locator('.mfr-dev-survey time');
    await submittedAt.waitFor();
    assert.equal(await submittedAt.getAttribute('datetime'), sent.requestedAt);
    return {
      manufacturerSubmittedSelectedSite: true,
      expertFoundSameUnassignedTask: true,
      manufacturerCanReadOwnRequestAfterReload: true,
    };
  });
}
