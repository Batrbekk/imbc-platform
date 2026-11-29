import assert from 'node:assert/strict';
import { ownedFixture, participants, read, got, button, field, choose, pageCard, en, uuid, marker } from './common.mjs';
import { pdf, photo } from '../manufacturer-request/profile.mjs';
const own = '/api/v1/profiles/own',
  all = ['main_information', 'contacts', 'personnel', 'products', 'production', 'certificates', 'documents'];
const section = (kind) => own + '/sections/' + kind;
const safeRE = (s) => s.replace(/[.*+?^|{}()[\]\\]/g, '\\$&');
async function selectRef(ctx, p, kind, code, trigger, search = false) {
  ctx.mark?.('choose-' + kind);
  const q = new URLSearchParams({ lang: 'en', pageSize: '100', q: code });
  const data = await read(ctx, p, '/api/v1/dictionaries/' + kind + '/choices?' + q);
  const item = data.items.find((x) => x.code.toLowerCase() === code.toLowerCase());
  assert(uuid(item?.id), 'missing approved fixture reference');
  if (search) await field(p, trigger + '-search').fill(code);
  await choose(p, field(p, trigger), search ? new RegExp('^' + safeRE(item.code) + ' — ') : item.name);
}
async function enter(ctx, p, kind) {
  ctx.mark?.('edit-' + kind);
  const r = await got(ctx, p, section(kind), 'GET', () => p.goto(ctx.base + '/profile/' + kind.replaceAll('_', '-')));
  assert.equal(r.kind, kind);
  await p.locator('[data-profile-section="' + kind + '"]').waitFor();
  return r;
}
async function upload(ctx, p, kind, purpose, where, name, buffer, mimeType) {
  ctx.mark?.('upload-' + purpose);
  await ctx.verifyTarget();
  const input = field(p, where).locator('input[type=file]');
  const r = await got(
    ctx,
    p,
    section(kind) + '/files/' + purpose,
    'POST',
    () => input.setInputFiles({ name, mimeType, buffer }),
    201,
  );
  assert(
    uuid(r.upload.fileId) &&
      uuid(r.upload.versionId) &&
      r.upload.byteSize === buffer.length &&
      r.upload.contentAvailable,
  );
  await p.getByText(name, { exact: true }).first().waitFor();
  return r.upload;
}
async function save(ctx, p, k, prev) {
  ctx.mark?.('save-' + k);
  await ctx.verifyTarget();
  const r = await got(ctx, p, section(k), 'PUT', () => button(p, en.profileEditor.save).click());
  assert.equal(r.kind, k);
  assert.equal(r.editVersion, prev.editVersion + 1);
  return r.data;
}
async function writeSections(ctx, p, f, proof) {
  const title = marker(f, 'qualification'),
    site = marker(f, 'workshop'),
    city = 'Fixture city';
  let b = await enter(ctx, p, 'main_information');
  await field(p, 'description').fill(title);
  await field(p, 'companyPhone').fill('+70000000100');
  await field(p, 'contactEmail').fill(f.email);
  if (!(await field(p, 'sites.0.address').count())) await button(p, en.profileEditor.addSite).click();
  await field(p, 'sites.0.address').fill(site);
  await field(p, 'sites.0.city').fill(city);
  await selectRef(ctx, p, 'region', 'KZ-ALA', 'sites.0.regionId');
  let d = await save(ctx, p, 'main_information', b);
  assert.equal(d.editable.description, title);
  assert(uuid(d.editable.sites[0].identityId));
  b = await enter(ctx, p, 'contacts');
  for (let i = 0; i < 3; i++) {
    if (!(await field(p, 'contacts.' + i + '.fullName').count())) await button(p, en.profileEditor.addContact).click();
    const row = 'contacts.' + i + '.';
    for (const [k, v] of Object.entries({
      fullName: 'SYNTHETIC contact ' + (i + 1),
      position: 'Fixture technician',
      email: i ? 'qa-contact-' + (i + 1) + '-' + f.runId + '@cabinet-qa.local' : f.email,
      phone: '+7000000010' + (i + 1),
    }))
      await field(p, row + k).fill(v);
    await selectRef(ctx, p, 'contact_role', 'management', row + 'roleId');
    if (!i) {
      const focal = p.locator('tr[data-manufacturer-profile-row="0"]').getByRole('checkbox');
      if (!(await focal.isChecked())) await focal.click();
    }
  }
  d = await save(ctx, p, 'contacts', b);
  assert.equal(d.contacts.length, 3);
  b = await enter(ctx, p, 'personnel');
  for (const [k, v] of Object.entries({
    managersCount: 1,
    engineersCount: 2,
    productionWorkersCount: 3,
    nonresidentCount: 0,
  }))
    await field(p, k).fill(String(v));
  await upload(
    ctx,
    p,
    'personnel',
    'organisation_chart',
    'organisationChartIds',
    'QA-chart-' + f.runId + '.pdf',
    pdf('CHART ' + f.runId),
    'application/pdf',
  );
  await save(ctx, p, 'personnel', b);
  b = await enter(ctx, p, 'products');
  await button(p, en.profileProducts.add).click();
  await field(p, 'products.0.nameEn').fill(marker(f, 'equipment'));
  await field(p, 'products.0.nameRu').fill(marker(f, 'изделие'));
  await selectRef(ctx, p, 'commodity_type', f.commodityCode, 'products.0.commodityTypeId', true);
  await selectRef(ctx, p, 'tn_ved', '7308909809', 'products.0.tnVedEntryId', true);
  await field(p, 'products.0.capacityQuantity').fill('25');
  await selectRef(ctx, p, 'unit', 'pieces', 'products.0.capacityUnitId', true);
  await choose(p, field(p, 'products.0.productionSiteIdentityId'), new RegExp(safeRE(site)));
  await save(ctx, p, 'products', b);
  b = await enter(ctx, p, 'production');
  await upload(
    ctx,
    p,
    'production',
    'production_photo',
    'photoIds',
    'QA-workshop-' + f.runId + '.png',
    photo,
    'image/png',
  );
  await save(ctx, p, 'production', b);
  b = await enter(ctx, p, 'certificates');
  for (let i = 0; i < 3; i++) {
    const r = field(p, 'requiredTypes.' + i);
    await r.getByRole('button').click();
    await field(p, 'certificates.' + i)
      .getByRole('checkbox')
      .click();
  }
  await save(ctx, p, 'certificates', b);
  b = await enter(ctx, p, 'documents');
  const pins = [];
  for (let i = 0; i < 2; i++) {
    await field(p, 'requiredTypes.' + i)
      .getByRole('button')
      .click();
    const name = 'QA-document-' + (i + 1) + '-' + f.runId + '.pdf';
    pins.push(
      await upload(
        ctx,
        p,
        'documents',
        'document_file',
        'documents.' + i + '.fileId',
        name,
        pdf('DOCUMENT ' + (i + 1) + ' ' + f.runId),
        'application/pdf',
      ),
    );
  }
  d = await save(ctx, p, 'documents', b);
  assert.deepEqual(
    d.editable.documents.map((x) => x.fileId),
    pins.map((x) => x.fileId),
  );
  // Reload in the actual workbook, verify retained document names, binary versions and byte lengths.
  const again = await enter(ctx, p, 'documents');
  for (const pin of pins) {
    const doc = again.data.documents.find((x) => x.file?.fileId === pin.fileId);
    assert.equal(doc?.file.versionId, pin.versionId);
    await p
      .getByText(pin.fileName || pin.originalName || doc.file.originalName, { exact: true })
      .first()
      .waitFor();
  }
  Object.assign(proof, { sectionsSavedInBrowser: 7, documentsUploadedInBrowser: 2, documentPinsReadBack: 2 });
  return { title, site, pins };
}
async function submit(ctx, p, f) {
  const state = await read(ctx, p, own + '/sections');
  assert.equal(state.profileId, f.profileId);
  assert.equal(state.completenessPct, 100);
  await p.goto(ctx.base + '/profile');
  await button(p.locator('#submission'), en.profileSubmission.send).click();
  const dialog = p.getByRole('dialog');
  await dialog.getByRole('checkbox').click();
  await ctx.verifyTarget();
  const result = await got(
    ctx,
    p,
    own + '/submit',
    'POST',
    () => button(dialog, en.profileSubmission.confirmSend).click(),
    201,
  );
  assert.equal(result.profileId, f.profileId);
  assert.equal(result.profileStatus, 'submitted');
  assert(uuid(result.assignmentId));
  return result.assignmentId;
}
async function review(ctx, p, f, id, returnIt, pins) {
  const route = '/api/v1/reviews/assignments/' + id;
  const queue = await got(ctx, p, '/api/v1/sme/tasks', 'GET', () => p.goto(ctx.base + '/reviews?tab=all&q=' + f.bin));
  const row = queue.items.find((x) => x.id === id && x.profileId === f.profileId && x.bin === f.bin);
  assert(row && ['initial_profile', 'profile_changes'].includes(row.kind) && !row.closedAt);
  const user = (await read(ctx, p, '/api/auth/me')).user;
  const elem = p.locator('[data-task-id="' + id + '"]');
  if (!row.owner) {
    await ctx.verifyTarget();
    const claimed = await got(
      ctx,
      p,
      '/api/v1/sme/tasks/' + row.kind + '/' + id + '/claim',
      'POST',
      () => elem.locator('button[data-fa="task-claim"]').click(),
      201,
    );
    assert.equal(claimed.task.id, id);
    assert.equal(claimed.task.owner?.id, user.id);
  } else {
    assert.equal(row.owner.id, user.id, 'do not take another expert assignment');
  }
  await ctx.verifyTarget();
  const work = await got(ctx, p, route + '/open', 'POST', () => elem.locator('a[data-fa="task-open"]').click(), 201);
  assert.equal(work.profileId, f.profileId);
  assert.equal(work.organizationName, f.company);
  const note = marker(f, 'please correct description');
  for (const sec of work.sections.filter((x) => x.reviewRequired)) {
    const k = sec.kind;
    ctx.mark?.((returnIt ? 'return-' : 'approve-') + k);
    await p.locator('.review-nav-item').filter({ hasText: en.profileEditor.sections[k] }).click();
    const form = p.locator('.review-page form:visible');
    await form.waitFor();
    const capture = await read(ctx, p, route + '/sections/' + k);
    assert.equal(capture.revisionId, sec.revisionId);
    if (k === 'documents') {
      for (const pin of pins) {
        const original = capture.data.documents.find((x) => x.file?.fileId === pin.fileId)?.file;
        assert(
          original?.contentAvailable && original.versionId === pin.versionId && original.byteSize === pin.byteSize,
          'SME must see the submitted document version',
        );
      }
    }
    const prefix = returnIt ? 'return-' : 'approve-';
    ctx.mark?.(prefix + 'outcome-' + k);
    await choose(
      p,
      form.locator('[id="review-decision-' + k + '"]'),
      en.reviewWorkflow.outcome[returnIt && k === 'main_information' ? 'rejected' : 'verified'],
    );
    // The staff form requires item decisions for a held certificate or a document.
    // Its standalone file decision is explicitly optional; the document version was verified above.
    for (const pick of await form.getByRole('combobox').all()) {
      const selector = await pick.getAttribute('id');
      if (!selector || selector === 'review-decision-' + k) continue;
      const subject = JSON.parse(selector.slice(('review-decision-' + k + '-').length));
      assert(['document', 'certificate', 'file'].includes(subject.kind));
      if (subject.kind === 'file') continue;
      ctx.mark?.(prefix + 'item-' + k);
      await choose(p, pick, en.reviewWorkflow.outcome.verified);
    }
    if (returnIt && k === 'main_information') await form.locator('textarea').fill(note);
    await ctx.verifyTarget();
    const decision = await got(
      ctx,
      p,
      route + '/section-decision',
      'POST',
      () => form.locator('button[type="submit"]').click(),
      201,
    );
    assert(
      decision.decisions.some((x) => x.subject.kind === 'section' && x.subject.sectionRevisionId === sec.revisionId),
    );
  }
  await button(p, returnIt ? en.smeReview.return : en.reviewWorkflow.submitResult).click();
  await ctx.verifyTarget();
  const result = await got(
    ctx,
    p,
    route + '/submit-result',
    'POST',
    () => button(p.getByRole('dialog'), en.reviewWorkflow.confirmResult).click(),
    201,
  );
  assert.equal(result.assignmentId, id);
  assert.equal(result.profileId, f.profileId);
  assert.equal(result.profileStatus, returnIt ? 'returned' : 'verified');
  return note;
}
export async function manufacturerProfileReview(ctx, fixture) {
  const f = await ownedFixture(ctx, 'manufacturer-profile-review', fixture);
  assert(/^(qa_cabinet_[a-f0-9]{32}|qa_synthetic_alpha_v1)$/.test(f.commodityCode));
  return participants(ctx, f, ['expert', 'operator'], async ({ owner, expert, operator }) => {
    const p = owner.page,
      e = expert.page,
      o = operator.page,
      proof = {};
    const before = await read(ctx, p, own);
    assert.equal(before.status, 'draft');
    ctx.mark?.('profile-seven-sections');
    const { title, pins } = await writeSections(ctx, p, f, proof);
    ctx.mark?.('profile-first-submit');
    const first = await submit(ctx, p, f);
    ctx.mark?.('profile-fix-request');
    const note = await review(ctx, e, f, first, true, pins);
    const rb = await enter(ctx, p, 'main_information');
    assert.equal(rb.profileStatus, 'returned');
    await p.getByText(note, { exact: false }).first().waitFor();
    await read(ctx, o, '/api/v1/catalog/companies/' + f.profileId + '?locale=en', 404);
    ctx.mark?.('profile-correction');
    const corrected = marker(f, 'corrected qualification');
    assert.equal(await field(p, 'description').inputValue(), title);
    await field(p, 'description').fill(corrected);
    const data = await save(ctx, p, 'main_information', rb);
    assert.equal(data.editable.description, corrected);
    const second = await submit(ctx, p, f);
    assert.notEqual(second, first);
    ctx.mark?.('profile-accept');
    await review(ctx, e, f, second, false, pins);
    assert.equal((await read(ctx, p, own)).status, 'verified');
    // Public visibility additionally requires an approved diligence fact; isolated fixtures may use the normal SME decision with no provider.
    if (f.preparePublication) await f.preparePublication(expert);
    ctx.mark?.('profile-publication');
    const card = await pageCard(ctx, o, f);
    assert(JSON.stringify(card).includes(corrected));
    await o.getByText(corrected, { exact: true }).first().waitFor();
    return {
      ...proof,
      remarkSeenByOwner: true,
      unpublishedWhileReturned: true,
      distinctSubmissions: true,
      acceptedByExpert: true,
      publishedMarkerSeenByOperator: true,
    };
  });
}
