// All draft content goes through the registered manufacturer's own HTTP section and upload controllers.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const own = '/api/v1/profiles/own';
const dictionary = '/api/v1/dictionaries/';
const iso = ['ISO 9001', 'ISO 14001', 'ISO 45001'];
const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function pdf(label) {
  const content = 'BT /F1 11 Tf 16 58 Td (SYNTHETIC QA ' + label + ') Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 120] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
  ];
  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return offset;
  });
  return Buffer.from(file + 'xref\n0 6\n0000000000 65535 f \n' +
    offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + file.length + '\n%%EOF\n', 'ascii');
}
export const photo = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64',
);

export async function prepareProfile({ api, owner, administrator, expert, info, identity, receipt, mark, commodityCode }) {
  const choices = async (kind, code) => {
    const params = new URLSearchParams({ lang: 'en', pageSize: '100', q: code });
    const result = await api(owner, dictionary + kind + '/choices?' + params);
    const found = result.items.find((item) => item.code.toLowerCase() === code.toLowerCase());
    assert(id.test(found?.id));
    return found.id;
  };
  mark('reference');
  let typeId;
  if (commodityCode) {
    // Staging already has a mapped, approved synthetic entry; reuse it only by exact code.
    assert.equal(commodityCode, 'qa_synthetic_alpha_v1');
    typeId = await choices('commodity_type', commodityCode);
  } else {
    // This fresh reference pack has no mapped commodity type. Create a new entry through
    // the normal admin API; its generated code is reserved for this one disposable run.
    const code = 'qa_cabinet_' + identity.runId.replaceAll('-', '');
    const result = await api(administrator, dictionary + 'commodity_type/entries?' +
      new URLSearchParams({ status: 'all', q: code }));
    assert.equal(result.total, 0);
    const names = { en: 'SYNTHETIC QA type', ru: 'SYNTHETIC QA тип', kk: 'SYNTHETIC QA түрі' };
    const { entry: type } = await api(administrator, dictionary + 'commodity_type/entries', {
      method: 'POST', data: { code, parentCode: 'A', names }, status: 201,
    });
    assert.equal(type.code, code);
    assert.equal(type.parentCode, 'A');
    assert(id.test(type.id));
    typeId = type.id;
  }

  const [region, role, tnVed, unit, ...isoTypes] = await Promise.all([
    choices('region', 'KZ-ALA'), choices('contact_role', 'management'),
    choices('tn_ved', '7308909809'), choices('unit', 'pieces'),
    ...iso.map((value) => choices('certificate_type', value)),
  ]);
  const documents = ['registration_certificate', 'charter'];
  const documentTypes = await Promise.all(documents.map((value) => choices('document_type', value)));
  const save = async (kind, data) => {
    mark('section-' + kind);
    const path = own + '/sections/' + kind;
    const before = await api(owner, path);
    assert.equal(before.profileStatus, 'draft');
    assert(Number.isSafeInteger(before.editVersion) && before.editVersion >= 0);
    const after = await api(owner, path, { method: 'PUT', data: { editVersion: before.editVersion, data } });
    assert.equal(after.kind, kind);
    assert.equal(after.editVersion, before.editVersion + 1);
    receipt.sections++;
    return after.data;
  };
  const upload = async (kind, purpose, suffix, buffer, mimeType) => {
    const body = { name: 'QA-synthetic-' + suffix, mimeType, buffer };
    const { upload: file } = await api(owner, own + '/sections/' + kind + '/files/' + purpose, {
      method: 'POST', multipart: { file: body }, status: 201,
    });
    assert(id.test(file.fileId) && id.test(file.versionId));
    assert.equal(file.byteSize, buffer.length);
    assert(file.contentAvailable);
    receipt.uploads++;
    return file.fileId;
  };

  mark('uploads');
  const registration = await upload('documents', 'document_file', 'registration.pdf', pdf('REGISTRATION'), 'application/pdf');
  const charter = await upload('documents', 'document_file', 'charter.pdf', pdf('CHARTER'), 'application/pdf');
  const chart = await upload('personnel', 'organisation_chart', 'chart.pdf', pdf('CHART'), 'application/pdf');
  const picture = await upload('production', 'production_photo', 'photo.png', photo, 'image/png');
  const main = await save('main_information', {
    companyPhone: '+70000000100', contactEmail: identity.email, website: null,
    sites: [{ identityId: null, address: identity.siteAddress ?? 'SYNTHETIC QA street', city: 'SYNTHETIC QA city', regionId: region }],
  });
  const site = main.editable.sites[0]?.identityId;
  assert(id.test(site));
  const recipients = [identity.email, ...[2, 3].map((i) => 'qa-contact-' + i + '-' + identity.runId + '@cabinet-qa.local')];
  await save('contacts', { contacts: recipients.map((email, i) => ({
    email, fullName: 'SYNTHETIC QA contact ' + (i + 1), position: 'QA synthetic contact', phone: '+7000000010' + (i + 1),
    roleId: role, isFocalPoint: i === 0,
  })) });
  await save('personnel', {
    managersCount: 1, engineersCount: 2, productionWorkersCount: 3, nonresidentCount: 0,
    organisationChartIds: [chart], cvFileIds: [],
  });
  await save('products', {
    unifiedRegisterExtractId: null, products: [{
      kind: 'manual', identityId: randomUUID(), productionSiteIdentityId: site, note: null, certificateIdentityIds: [],
      nameEn: 'SYNTHETIC QA product', nameRu: 'SYNTHETIC QA изделие', commodityTypeId: typeId, tnVedEntryId: tnVed,
      kpvedEntryIds: [], capacityQuantity: '25', capacityUnitId: unit,
    }],
  });
  await save('production', {
    areaSqm: null, workshopCount: null, utilisationPercent: null, processEntryIds: [], photoIds: [picture], equipment: [],
  });
  await save('certificates', {
    certificates: isoTypes.map((certificateTypeId) => ({
      identityId: randomUUID(), group: 'company', certificateTypeId, customTypeName: null, notHeld: true,
      number: null, issuingBody: null, issuedOn: null, expiresOn: null, fileId: null,
    })),
  });
  await save('documents', {
    documents: [registration, charter].map((fileId, i) => ({
      identityId: randomUUID(), documentTypeId: documentTypes[i], customName: null, fileId,
    })),
  });

  mark('submit');
  const baseline = await api(owner, own + '/sections');
  assert.equal(baseline.profileId, info.profileId);
  assert.equal(baseline.completenessPct, 100);
  assert.equal(baseline.sections.length, 7);
  const outcome = await api(owner, own + '/submit', {
    method: 'POST', status: 201, data: {
      operationKey: randomUUID(), accuracyConfirmed: true,
      expectedSections: baseline.sections.map(({ kind, revisionId, editVersion }) => ({ kind, revisionId, editVersion })),
    },
  });
  assert.equal(outcome.profileId, info.profileId);
  assert.equal(outcome.profileStatus, 'submitted');
  assert.equal(outcome.mode, 'initial');
  assert(id.test(outcome.assignmentId));
  receipt.submission = 1;
  const assignment = '/api/v1/reviews/assignments/' + outcome.assignmentId;
  mark('expert-take');
  await api(expert, assignment + '/take', { method: 'POST', status: 201, data: {} });
  const work = await api(expert, assignment + '/open', { method: 'POST', status: 201, data: {} });
  assert.equal(work.assignment.id, outcome.assignmentId);
  assert.equal(work.profileId, info.profileId);
  assert.equal(work.organizationName, identity.company);
  assert.equal(work.sections.length, 7);
  for (const section of work.sections) {
    mark('review-' + section.kind);
    assert(section.reviewRequired);
    await api(expert, assignment + '/section-decision', {
      method: 'POST', status: 201, data: {
        sectionRevisionId: section.revisionId, expectedDecisionId: null, outcome: 'verified', comment: null,
        items: section.items.filter((item) => item.subject.kind !== 'file')
          .map(({ subject }) => ({ subject, outcome: 'verified' })),
      },
    });
    receipt.reviewed++;
  }
  mark('expert-publish');
  const published = await api(expert, assignment + '/submit-result', { method: 'POST', status: 201, data: {} });
  assert.equal(published.assignmentId, outcome.assignmentId);
  assert.equal(published.profileId, info.profileId);
  assert.equal(published.profileStatus, 'verified');
  const dd = '/api/v1/profiles/' + info.profileId + '/due-diligence';
  const state = await api(expert, dd);
  assert(!state.record || !state.record.result);
  await api(expert, dd + '/override', {
    method: 'PUT', data: { result: 'green', comment: null, reportFileId: null, expectedUpdatedAt: state.record?.updatedAt ?? null },
  });
  assert.equal((await api(owner, own)).status, 'verified');
  receipt.published = 1;
  return recipients;
}
