import assert from 'node:assert/strict';
import { ownedFixture, participants, read, got, button, field, choose, pageCard, en, uuid, marker } from './common.mjs';
import { pdf, photo } from '../manufacturer-request/profile.mjs';
const own = '/api/v1/profiles/own',
  all = ['main_information', 'contacts', 'personnel', 'products', 'production', 'certificates', 'documents'];
const section = (kind) => own + '/sections/' + kind;
async function selectRef(ctx, p, kind, code, trigger, search = false, scope = p) {
  ctx.mark?.('choose-' + kind);
  const path = '/api/v1/dictionaries/' + kind + '/choices';
  const q = new URLSearchParams({ lang: 'en', pageSize: '100', q: code });
  if (kind === 'commodity_type') q.set('scope', 'product');
  const data = await read(ctx, p, path + '?' + q);
  const item = data.items.find((x) => x.code.toLowerCase() === code.toLowerCase());
  assert(uuid(item?.id), 'missing approved fixture reference');
  if (kind === 'contact_role') {
    const radio = field(scope, trigger).getByRole('radio', { name: item.name, exact: true });
    await radio.click();
    assert(await radio.isChecked(), 'contact role must be selected in the editor');
  } else {
    if (search) {
      const [result] = await Promise.all([
        p.waitForResponse((r) => {
          const u = new URL(r.url());
          return (
            u.origin === ctx.base &&
            u.pathname === path &&
            u.searchParams.get('q') === code &&
            (kind !== 'commodity_type' || u.searchParams.get('scope') === 'product') &&
            r.request().method() === 'GET'
          );
        }),
        field(scope, trigger + '-search').fill(code),
      ]);
      assert.equal(result.status(), 200);
      assert(
        (await result.json()).items.some((x) => x.id === item.id),
        'the visible picker must offer the approved reference',
      );
    }
    const label =
      kind === 'commodity_type'
        ? item.parentCode
          ? item.parentCode + ' · ' + item.name
          : item.name
        : search
          ? item.code + ' — ' + item.name + (item.parentCode ? ' (' + item.parentCode + ')' : '')
          : item.name;
    const picker = field(scope, trigger);
    await picker.and(p.locator('button:enabled:not([aria-disabled="true"])')).waitFor();
    await choose(p, picker, label);
  }
  return item.id;
}
async function recordPanel(p, open) {
  await open();
  const panel = p.locator('[role="dialog"][data-panel-kind="manufacturer-profile-row"]');
  await panel.waitFor();
  return panel;
}
async function applyRow(panel) {
  await button(panel, en.manufacturerProfileWorkspace.rowApply).click();
  await panel.waitFor({ state: 'hidden' });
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
  const region = await selectRef(ctx, p, 'region', 'KZ-ALA', 'sites.0.regionId');
  let d = await save(ctx, p, 'main_information', b);
  assert.equal(d.editable.description, title);
  const siteId = d.editable.sites[0]?.identityId;
  assert(uuid(siteId));
  assert.deepEqual(d.editable.sites[0], { identityId: siteId, address: site, city, regionId: region });
  b = await enter(ctx, p, 'contacts');
  const contacts = [];
  assert(b.data.contacts.length <= 3, 'unexpected contacts in the owned fixture');
  for (let i = 0; i < 3; i++) {
    const panel = await recordPanel(p, async () => {
      if (i >= b.data.contacts.length) return button(p, en.profileEditor.addContact).click();
      await p.locator('button[data-fa="manufacturer-profile-row-menu"][data-fv="' + (i + 1) + '"]').click();
      await p.getByRole('menuitem', { name: en.manufacturerProfileWorkspace.rowEdit, exact: true }).click();
    });
    const row = 'contacts.' + i + '.';
    const contact = {
      fullName: 'SYNTHETIC contact ' + (i + 1),
      position: 'Fixture technician',
      email: i ? 'qa-contact-' + (i + 1) + '-' + f.runId + '@cabinet-qa.local' : f.email,
      phone: '+7000000010' + (i + 1),
    };
    for (const [k, v] of Object.entries(contact)) await field(panel, row + k).fill(v);
    const roleId = await selectRef(ctx, p, 'contact_role', 'management', row + 'roleId', false, panel);
    const focal = panel.getByRole('checkbox', { name: en.profileEditor.focalPoint, exact: true });
    if ((await focal.isChecked()) !== (i === 0)) await focal.click();
    assert.equal(await focal.isChecked(), i === 0);
    await applyRow(panel);
    await p.getByText(contact.fullName, { exact: true }).first().waitFor();
    contacts.push({ ...contact, roleId, isFocalPoint: i === 0 });
  }
  d = await save(ctx, p, 'contacts', b);
  assert.deepEqual(d.contacts, contacts);
  b = await enter(ctx, p, 'personnel');
  for (const [k, v] of Object.entries({
    managersCount: 1,
    engineersCount: 2,
    productionWorkersCount: 3,
    nonresidentCount: 0,
    citizenCount: 5,
  }))
    await field(p, k).fill(String(v));
  const chart = await upload(
    ctx,
    p,
    'personnel',
    'organisation_chart',
    'organisationChartIds',
    'QA-chart-' + f.runId + '.pdf',
    pdf('CHART ' + f.runId),
    'application/pdf',
  );
  d = await save(ctx, p, 'personnel', b);
  assert.equal(d.totalHeadcount, 6);
  assert.equal(d.citizenSharePct, 83);
  assert.deepEqual(d.editable.organisationChartIds, [chart.fileId]);
  b = await enter(ctx, p, 'products');
  const panel = await recordPanel(p, () => button(p, en.profileProducts.add).click());
  const prefix = 'products.' + b.data.editable.products.length + '.';
  const product = { nameEn: marker(f, 'equipment'), nameRu: marker(f, 'изделие') };
  await field(panel, prefix + 'nameEn').fill(product.nameEn);
  await field(panel, prefix + 'nameRu').fill(product.nameRu);
  const commodity = await selectRef(ctx, p, 'commodity_type', f.commodityCode, prefix + 'commodityTypeId', true, panel);
  const tnVed = await selectRef(ctx, p, 'tn_ved', '7308909809', prefix + 'tnVedEntryId', true, panel);
  await field(panel, prefix + 'capacityQuantity').fill('25');
  const unit = await selectRef(ctx, p, 'unit', 'pieces', prefix + 'capacityUnitId', true, panel);
  await choose(p, field(panel, prefix + 'productionSiteIdentityId'), site + ', ' + city);
  await applyRow(panel);
  d = await save(ctx, p, 'products', b);
  const line = d.editable.products.find((x) => x.kind === 'manual' && x.nameEn === product.nameEn);
  assert(uuid(line?.identityId));
  assert.equal(line.nameRu, product.nameRu);
  assert.deepEqual(
    [
      line.commodityTypeId,
      line.tnVedEntryId,
      line.capacityQuantity,
      line.capacityUnitId,
      line.productionSiteIdentityId,
    ],
    [commodity, tnVed, '25', unit, siteId],
  );
  b = await enter(ctx, p, 'production');
  const equipment = marker(f, 'press');
  const equipmentPanel = await recordPanel(p, () => button(p, en.profileProduction.add).click());
  const equipmentIndex = b.data.editable.equipment.length;
  await field(equipmentPanel, 'equipment.' + equipmentIndex + '.name').fill(equipment);
  await field(equipmentPanel, 'equipment.' + equipmentIndex + '.quantity').fill('2');
  await applyRow(equipmentPanel);
  const picture = await upload(
    ctx,
    p,
    'production',
    'production_photo',
    'photoIds',
    'QA-workshop-' + f.runId + '.png',
    photo,
    'image/png',
  );
  const caption = marker(f, 'workshop photo');
  await field(p, 'photoDetails.' + b.data.editable.photoIds.length + '.caption').fill(caption);
  d = await save(ctx, p, 'production', b);
  assert(d.editable.equipment.some((x) => x.name === equipment && x.quantity === 2));
  assert(d.photos.some((x) => x.fileId === picture.fileId && x.versionId === picture.versionId));
  assert(d.editable.photoDetails.some((x) => x.fileId === picture.fileId && x.caption === caption));
  b = await enter(ctx, p, 'certificates');
  const certificates = (await read(ctx, p, section('certificates') + '/choices')).requiredTypes;
  assert.deepEqual(certificates.map((t) => t.code.toUpperCase()).sort(), ['ISO 14001', 'ISO 45001', 'ISO 9001']);
  for (let i = 0; i < certificates.length; i++) {
    const card = field(p, 'requiredTypes.' + i);
    await card.getByRole('checkbox', { name: en.profileCertificates.notHeld, exact: true }).click();
    await card.locator(':scope > header').getByText(en.profileRecords.status.not_held, { exact: true }).waitFor();
  }
  d = await save(ctx, p, 'certificates', b);
  assert.deepEqual(
    d.editable.certificates
      .filter((x) => x.group === 'company' && x.notHeld)
      .map((x) => x.certificateTypeId)
      .sort(),
    certificates.map((x) => x.id).sort(),
  );
  b = await enter(ctx, p, 'documents');
  const documentTypes = (await read(ctx, p, section('documents') + '/choices')).requiredTypes;
  assert.deepEqual(documentTypes.map((t) => t.code.toLowerCase()).sort(), ['charter', 'registration_certificate']);
  const pins = [];
  for (let i = 0; i < documentTypes.length; i++) {
    await button(field(p, 'requiredTypes.' + i), en.profileDocuments.add).click();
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
  assert.deepEqual(
    d.editable.documents.map((x) => x.documentTypeId),
    documentTypes.map((x) => x.id),
  );
  // Reload in the actual workbook, verify retained document names, binary versions and byte lengths.
  const again = await enter(ctx, p, 'documents');
  for (const pin of pins) {
    const doc = again.data.documents.find((x) => x.file?.fileId === pin.fileId);
    assert.equal(doc?.file.versionId, pin.versionId);
    assert.equal(doc.file.byteSize, pin.byteSize);
    assert.equal(doc.file.contentAvailable, true);
    await p
      .getByText(pin.fileName || pin.originalName || doc.file.originalName, { exact: true })
      .first()
      .waitFor();
  }
  Object.assign(proof, { sectionsSavedInBrowser: 7, documentsUploadedInBrowser: 2, documentPinsReadBack: 2 });
  return { title, site, pins };
}
async function submit(ctx, p, f, mode) {
  const state = await read(ctx, p, own + '/sections');
  assert.equal(state.profileId, f.profileId);
  assert.equal(state.completenessPct, 100);
  await p.goto(ctx.base + '/profile');
  assert.equal(state.profileStatus, mode === 'resubmit' ? 'returned' : 'draft');
  const action = state.profileStatus === 'returned' ? en.profileSubmission.resubmit : en.profileSubmission.send;
  await button(p.locator('#submission'), action).click();
  const dialog = p.locator('[role="dialog"][data-panel-kind="manufacturer-submit"]');
  const confirm = button(dialog, en.profileSubmission.confirmSend);
  await dialog.waitFor();
  assert(await confirm.isDisabled(), 'accuracy confirmation must precede submission');
  await dialog.getByRole('checkbox', { name: en.profileSubmission.accuracy, exact: true }).check();
  await ctx.verifyTarget();
  const result = await got(ctx, p, own + '/submit', 'POST', () => confirm.click(), 201);
  assert.equal(result.profileId, f.profileId);
  assert.equal(result.profileStatus, 'submitted');
  assert(uuid(result.assignmentId));
  assert.equal(result.mode, mode);
  assert.deepEqual(result.sections.map((s) => s.kind).sort(), [...all].sort());
  await dialog.waitFor({ state: 'hidden' });
  return result;
}
async function review(ctx, p, f, submission, returnIt, pins) {
  const id = submission.assignmentId;
  const route = '/api/v1/reviews/assignments/' + id;
  // The navigation badge also reads /sme/tasks, without a company filter.
  const [listed] = await Promise.all([
    p.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.origin === ctx.base &&
        url.pathname === '/api/v1/sme/tasks' &&
        r.request().method() === 'GET' &&
        url.searchParams.get('tab') === 'all' &&
        url.searchParams.get('q') === f.bin
      );
    }),
    p.goto(ctx.base + '/reviews?tab=all&q=' + f.bin),
  ]);
  assert.equal(listed.status(), 200);
  const queue = await listed.json();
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
  assert.equal(work.assignment.id, id);
  assert.equal(work.assignment.expertId, user.id);
  assert.equal(work.hasPendingChanges, false, 'this is an initial publication, including a resubmission after return');
  for (const section of submission.sections) {
    const current = work.sections.find((s) => s.kind === section.kind);
    assert.equal(current?.revisionId, section.revisionId);
    assert.equal(current.reviewRequired, section.reviewRequired);
    assert.equal(current.retainedDecisionId, section.retainedDecisionId);
  }
  const note = marker(f, 'please correct description');
  const general = marker(f, 'please revise the company profile');
  for (const sec of work.sections.filter((x) => x.reviewRequired)) {
    const k = sec.kind;
    ctx.mark?.((returnIt ? 'return-' : 'approve-') + k);
    await p.locator('.review-nav-item').filter({ hasText: en.profileEditor.sections[k] }).click();
    const area = p
      .locator('.review-workspace')
      .getByRole('region', { name: en.profileEditor.sections[k], exact: true });
    const form = area.locator('form');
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
    const reject = returnIt && k === 'main_information';
    if (reject) {
      await button(area, en.smeReview.addRemark).click();
      const editor = p.locator('[role="dialog"][data-panel-kind="sme-review-note"]');
      await editor.locator('#sme-review-field').click();
      await p
        .getByRole('listbox', { name: en.smeReview.field, exact: true })
        .getByRole('option', { name: en.manufacturerProfileWorkspace.description, exact: true })
        .click();
      await editor.locator('#sme-review-text').fill(note);
      await button(editor, en.smeReview.save).click();
      await editor.waitFor({ state: 'hidden' });
      await area.locator('[data-review-note="description"]').getByText(note, { exact: false }).waitFor();
      assert.equal(
        (await form.locator('#review-decision-main_information').innerText()).trim(),
        en.reviewWorkflow.outcome.rejected,
      );
      await form.getByLabel(en.reviewWorkflow.sectionComment, { exact: true }).fill(general);
    } else {
      // Fresh assignments and saves refetch the workbench; a mounted select can still be disabled.
      const outcome = form.locator(
        '[id="review-decision-' + k + '"]:not(:disabled):not([aria-disabled="true"]):not([data-disabled])',
      );
      await outcome.waitFor();
      await choose(p, outcome, en.reviewWorkflow.outcome.verified);
    }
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
    await ctx.verifyTarget();
    const decision = await got(
      ctx,
      p,
      route + '/section-decision',
      'POST',
      () => form.locator('button[type="submit"]').click(),
      201,
    );
    assert.equal(decision.assignmentId, id);
    assert.equal(decision.sectionRevisionId, sec.revisionId);
    const saved = decision.decisions.find(
      (x) => x.subject.kind === 'section' && x.subject.sectionRevisionId === sec.revisionId,
    );
    assert.equal(saved?.outcome, reject ? 'rejected' : 'verified');
    assert.equal(saved.expertId, user.id);
    for (const { subject } of sec.items.filter((item) => ['certificate', 'document'].includes(item.subject.kind))) {
      const key = subject.kind + 'Id';
      const item = decision.decisions.find((d) => d.subject.kind === subject.kind && d.subject[key] === subject[key]);
      assert.equal(item?.outcome, 'verified');
      assert.equal(item.assignmentId, id);
      assert.equal(item.expertId, user.id);
    }
    if (reject) {
      const persisted = (await read(ctx, p, route)).sections.find((s) => s.kind === k)?.decision;
      assert.equal(persisted?.id, saved.id);
      assert.equal(persisted.comment, general);
      assert.deepEqual(persisted.fieldRemarks, [{ path: 'description', text: note }]);
      const ownerReview = await read(ctx, f.owner.page, own + '/review');
      assert.equal(ownerReview.profileId, f.profileId);
      assert(
        !ownerReview.sections.some((s) => s.decision?.fieldRemarks?.some((n) => n.text === note)),
        'unsubmitted field remarks must not reach the manufacturer',
      );
    }
  }
  await button(p.locator('.review-heading'), returnIt ? en.smeReview.return : en.smeReview.publish).click();
  let confirm;
  if (returnIt) {
    const dialog = p.getByRole('dialog', { name: en.reviewWorkflow.confirmTitle.initial_return, exact: true });
    await dialog.locator('[data-review-note="description"]').getByText(note, { exact: false }).waitFor();
    confirm = button(dialog, en.reviewWorkflow.confirmResult);
  } else {
    const panel = p.locator('[role="dialog"][data-panel-kind="sme-review-decision"]');
    await panel.getByRole('radio', { name: en.portal.catalogue.tier.tier_2, exact: true }).check();
    confirm = button(panel, en.smeReview.publish);
  }
  await ctx.verifyTarget();
  const result = await got(ctx, p, route + '/submit-result', 'POST', () => confirm.click(), 201);
  assert.equal(result.assignmentId, id);
  assert.equal(result.profileId, f.profileId);
  assert.equal(result.profileStatus, returnIt ? 'returned' : 'verified');
  assert.deepEqual([...result.publishKinds].sort(), returnIt ? [] : [...all].sort());
  return note;
}
async function findInCatalogue(ctx, page, f, published) {
  await page.goto(ctx.base + '/catalog');
  const search = page.getByRole('searchbox', { name: en.portal.catalogue.searchLabel, exact: true });
  const [response] = await Promise.all([
    page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        r.request().method() === 'GET' &&
        url.origin === ctx.base &&
        url.pathname === '/api/v1/catalog/search' &&
        url.searchParams.get('q') === f.bin
      );
    }),
    search.fill(f.bin),
  ]);
  assert.equal(response.status(), 200);
  const hits = await response.json();
  assert.equal(hits.view, 'public');
  assert.equal(hits.total, published ? 1 : 0);
  assert.deepEqual(
    hits.items.map((i) => [i.profileId, i.bin, i.view, i.tier]),
    published ? [[f.profileId, f.bin, 'public', 'tier_2']] : [],
  );
  if (published) {
    const link = page.locator('a[data-fa="company-open"][data-fv="' + f.profileId + '|about"]:visible');
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), '/companies/' + f.profileId);
    const card = await got(ctx, page, '/api/v1/catalog/companies/' + f.profileId, 'GET', () => link.click());
    assert.equal(card.profileId, f.profileId);
    assert.equal(card.view, 'public');
  }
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
    const first = await submit(ctx, p, f, 'initial');
    assert(first.sections.every((s) => s.reviewRequired && s.retainedDecisionId === null));
    ctx.mark?.('profile-fix-request');
    const note = await review(ctx, e, f, first, true, pins);
    const rb = await enter(ctx, p, 'main_information');
    assert.equal(rb.profileStatus, 'returned');
    const reviewed = await read(ctx, p, own + '/review');
    assert.equal(reviewed.assignment?.id, first.assignmentId);
    assert(reviewed.assignment.closedAt);
    const returned = reviewed.sections.find((s) => s.kind === 'main_information');
    assert.equal(returned?.reviewedRevisionId, first.sections.find((s) => s.kind === 'main_information').revisionId);
    assert.equal(returned.appliesToCurrentRevision, true);
    assert.equal(returned.decision?.outcome, 'rejected');
    assert.deepEqual(returned.decision.fieldRemarks, [{ path: 'description', text: note }]);
    const ownerMain = p.locator('[data-profile-section="main_information"]');
    await ownerMain.locator('[data-review-field="description"]').getByText(note, { exact: true }).waitFor();
    await got(
      ctx,
      o,
      '/api/v1/catalog/companies/' + f.profileId,
      'GET',
      () => o.goto(ctx.base + '/companies/' + f.profileId),
      404,
    );
    await o.getByText(en.company.notFound, { exact: true }).waitFor();
    await findInCatalogue(ctx, o, f, false);
    ctx.mark?.('profile-correction');
    const corrected = marker(f, 'corrected qualification');
    assert.equal(await field(p, 'description').inputValue(), title);
    await field(p, 'description').fill(corrected);
    const data = await save(ctx, p, 'main_information', rb);
    assert.equal(data.editable.description, corrected);
    const second = await submit(ctx, p, f, 'resubmit');
    assert.notEqual(second.assignmentId, first.assignmentId);
    assert.deepEqual(
      second.sections.filter((s) => s.reviewRequired).map((s) => s.kind),
      ['main_information'],
    );
    for (const s of second.sections) {
      const original = first.sections.find((prior) => prior.kind === s.kind);
      if (s.kind === 'main_information') assert.notEqual(s.revisionId, original.revisionId);
      else {
        assert.equal(s.revisionId, original.revisionId);
        assert(uuid(s.retainedDecisionId), 'unchanged sections must retain the accepted decision');
        const previousDecision = reviewed.sections.find((r) => r.kind === s.kind)?.decision;
        assert.equal(previousDecision?.outcome, 'verified');
        assert.equal(s.retainedDecisionId, previousDecision.id);
      }
    }
    ctx.mark?.('profile-accept');
    await review(ctx, e, f, second, false, pins);
    assert.equal((await read(ctx, p, own)).status, 'verified');
    // Public visibility additionally requires an approved diligence fact; isolated fixtures may use the normal SME decision with no provider.
    if (f.preparePublication) await f.preparePublication(expert);
    ctx.mark?.('profile-publication');
    await findInCatalogue(ctx, o, f, true);
    const card = await pageCard(ctx, o, f);
    assert.equal(card.verifiedSections.main_information.description, corrected);
    assert.equal(card.tier, 'tier_2');
    assert(!('selectedSections' in card));
    for (const pin of pins) {
      const published = card.verifiedSections.documents.documents.find((x) => x.file?.fileId === pin.fileId);
      assert(
        published?.verified && published.file.versionId === pin.versionId && published.file.byteSize === pin.byteSize,
        'the operator must see the same approved document versions',
      );
      await o
        .locator(
          '[data-profile-section="docs"] a[href="/api/v1/files/' +
            pin.fileId +
            '/content?version=' +
            published.file.versionNumber +
            '"]',
        )
        .first()
        .waitFor();
    }
    await o.locator('[data-profile-section="about"]').getByText(corrected, { exact: true }).waitFor();
    return {
      ...proof,
      remarkSeenByOwner: true,
      fieldRemarkPersistedAndSeenAtDescription: true,
      unpublishedWhileReturned: true,
      distinctSubmissions: true,
      retainedUnchangedSections: 6,
      acceptedByExpert: true,
      foundByBinAndOpenedInCatalogue: true,
      selectedTierSeenInCatalogue: true,
      publishedMarkerSeenByOperator: true,
    };
  });
}
