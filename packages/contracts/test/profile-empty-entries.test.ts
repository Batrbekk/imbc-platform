import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  contactsReadSchema,
  contactsSaveSchema,
  mainInformationSaveSchema,
  mainInformationWriteSchema,
  personnelWriteSchema,
  productionSaveSchema,
  productionWriteSchema,
  productsSaveSchema,
  productsWriteSchema,
} from '../src/index.js';

const issues = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.success ? [] : result.error!.issues.map((issue) => [issue.path.join('.'), issue.message]);

const contact = { fullName: null, position: null, email: null, phone: null, roleId: null, isFocalPoint: false };
const site = { identityId: null, address: null, city: null, regionId: null };
const main = { website: null, companyPhone: null, contactEmail: null };
const manual = {
  kind: 'manual' as const, identityId: randomUUID(), nameEn: null, nameRu: null, commodityTypeId: null, tnVedEntryId: null,
  kpvedEntryIds: [], capacityQuantity: null, capacityUnitId: null, productionSiteIdentityId: null, note: null, certificateIdentityIds: [],
};
const equipment = { name: null, typeId: null, quantity: null, photoId: null, productIdentityIds: [] };
const production = { areaSqm: null, workshopCount: null, utilisationPercent: null, processEntryIds: [], photoIds: [] };

// SYS-06: an empty contact, site, manual product line or equipment row is not an entity. The save body refuses it with
// `empty_entry` at the row path; the read and lenient write shapes still accept it, so a stored empty row opens and can be removed.
describe('SYS-06 empty profile rows (A-17, A-18, A-31)', () => {
  it('A-17: refuses an empty or blank-only contact, accepts a partial one, and reads a stored empty row', () => {
    expect(issues(contactsSaveSchema.safeParse({ contacts: [contact] }))).toEqual([['contacts.0', 'empty_entry']]);
    expect(issues(contactsSaveSchema.safeParse({ contacts: [{ ...contact, fullName: '  ', email: ' ' }] }))).toEqual([['contacts.0', 'empty_entry']]);
    expect(contactsSaveSchema.safeParse({ contacts: [{ ...contact, fullName: 'Name' }] }).success).toBe(true);
    expect(contactsReadSchema.safeParse({ contacts: [contact] }).success).toBe(true);
  });
  it('A-18: refuses a new empty site; a region-only imported site and a stored cleared site stay valid', () => {
    expect(issues(mainInformationSaveSchema.safeParse({ ...main, sites: [site, { ...site, city: ' ', address: '  ' }] }))).toEqual([
      ['sites.0', 'empty_entry'], ['sites.1', 'empty_entry'],
    ]);
    expect(mainInformationSaveSchema.safeParse({ ...main, sites: [{ ...site, regionId: randomUUID() }] }).success).toBe(true);
    // A stored (source-pinned) site may keep an explicitly cleared address.
    expect(mainInformationSaveSchema.safeParse({ ...main, sites: [{ ...site, identityId: randomUUID() }] }).success).toBe(true);
    expect(mainInformationWriteSchema.safeParse({ ...main, sites: [site] }).success).toBe(true);
  });
  it('A-31: refuses an empty manual line, never a registry line, and keeps reads lenient', () => {
    const registry = { kind: 'registry' as const, identityId: randomUUID(), productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    expect(issues(productsSaveSchema.safeParse({ products: [registry, manual, { ...manual, identityId: randomUUID(), nameRu: ' ' }], unifiedRegisterExtractId: null })))
      .toEqual([['products.1', 'empty_entry'], ['products.2', 'empty_entry']]);
    expect(productsSaveSchema.safeParse({ products: [{ ...manual, nameRu: 'Клапан' }], unifiedRegisterExtractId: null }).success).toBe(true);
    expect(productsWriteSchema.safeParse({ products: [manual], unifiedRegisterExtractId: null }).success).toBe(true);
  });
  it('A-31: refuses an empty equipment row while the optional section itself may stay empty', () => {
    expect(issues(productionSaveSchema.safeParse({ ...production, equipment: [equipment, { ...equipment, name: '   ' }] }))).toEqual([
      ['equipment.0', 'empty_entry'], ['equipment.1', 'empty_entry'],
    ]);
    expect(productionSaveSchema.safeParse({ ...production, equipment: [] }).success).toBe(true);
    expect(productionSaveSchema.safeParse({ ...production, equipment: [{ ...equipment, quantity: 0 }] }).success).toBe(true);
    expect(productionWriteSchema.safeParse({ ...production, equipment: [equipment] }).success).toBe(true);
  });
});

// P1-№6: the editor shows one non-citizen field; the residency count may be omitted and is then not checked.
describe('P1-№6 personnel without «Of whom non-residents»', () => {
  const counts = { managersCount: 1, engineersCount: 1, productionWorkersCount: 2, organisationChartIds: [], cvFileIds: [] };
  it('accepts an omitted residency count and still names more non-citizens than staff; equal is allowed', () => {
    expect(personnelWriteSchema.parse({ ...counts, citizenCount: 0 })).not.toHaveProperty('nonresidentCount');
    expect(issues(personnelWriteSchema.safeParse({ ...counts, citizenCount: -1 }))).toEqual([['citizenCount', 'noncitizen_exceeds_total']]);
    expect(issues(personnelWriteSchema.safeParse({ ...counts, nonresidentCount: 5, citizenCount: 0 }))).toEqual([
      ['nonresidentCount', 'nonresident_exceeds_total'],
    ]);
  });
});
