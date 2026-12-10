import { entryDisplayName, SECTION_KINDS, type SectionKind } from "@imbc/contracts";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { useCurrentRequirements } from "./current-requirements-data";
import { useMissingLabelFor, type MissingItem } from "./missing-label";
import { sectionPath } from "./profile-data";

const PRODUCT_FIELDS = {
  nameEn: "nameEn",
  nameRu: "nameRu",
  commodityTypeId: "type",
  tnVedEntryId: "tnVed",
  capacityQuantity: "capacity",
  capacityUnitId: "unit",
  productionSiteIdentityId: "site",
} as const;

/**
 * MAN-41, MAN-42: what still blocks sending, by section and field. The list comes from the
 * section completeness the server reports (`completeness.missing`) or from its `profile_incomplete`
 * answer; the server still decides at submit time (GEN-08).
 */
export function MissingBySection({
  items,
  onNavigate,
  extraKinds = [],
  extra,
}: {
  items: readonly MissingItem[];
  onNavigate?: () => void;
  extraKinds?: readonly SectionKind[];
  extra?: (kind: SectionKind) => ReactNode;
}) {
  const editor = useTranslations("profileEditor");
  const t = useTranslations("profileSubmission");
  const products = useTranslations("profileProducts");
  const base = useMissingLabelFor();
  const format = useFormat();
  const locale = useLocale() as "en" | "ru" | "kk";
  const wants = (kind: "documents" | "certificates") =>
    items.some((item) => item.kind === kind && /^requiredTypes\.\d+$/.test(item.path));
  const documentTypes = useCurrentRequirements("documents", wants("documents"));
  const certificateTypes = useCurrentRequirements("certificates", wants("certificates"));
  const label = (item: MissingItem) => {
    const [list, index, field] = item.path.split(".");
    if (item.code === "contacts_too_few") return t("missing.contactsTooFew");
    if (item.code === "focal_point_required") return t("missing.focalPoint");
    if (item.code === "site_required") return t("missing.site");
    if (item.code === "product_required") return t("missing.product");
    if (item.kind === "products" && list === "products" && /^\d+$/.test(index ?? "")) {
      const number = products("number", { number: format.number(Number(index) + 1) });
      if (item.code === "duplicate_product") return `${number} — ${t("missing.duplicateProduct")}`;
      const key = PRODUCT_FIELDS[field as keyof typeof PRODUCT_FIELDS];
      if (key) return `${number} — ${products(key)}`;
    }
    if ((item.kind === "documents" || item.kind === "certificates") && list === "requiredTypes") {
      if (/^\d+$/.test(index ?? "")) {
        const types = (item.kind === "documents" ? documentTypes : certificateTypes).data?.requiredTypes;
        const type = types?.[Number(index)];
        if (type)
          return t(item.kind === "documents" ? "missing.document" : "missing.certificate", {
            name: entryDisplayName(type.names, locale, type.code),
          });
      } else if (/_unavailable$|^requirements_snapshot_missing$/.test(item.code)) return t("missing.requirementUnavailable");
    }
    return base(item.kind, item.path);
  };
  const kinds = SECTION_KINDS.filter(
    (kind) => extraKinds.includes(kind) || items.some((item) => item.kind === kind),
  );
  return (
    <ul className="profile-missing-list" aria-label={t("missingTitle")}>
      {kinds.map((kind) => {
        const fields = Array.from(new Map(items.filter(item => item.kind === kind).map(item => [item.path, item])).values());
        return (
          <li key={kind}>
            <div className="profile-missing-heading">
              <Link to={sectionPath(kind)} state={{ beginEdit: true }} onClick={onNavigate}>
                {editor(`sections.${kind}`)}
              </Link>
              {fields.length > 0 && <Badge label={format.number(fields.length)} />}
            </div>
            {fields.length > 0 && (
              <ul className="profile-missing-fields">
                {fields.map((item) => (
                  <li key={item.path} className="break-words">
                    {label(item)}
                  </li>
                ))}
              </ul>
            )}
            {extra?.(kind)}
            <Link className={buttonClass({ small: true, primary: kinds.length === 1 })} to={sectionPath(kind)} state={{ beginEdit: true }} onClick={onNavigate}
              aria-label={`${t("goToFields")}: ${editor(`sections.${kind}`)}`}>
              {t("goToFields")}<Icon name="arrow-right" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
