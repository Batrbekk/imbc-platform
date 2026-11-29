import {
  entryDisplayName,
  type Locale,
  type ProductReference,
  type ProfileFile,
  type ReviewSectionRead,
} from "@imbc/contracts";

import type { AppFormat } from "@/i18n/format";
type Text = (key: string, values?: Record<string, string | number>) => string;
type Fact = { label: string; value: string; token: string };
type Facts = Map<string, Fact>;
const display = (v: (string | null | undefined)[]) => v.filter(Boolean).join(" · ");
type Snapshot = Pick<ReviewSectionRead, "kind"> & { data: ReviewSectionRead["data"] };
type Projection = {
  [K in ReviewSectionRead["kind"]]: Pick<Extract<ReviewSectionRead, { kind: K }>, "kind" | "data">;
}[ReviewSectionRead["kind"]];
type Ref = Pick<ProductReference, "id" | "names" | "code">;

function fields(s: Projection, selectedContactRoles: readonly Ref[], t: Text, loc: Locale, fmt: AppFormat) {
  const map: Facts = new Map();
  const ref = (id: string | null, refs: readonly Ref[]) => {
    if (!id) return null;
    const r = refs.find((x) => x.id === id);
    return r ? display([r.code, entryDisplayName(r.names, loc, r.code)]) : t("profileRecords.referenceUnknown");
  };
  const record = (
    group: string,
    title: string,
    fields: readonly (readonly [string, string | number | boolean | null | undefined, unknown?])[],
  ) => {
    for (const [name, v, token] of fields) {
      if (v == null || v === "") continue;
      map.set(group + "." + name, {
        label: display([title, t(name)]),
        value:
          typeof v === "boolean" ? t("smeReview." + (v ? "yes" : "no")) : typeof v === "number" ? fmt.number(v) : v,
        token: JSON.stringify(token === undefined ? v : token),
      });
    }
  };
  const fileFacts = (group: string, title: string, name: string, files: readonly (ProfileFile | null)[]) => {
    const real = files.filter((f): f is ProfileFile => f !== null);
    record(group, title, [
      [
        name,
        real.map((f) => (f.originalName || t("profileAttachments.unnamed")) + " · v" + f.versionNumber).join("\n"),
        real.map((f) => f.versionId),
      ],
    ]);
  };
  const e = "profileEditor.",
    prod = "profileProducts.",
    p = "profileProduction.",
    cert = "profileCertificates.",
    doc = "profileDocuments.";
  const nth = (key: string, i: number) => t(key, { number: fmt.number(i + 1) });
  switch (s.kind) {
    case "main_information": {
      const d = s.data.editable;
      record("", "", [
        ["manufacturerProfileWorkspace.description", d.description ?? null],
        [e + "companyPhone", d.companyPhone],
        [e + "contactEmail", d.contactEmail],
        [e + "website", d.website],
      ]);
      fileFacts("logo", "", "manufacturerProfileWorkspace.logo", [s.data.logo ?? null]);
      d.sites.forEach((r, i) =>
        record("site" + (r.identityId ?? i), nth(e + "siteNumber", i), [
          [e + "productionAddress", r.address],
          [e + "city", r.city],
          [e + "region", ref(r.regionId, s.data.selectedRegions), r.regionId],
        ]),
      );
      break;
    }
    case "contacts":
      s.data.contacts.forEach((r, i) =>
        record("contact" + i, nth(e + "contactNumber", i), [
          [e + "fullName", r.fullName],
          [e + "position", r.position],
          [e + "phone", r.phone],
          [e + "email", r.email],
          [e + "role", ref(r.roleId, selectedContactRoles), r.roleId],
          [e + "focalPoint", r.isFocalPoint],
        ]),
      );
      break;
    case "personnel": {
      const d = s.data.editable;
      record(
        "",
        "",
        (["managersCount", "engineersCount", "productionWorkersCount", "nonresidentCount"] as const).map(
          (k) => ["profilePersonnel." + k, d[k]] as const,
        ),
      );
      record("", "", [
        ["profilePersonnel.citizenCount", d.citizenCount ?? null],
        [
          "profilePersonnel.citizenSharePct",
          s.data.citizenSharePct == null ? null : fmt.percent(s.data.citizenSharePct / 100),
          s.data.citizenSharePct,
        ],
      ]);
      fileFacts("", "", "profilePersonnel.organisationCharts", s.data.organisationCharts);
      fileFacts("", "", "profilePersonnel.cvs", s.data.cvs);
      break;
    }
    case "products": {
      const d = s.data,
        refs = d.selectedReferences;
      for (const [i, r] of d.lines.entries()) {
        const site = d.relatedChoices?.sites.find((v) => v.identityId === r.productionSiteIdentityId);
        const names = r.certificateIdentityIds.map((id) => {
          const c = d.relatedChoices?.productCertificates.find((x) => x.identityId === id);
          return c
            ? display([
                c.customTypeName,
                c.number,
                c.certificateType && entryDisplayName(c.certificateType.names, loc, c.certificateType.code),
              ]) || t("reviewWorkflow.relatedUnavailable")
            : t("reviewWorkflow.relatedUnavailable");
        });
        record("product" + r.identityId, nth(prod + "number", i), [
          [prod + "nameEn", r.nameEn],
          [prod + "nameRu", r.nameRu],
          [prod + "type", ref(r.commodityTypeId, refs.commodityTypes), r.commodityTypeId],
          [prod + "tnVed", display([r.tnVedCode, ref(r.tnVedEntryId, refs.tnVed)]), [r.tnVedCode, r.tnVedEntryId]],
          [
            prod + "kpved",
            r.kpved.map((v) => display([v.code, v.sourceName, ref(v.entryId, refs.kpved)])).join("\n"),
            r.kpved,
          ],
          [prod + "capacity", r.capacityText ?? r.capacityQuantity],
          [prod + "unit", ref(r.capacityUnitId, refs.units), r.capacityUnitId],
          [prod + "dvc", r.inCountryValueShare],
          [prod + "registration", r.unifiedRegisterRegistrationNumber],
          [prod + "includedOn", r.unifiedRegisterIncludedOn],
          [prod + "registerActive", r.unifiedRegisterActive],
          [prod + "enstru", display([r.enstruCode, r.enstruName])],
          [
            prod + "site",
            r.productionSiteIdentityId
              ? display([site?.address, site?.city]) || t("reviewWorkflow.relatedUnavailable")
              : null,
            r.productionSiteIdentityId,
          ],
          [prod + "certificates", names.join("\n"), r.certificateIdentityIds],
          [prod + "note", r.note],
        ]);
      }
      fileFacts("", "", prod + "extract", [d.extract]);
      break;
    }
    case "production": {
      const d = s.data,
        edit = d.editable;
      record("", "", [
        [p + "areaSqm", edit.areaSqm],
        [p + "workshopCount", edit.workshopCount],
        [p + "utilisationPercent", edit.utilisationPercent],
        [
          p + "processes",
          edit.processEntryIds.map((id) => ref(id, d.selectedReferences.processes)).join("\n"),
          edit.processEntryIds,
        ],
      ]);
      fileFacts("", "", p + "photos", d.photos);
      edit.equipment.forEach((r, i) => {
        const g = "equipment" + i,
          title = nth(p + "number", i);
        record(g, title, [
          [p + "name", r.name],
          [p + "type", ref(r.typeId, d.selectedReferences.equipmentTypes), r.typeId],
          [p + "quantity", r.quantity],
          [
            p + "products",
            r.productIdentityIds
              .map((id) => {
                const v = d.productChoices?.find((x) => x.identityId === id);
                return v
                  ? display([loc === "en" ? v.nameEn || v.nameRu : v.nameRu || v.nameEn, v.tnVedCode])
                  : t("reviewWorkflow.relatedUnavailable");
              })
              .join("\n"),
            r.productIdentityIds,
          ],
        ]);
        fileFacts(g, title, p + "equipmentPhoto", [d.equipmentPhotos[i] ?? null]);
      });
      break;
    }
    case "certificates":
      s.data.editable.certificates.forEach((r, i) => {
        const c = s.data.certificates.find((x) => x.identityId === r.identityId),
          type = c?.certificateType;
        const g = "certificate" + r.identityId,
          title = nth(cert + "itemNumber", i);
        record(g, title, [
          [cert + "groupLabel", r.group ? t(cert + "group." + r.group) : null],
          [
            cert + "type",
            type
              ? entryDisplayName(type.names, loc, type.code)
              : r.certificateTypeId
                ? t("profileRecords.referenceUnknown")
                : null,
            r.certificateTypeId,
          ],
          [cert + "customName", r.customTypeName],
          [cert + "number", r.number],
          [cert + "issuer", r.issuingBody],
          [cert + "issuedOn", r.issuedOn],
          [cert + "expiresOn", r.expiresOn],
          [cert + "notHeld", r.notHeld],
        ]);
        fileFacts(g, title, cert + "file", [c?.file ?? null]);
      });
      break;
    case "documents":
      s.data.editable.documents.forEach((r, i) => {
        const c = s.data.documents.find((x) => x.identityId === r.identityId),
          type = c?.documentType;
        const g = "document" + r.identityId,
          title = nth(doc + "number", i);
        record(g, title, [
          [
            doc + "type",
            type
              ? entryDisplayName(type.names, loc, type.code)
              : r.documentTypeId
                ? t("profileRecords.referenceUnknown")
                : null,
            r.documentTypeId,
          ],
          [doc + "name", r.customName],
        ]);
        fileFacts(g, title, doc + "file", [c?.file ?? null]);
      });
      break;
  }
  return map;
}
export function compareSection(s: ReviewSectionRead, t: Text, loc: Locale, fmt: AppFormat) {
  if (!s.accepted) return null;
  const before = fields(
    { kind: s.kind, data: s.accepted.data } as Snapshot as Projection,
    s.kind === "contacts" ? s.accepted.selectedContactRoles : [],
    t,
    loc,
    fmt,
  );
  const after = fields(s, s.kind === "contacts" ? s.selectedContactRoles : [], t, loc, fmt);
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((key) => {
    const a = before.get(key),
      b = after.get(key);
    return a?.token === b?.token
      ? []
      : [{ key, label: (b ?? a)!.label, before: a?.value ?? null, after: b?.value ?? null }];
  });
}
