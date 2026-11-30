import { z } from 'zod';
import type { SectionKind } from './profile-sections.js';

// REV-06/MAN-44: paths name editable business fields, never arbitrary JSON properties.
// Persistent row identities survive producer edits. Contacts and equipment lack stable identities;
// their ordinals are meaningful only in the exact submitted revision.
type Group = {
  name: string;
  identity: 'uuid' | 'ordinal';
  label: string;
  prefix: string;
  fields: Record<string, string>;
};
type Spec = { scalars: Record<string, string>; group?: Group };
const e = 'profileEditor.',
  p = 'profileProducts.',
  m = 'manufacturerProfileWorkspace.',
  n = 'profilePersonnel.',
  a = 'profileProduction.',
  c = 'profileCertificates.',
  d = 'profileDocuments.';
const names = (prefix: string, keys: readonly string[]): Record<string, string> =>
  Object.fromEntries(keys.map((k) => [k, prefix + k]));
export const reviewFieldSpec: Record<SectionKind, Spec> = {
  main_information: {
    scalars: {
      ...names(e, ['website', 'companyPhone', 'contactEmail']),
      description: m + 'description',
      logoFileId: m + 'logo',
    },
    group: {
      name: 'sites',
      identity: 'uuid',
      label: e + 'siteNumber',
      prefix: 'site',
      fields: { address: e + 'productionAddress', city: e + 'city', regionId: e + 'region' },
    },
  },
  contacts: {
    scalars: {},
    group: {
      name: 'contacts',
      identity: 'ordinal',
      label: e + 'contactNumber',
      prefix: 'contact',
      fields: {
        ...names(e, ['fullName', 'position', 'email', 'phone']),
        roleId: e + 'role',
        isFocalPoint: e + 'focalPoint',
      },
    },
  },
  personnel: {
    scalars: {
      ...names(n, ['managersCount', 'engineersCount', 'productionWorkersCount', 'nonresidentCount', 'citizenCount']),
      organisationChartIds: n + 'organisationCharts',
      cvFileIds: n + 'cvs',
    },
  },
  products: {
    scalars: { unifiedRegisterExtractId: p + 'extract' },
    group: {
      name: 'products',
      identity: 'uuid',
      label: p + 'number',
      prefix: 'product',
      fields: {
        ...names(p, ['nameEn', 'nameRu', 'note']),
        commodityTypeId: p + 'type',
        tnVedEntryId: p + 'tnVed',
        kpvedEntryIds: p + 'kpved',
        capacityQuantity: p + 'capacity',
        capacityUnitId: p + 'unit',
        productionSiteIdentityId: p + 'site',
        certificateIdentityIds: p + 'certificates',
      },
    },
  },
  production: {
    scalars: {
      ...names(a, ['areaSqm', 'workshopCount', 'utilisationPercent']),
      processEntryIds: a + 'processes',
      photoIds: a + 'photos',
    },
    group: {
      name: 'equipment',
      identity: 'ordinal',
      label: a + 'number',
      prefix: 'equipment',
      fields: {
        name: a + 'name',
        typeId: a + 'type',
        quantity: a + 'quantity',
        productIdentityIds: a + 'products',
        photoId: a + 'equipmentPhoto',
      },
    },
  },
  certificates: {
    scalars: {},
    group: {
      name: 'certificates',
      identity: 'uuid',
      label: c + 'itemNumber',
      prefix: 'certificate',
      fields: {
        group: c + 'groupLabel',
        certificateTypeId: c + 'type',
        customTypeName: c + 'customName',
        notHeld: c + 'notHeld',
        number: c + 'number',
        issuingBody: c + 'issuer',
        issuedOn: c + 'issuedOn',
        expiresOn: c + 'expiresOn',
        fileId: c + 'file',
      },
    },
  },
  documents: {
    scalars: {},
    group: {
      name: 'documents',
      identity: 'uuid',
      label: d + 'number',
      prefix: 'document',
      fields: { documentTypeId: d + 'type', customName: d + 'name', fileId: d + 'file' },
    },
  },
};
export const reviewFieldRemarkSchema = z.strictObject({
  path: z
    .string()
    .max(105)
    .regex(
      /^[a-z][A-Za-z0-9]*(?:\.(?:0|[1-9]\d{0,6}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.[a-z][A-Za-z0-9]*)?$/,
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((s) => !/[\u0000\uD800-\uDFFF]/u.test(s)),
});
export const reviewFieldRemarksSchema = z
  .array(reviewFieldRemarkSchema)
  .max(64)
  .refine((list) => new Set(list.map((x) => x.path)).size === list.length, { message: 'duplicate_field_remark' });
export type ReviewFieldRemark = z.infer<typeof reviewFieldRemarkSchema>;
export type ReviewFieldTarget = {
  path: string;
  formPath: string;
  label: string;
  rowLabel?: string;
  rowIndex?: number;
  diffKey: string;
};
export function reviewFieldTargets(kind: SectionKind, editable: unknown): ReviewFieldTarget[] {
  const def = reviewFieldSpec[kind],
    g = def.group;
  const record = (editable && typeof editable === 'object' ? editable : {}) as Record<string, unknown>;
  const result: ReviewFieldTarget[] = Object.entries(def.scalars).map(([path, label]) => ({
    path,
    formPath: path,
    label,
    diffKey: (path === 'logoFileId' ? 'logo' : '') + '.' + label,
  }));
  if (!g) return result;
  const rows = record[g.name];
  if (!Array.isArray(rows)) return result;
  rows.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const id =
      g.identity === 'ordinal'
        ? String(i)
        : typeof r.identityId === 'string' && z.uuid().safeParse(r.identityId).success
          ? r.identityId.toLowerCase()
          : null;
    if (id === null) return;
    for (const [key, label] of Object.entries(g.fields))
      if (Object.hasOwn(r, key))
        result.push({
          path: g.name + '.' + id + '.' + key,
          formPath: g.name + '.' + i + '.' + key,
          label,
          rowLabel: g.label,
          rowIndex: i,
          diffKey: g.prefix + id + '.' + label,
        });
  });
  return result;
}
