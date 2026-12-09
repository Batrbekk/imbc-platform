// Ячейки строки каталога (OP-02): разметка функции `catalogueTable` и `catalogueCard` прототипа над строкой выдачи (OPR-06).
import {
  can,
  type CatalogProductSummary,
  entryDisplayName,
  type Locale,
  type Role,
} from "@imbc/contracts";
import { use, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { useProfileRequest } from "@/features/portal-inquiries/profile-request-context";
import { Badge } from "@/portal/ui/badge";
import { buttonClass } from "@/portal/ui/button";
import { CopyValue } from "@/portal/ui/copy-value";
import { linkClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { CompanyLogo } from "@/portal/ui/logo";
import { MobileRowCard } from "@/portal/ui/mobile-cards";
import { RowMenu, type RowMenuItem } from "@/portal/ui/row-menu";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import { TierChangePanel } from "@/features/profile-tier/tier-change-panel";

import type { CatalogueLabels } from "./catalogue-labels";
import { CatalogueMenuExtras, type CatalogueRow } from "./catalogue-menu-context";
import { FreshnessStatusBadge } from "./freshness-badge";
import { LegalFormText } from "./legal-form";

const summaryOf = (row: CatalogueRow): CatalogProductSummary | undefined =>
  (row as { productSummary?: CatalogProductSummary }).productSummary;

const TD = "py-3.5 px-3.5"; // F.td

/** `missing()` прототипа. */
export function Missing() {
  return <span className="catalogue-missing text-xs font-normal text-slate-400">—</span>;
}

const profilePath = (row: CatalogueRow, tab?: "products" | "docs") =>
  `/companies/${row.profileId}${tab ? `?tab=${tab}` : ""}`;

/** Публичная строка всегда проверена; у внутренней признак — дата проверки (OPR-06). */
const isVerified = (row: CatalogueRow) => row.view !== "internal" || row.verifiedAt !== null;

const normalize = (value: string) => value.toLocaleLowerCase().replace(/\s+/g, " ").replace(/[.,;:!?]+$/g, "").trim();

/** Вид товара и название первой позиции из сводки (`catalogueProductSummary`/`catalogueProductSubtitle`). */
function useProductLine(row: CatalogueRow) {
  const locale = useLocale() as Locale;
  const first = summaryOf(row)?.first ?? null;
  const type = first?.commodityType ? entryDisplayName(first.commodityType.names, locale, first.commodityType.code) : "";
  const name = first ? ((locale === "en" ? first.nameEn || first.nameRu : first.nameRu || first.nameEn) ?? "") : "";
  const match=row.tier3Match;
  return { qualifying:match&&(locale==="en"?match.nameEn||match.nameRu:match.nameRu||match.nameEn), type, subtitle: name && normalize(name) !== normalize(type) ? name : "", count: summaryOf(row)?.count ?? 0 };
}

export function FreshnessBadge({ row }: { row: CatalogueRow }) {
  return row.updateStatus ? <FreshnessStatusBadge status={row.updateStatus} /> : null;
}

function PublicationBadge({ row, role }: { row: CatalogueRow; role: Role }) {
  const t = useTranslations("adminRegistry");
  if (role !== "administrator") return null;
  const published = "published" in row ? row.published : row.view === "public";
  // ADM-03, прототип `#admin/catalog`: у опубликованной компании своей плашки нет; помечается только неопубликованная.
  if (published) return null;
  return <Badge label={t("unpublished")} tone="neutral" />;
}

/** Desktop `catalogueCards`: the reference shows a large company logo when the row has no preview image. */
export function CatalogueGridCard({ row, search, labels, role }: { row: CatalogueRow; search: string; labels: CatalogueLabels; role: Role }) {
  const t = useTranslations("portal.catalogue");
  const action = useTranslations("portal.ui.rowActions");
  const { number } = usePortalFormat();
  const product = useProductLine(row);
  const {date}=usePortalFormat();
  const codes = row.regions?.length ? row.regions : row.region ? [row.region] : [];
  const link = { to: profilePath(row), state: { from: search } };
  return (
    <article className="imbc-card overflow-hidden hover:shadow-cardHover transition-all flex flex-col">
      <div className="relative h-44 flex items-center justify-center border-b border-slate-100 bg-slate-50">
        <CompanyLogo name={row.nameRu} large />
      </div>
      <div className="p-5 space-y-3 flex flex-col flex-1">
        <div>
          <Link {...link} className={`${linkClass} text-left`} data-fa="company-open" data-fv={`${row.profileId}|about`}>{row.nameRu}</Link>
          {row.legalForm ? <div className="text-xs text-slate-500 mt-0.5"><LegalFormText code={row.legalForm} /></div> : null}
          <NameUnconfirmed row={row} />
          <div className="mt-1"><CopyValue value={row.bin} copyLabel={t("copyBin")} /></div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {isVerified(row) ? <Badge label={t("verified")} tone="success" /> : null}
          {row.tier ? <Badge label={t(`tier.${row.tier}`)} tone="info" /> : null}
          <FreshnessBadge row={row} />
          <PublicationBadge row={row} role={role} />
        </div>
        <div className="flex items-center gap-1.5 text-xs text-slate-500">
          <Icon name="map-pin" />{codes.map(labels.region).filter(Boolean).join(", ") || <Missing />}
        </div>
        <div className="text-[13px] text-slate-800">
          {product.type || <Missing />}
          {role==="operator" && <div className="text-xs text-slate-600">{t("hsCode")}: {row.mainTnved||"—"}<br/>{t("verificationDate")}: {row.verifiedAt?date(row.verifiedAt):"—"}{product.qualifying&&<div>{t("qualifyingProduct")}: {product.qualifying}</div>}</div>}
          {product.count > 1 ? <div className="text-xs text-slate-500 mt-1">{t("view.items", { count: number(product.count) })}</div> : null}
        </div>
        <div className="pt-2 mt-auto">
          <Link {...link} className={buttonClass()} data-fa="company-open" data-fv={row.profileId}>
            <span>{action("profile")}</span><Icon name="arrow-right" />
          </Link>
        </div>
      </div>
    </article>
  );
}

export function RegionText({ row, labels }: { row: CatalogueRow; labels: CatalogueLabels }) {
  const codes = row.regions?.length ? row.regions : row.region ? [row.region] : [];
  return (codes[0] && labels.region(codes[0])) || <Missing />;
}

/** Содержимое ячейки «Регион»: первый регион и «Ещё регионов: N» (в карточке телефона — всё содержимое ячейки). */
function RegionCellContent({ row, labels }: { row: CatalogueRow; labels: CatalogueLabels }) {
  const t = useTranslations("portal.catalogue");
  const { number } = usePortalFormat();
  const count = row.regions?.length ? row.regions.length : row.region ? 1 : 0;
  return (
    <>
      <RegionText row={row} labels={labels} />
      {count > 1 ? <div className="text-xs text-slate-500 mt-0.5">{t("moreRegions", { count: number(count - 1) })}</div> : null}
    </>
  );
}

/**
 * Меню строки: «Открыть профиль»; у оператора на компьютере — «Запросить данные»; у эксперта IMBC на компьютере —
 * «Провести Due Diligence» и «Изменить Tier» (прототип `sme.js companyMenuItems`, на телефоне этих пунктов нет).
 * GEN-08: права проверяет сервер, меню только прячет недоступное.
 */
export function CompanyRowMenu({ row, search, role, small }: { row: CatalogueRow; search: string; role: Role; small: boolean }) {
  const t = useTranslations("portal.ui.rowActions");
  const sme = useTranslations("smeTier");
  const navigate = useNavigate();
  const request = useProfileRequest();
  const extras = use(CatalogueMenuExtras);
  const [tierOpen, setTierOpen] = useState(false);
  const items: RowMenuItem[] = [
    {
      id: "company-open",
      label: t("profile"),
      icon: "identification-card",
      onSelect: () => void navigate(profilePath(row), { state: { from: search } }),
    },
  ];
  if (role === "operator" && request && !small)
    items.push({
      id: "profile-request",
      label: t("requestData"),
      icon: "chat-circle-text",
      // Прототип (`shared-views.js`, `requestData` строки каталога): раздел не предвыбран — «Выберите раздел».
      onSelect: () => request(row.profileId),
    });
  if (extras) items.push(...extras(row, small));
  const expert = role === "expert" && !small;
  if (expert && can(role, "external_checks.run") !== null)
    items.push({
      id: "sme-dd",
      label: sme("ddAction"),
      icon: "shield-check",
      // Компания выбирается в панели «Запросить проверку» журнала DD (в адрес не попадает).
      onSelect: () =>
        void navigate("/imbc/due-diligence?new=1", {
          state: { from: `/catalog${search}`, ddCompany: { profileId: row.profileId, bin: row.bin, name: row.nameRu, legalForm: row.legalForm ?? null } },
        }),
    });
  // Решение владельца 30.11.2026: Tier выбирает эксперт; у неопубликованного профиля уровня ещё нет.
  const published = row.view !== "internal" || row.profileStatus === "verified";
  if (expert && can(role, "tier.edit", "c_imbc") !== null)
    items.push({
      id: "sme-status",
      label: sme("title"),
      icon: "sliders-horizontal",
      ...(published ? {} : { disabledReason: sme("notVerified") }),
      onSelect: () => setTierOpen(true),
    });
  return (
    <>
      <RowMenu fa="company-menu" fv={row.profileId} name={row.nameRu} items={items} />
      <TierChangePanel
        open={tierOpen}
        profileId={row.profileId}
        companyName={row.nameRu}
        current={row.tier ?? null}
        surveyed={row.siteSurveyed}
        onClose={() => setTierOpen(false)}
      />
    </>
  );
}

/** Ячейки строки таблицы: `<tr>` целиком. */
export function CatalogueRowCells({
  row,
  search,
  labels,
  role,
  small,
}: {
  row: CatalogueRow;
  search: string;
  labels: CatalogueLabels;
  role: Role;
  small: boolean;
}) {
  const t = useTranslations("portal.catalogue");
  const pending = useTranslations("catalog");
  const { date, number } = usePortalFormat();
  const line = useProductLine(row);
  const verified = isVerified(row);
  const tier = row.tier ? t(`tier.${row.tier}`) : "";
  const certificates = row.certificateTypes.map(labels.certificate).join(", ");
  return (
    <tr className="hover:bg-slate-50/90 transition-colors">
      <td className="py-3.5 px-4">
        <div className="flex items-center gap-3">
          <CompanyLogo name={row.nameRu} />
          <div>
            {/* Строка открывает страницу компании; «Назад» на ней вернёт эти фильтры (OPR-06). */}
            <Link
              to={profilePath(row)}
              state={{ from: search }}
              className={`${linkClass} text-left`}
              data-fa="company-open"
              data-fv={`${row.profileId}|about`}
            >
              {row.nameRu}
            </Link>
            {/* OPR-06, правило 06.12.2026: в строке прототипа одно название (`companyLink`), без английского. */}
            <NameUnconfirmed row={row} />
            {role === "administrator" && <div className="mt-1"><PublicationBadge row={row} role={role} /></div>}
            <div className="mt-1">
              <CopyValue value={row.bin} copyLabel={t("copyBin")} />
            </div>
          </div>
        </div>
      </td>
      {role !== "operator" && role !== "observer" && <td className={`${TD} catalogue-legal-form text-slate-700`}>
        {row.legalForm ? <LegalFormText code={row.legalForm} /> : <Missing />}
      </td>}
      <td className={`${TD} text-slate-800`}>
        <RegionCellContent row={row} labels={labels} />
      </td>
      {/* OP-02, решение владельца 06.12.2026: ячейка прототипа — вид товара, первая позиция и «Ещё позиций: N»; группа и
          ТН ВЭД — в профиле компании и в выгрузке (OPR-06), строки «Группа · ТН ВЭД» в прототипе нет. */}
      <td className={TD}>
        <div className="font-medium text-slate-900">{line.type || <Missing />}</div>
        {role==="operator" && <div className="text-xs text-slate-500">{t("hsCode")}: {row.mainTnved||"—"}</div>}
        {line.subtitle ? (
          <div className="catalogue-product-description text-xs text-slate-500 mt-0.5 leading-snug" title={line.subtitle}>
            {line.subtitle}
          </div>
        ) : null}
        {line.count > 1 ? (
          <Link
            to={profilePath(row, "products")}
            state={{ from: search }}
            className={`${linkClass} text-xs mt-1 inline-block`}
            data-fa="company-open"
            data-fv={`${row.profileId}|products`}
          >
            {t("moreProducts", { count: number(line.count - 1) })}
          </Link>
        ) : null}
      </td>
      <td className={`${TD} catalogue-verification`}>
        <div className="catalogue-verification-badges">
          {verified ? <Badge label={t("verified")} tone="success" /> : null}
          {tier ? <Badge label={tier} tone="info" /> : null}
        </div>
        {role==="operator" && <div className="catalogue-verification-detail">{t("verificationDate")}: {row.verifiedAt?date(row.verifiedAt):"—"}{line.qualifying&&<div>{t("qualifyingProduct")}: {line.qualifying}</div>}</div>}
        {row.siteSurveyed === true ? (
          <div className="catalogue-verification-detail">{t("surveyed")}</div>
        ) : !verified && !tier ? (
          <Missing />
        ) : null}
      </td>
      <td className={TD}>
        {certificates ? (
          <Link
            to={profilePath(row, "docs")}
            state={{ from: search }}
            className={`${linkClass} text-xs text-left`}
            data-fa="company-open"
            data-fv={`${row.profileId}|docs`}
          >
            {certificates}
          </Link>
        ) : (
          <Missing />
        )}
      </td>
      <td className={`${TD} catalogue-freshness`}>
        {row.updateStatus ? <FreshnessBadge row={row} /> : <Missing />}
        {role!=="operator" && row.verifiedAt ? <div className="catalogue-update-date">{t("updated", { date: date(row.verifiedAt) })}</div> : null}
        {row.pendingChanges ? <div className="catalogue-update-date">{pending("pending")}</div> : null}
      </td>
      <td className="row-actions-cell">
        <CompanyRowMenu row={row} search={search} role={role} small={small} />
      </td>
    </tr>
  );
}

/** Карточка телефона — `catalogueCard` (js/mobile-cards.js): поля «БИН», «Регион», «Продукция» (первая строка ячейки). */
export function CatalogueCard({
  row,
  search,
  labels,
  role,
}: {
  row: CatalogueRow;
  search: string;
  labels: CatalogueLabels;
  role: Role;
}) {
  const t = useTranslations("portal.catalogue");
  const columns = useTranslations("catalog.columns"),{date}=usePortalFormat();
  const line = useProductLine(row);
  return (
    <MobileRowCard
      title={row.nameRu}
      avatar={<CompanyLogo name={row.nameRu} />}
      open={{ to: profilePath(row), state: { from: search }, fa: "company-open", fv: `${row.profileId}|about` }}
      badges={[
        role === "administrator" ? <PublicationBadge key="publication" row={row} role={role} /> : null,
        row.updateStatus ? <FreshnessBadge key="fresh" row={row} /> : null,
        // Второй значок — первый `.badge` ячейки проверки: «Проверен», а у непроверенной внутренней строки — Tier.
        isVerified(row) ? (
          <Badge key="verified" label={t("verified")} tone="success" />
        ) : row.tier ? (
          <Badge key="tier" label={t(`tier.${row.tier}`)} tone="info" />
        ) : null,
      ]}
      menu={<CompanyRowMenu row={row} search={search} role={role} small />}
      fields={[
        // Delta v1.4: форма собственности рядом с названием — первым полем карточки.
        { label: t("columns.legalForm"), value: row.legalForm ? <LegalFormText code={row.legalForm} /> : <Missing /> },
        {
          label: columns("bin"),
          value: (
            <>
              <CopyValue value={row.bin} copyLabel={t("copyBin")} />
              <NameUnconfirmed row={row} />
            </>
          ),
        },
        { label: t("columns.region"), value: <RegionCellContent row={row} labels={labels} /> },
        { label: t("columns.product"), value: line.type || <Missing /> },
        ...(role==="operator"?[...(row.tier?[{label:t("tierLabel"),value:t(`tier.${row.tier}`)}]:[]),{label:t("hsCode"),value:row.mainTnved||"—"},{label:t("verificationDate"),value:row.verifiedAt?date(row.verifiedAt):"—"},...(line.qualifying?[{label:t("qualifyingProduct"),value:line.qualifying}]:[])]:[]),
      ]}
    />
  );
}

/**
 * MAN-06, MAN-09: the catalogue shows the legal name from e-Ondiris or Adata; when neither source has
 * returned one, the projection falls back to the BIN. Say so next to it instead of presenting the BIN
 * as a name. Whether the name typed at registration may stand in is an open question to the analyst.
 */
function nameIsBin(row: Pick<CatalogueRow, "nameRu" | "nameEn" | "bin">) {
  return !!row.bin && row.nameRu === row.bin && (!row.nameEn || row.nameEn === row.bin);
}
function NameUnconfirmed({ row }: { row: Pick<CatalogueRow, "nameRu" | "nameEn" | "bin"> }) {
  const t = useTranslations("portal.catalogue");
  return nameIsBin(row) ? (
    // One short line (the row and the card keep the prototype's height); the full reason is the hint and is read out.
    <div className="text-xs text-amber-700 mt-0.5 truncate" title={t("nameUnconfirmed")} data-name-unconfirmed="">
      <span aria-hidden="true">{t("nameUnconfirmedShort")}</span>
      <span className="sr-only">{t("nameUnconfirmed")}</span>
    </div>
  ) : null;
}
