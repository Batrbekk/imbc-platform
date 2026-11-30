// Окно «Продукция» (`profileProductDetails`, `Panel detail icon="package"`): поля позиции профиля (OPR-09, IMBC-22).
import type { Locale } from "@imbc/contracts";
import { useLocale, useTranslations } from "use-intl";

import { Missing } from "@/features/catalogue/catalogue-cells";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { CopyValue } from "@/portal/ui/copy-value";
import { useProfileRequest } from "@/features/portal-inquiries/profile-request-context";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import { type ProductRow, joinParts, lineName, type ProfileView, refLabel, TIER_3 } from "./profile-data";

export function ProfileProductDetails({
  row,
  view,
  profileId,
  onClose,
}: {
  row: ProductRow | undefined;
  view: ProfileView;
  profileId: string;
  onClose: () => void;
}) {
  const t = useTranslations("portal.company");
  const ui = useTranslations("portal.ui");
  const request = useProfileRequest();
  const catalogue = useTranslations("portal.catalogue");
  const products = useTranslations("profileProducts");
  const locale = useLocale() as Locale;
  const format = useFormat();
  const portal = usePortalFormat();
  const line = row?.line;
  if (!row || !line || !view.verified) return null;

  const main = view.verified.main_information;
  const { certificates } = view.verified.certificates;
  const site = main.sites.find((item) => item.identityId === line.productionSiteIdentityId);
  const region = site ? (refLabel(main.regions.find((item) => item.id === site.regionId), locale) ?? site.regionCode) : null;
  const siteName = site ? joinParts([region, site.city, site.address], ", ") : null;
  const certificateNames = joinParts(
    line.certificateIdentityIds.map((id) => {
      const certificate = certificates.find((item) => item.identityId === id);
      return certificate ? joinParts([refLabel(certificate.certificateType, locale) ?? certificate.customTypeName, certificate.number]) : null;
    }),
  );
  const kpved = line.kpved.map((item) => joinParts([item.code, item.sourceName], " ")).join(" · ");
  const other = locale === "en" ? line.nameRu : line.nameEn;
  const name = lineName(line, locale) ?? row.type ?? "—";
  const copy = (value: string | null, label: string) =>
    value ? <CopyValue value={value} copyLabel={`${t("copy")}: ${label}`} /> : <Missing />;
  const optional = (label: string, value: string | null) => (value ? <Property label={label}>{value}</Property> : null);

  return (
    <Panel
      open
      title={t("productDetails")}
      icon="package"
      onClose={onClose}
      footer={
        <>
          <Button label={ui("close")} data-fa="panel-close" />
          {/* `profileProductDetails`: «Запросить данные» по разделу «Продукция» — только у Оператора (GEN-08). */}
          {request ? (
            <Button
              label={t("requestData")}
              primary
              icon="paper-plane-tilt"
              data-fa="profile-request"
              data-fv={`${profileId}|products`}
              data-mobile-desktop-only=""
              onClick={() => {
                onClose();
                request(profileId, "products");
              }}
            />
          ) : null}
        </>
      }
    >
      <div className="profile-product-detail">
        <h3 className="text-base font-semibold text-slate-900 leading-relaxed">{name}</h3>
        <div className="flex flex-wrap gap-2 mt-3">
          {row.group ? <Badge label={catalogue("groupValue", { group: row.group })} tone="info" /> : null}
          {row.tier3 ? <Badge label={TIER_3} tone="info" /> : null}
        </div>
        <div className="grid gap-4 mt-5">
          <Property label={t("productType")}>{row.type ?? <Missing />}</Property>
          <Property label={t("capacity")}>{row.capacity ?? <Missing />}</Property>
          <Property label={t("kv.tnved")}>{copy(line.tnVedCode, t("kv.tnved"))}</Property>
          <Property label={t("kv.kpved")}>{copy(kpved || null, t("kv.kpved"))}</Property>
          <Property label={t("productRegion")}>{region ?? <Missing />}</Property>
          {optional(locale === "en" ? products("nameRu") : products("nameEn"), other)}
          {optional(products("dvc"), line.inCountryValueShare === null ? null : format.decimal(line.inCountryValueShare))}
          {optional(products("enstru"), joinParts([line.enstruCode, line.enstruName]))}
          {optional(products("registration"), line.unifiedRegisterRegistrationNumber)}
          {optional(
            products("registerActive"),
            line.unifiedRegisterActive === null ? null : line.unifiedRegisterActive ? products("yes") : products("no"),
          )}
          {optional(products("includedOn"), line.unifiedRegisterIncludedOn ? portal.date(line.unifiedRegisterIncludedOn) : null)}
          {optional(products("site"), siteName)}
          {optional(products("certificates"), certificateNames)}
          {optional(products("note"), line.note)}
        </div>
      </div>
    </Panel>
  );
}
