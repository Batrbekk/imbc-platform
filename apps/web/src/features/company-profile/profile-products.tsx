// «Продукция» (`profileProducts`): таблица с сортировкой, на телефоне — карточки (OPR-09, OPR-10, IMBC-22, NFR-14).
import type { CatalogPublicCompany, CompanyPage, Locale } from "@imbc/contracts";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Missing } from "@/features/catalogue/catalogue-cells";
import { compareLabels, useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { SortGlyph } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { linkClass } from "@/portal/ui/field";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { RowMenu } from "@/portal/ui/row-menu";
import { nextSort, type SortState } from "@/portal/ui/table-layout";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { ClarifySection } from "./profile-header";
import { ProfileProductDetails } from "./profile-product-details";
import { type ProductRow, productRows, type ProfileRights, type ProfileView, TIER_3 } from "./profile-data";

const FIELDS = ["name", "category", "capacity"] as const;
const TD = "py-3.5 px-3.5"; // F.td

export function ProfileProducts({
  company,
  view,
  rights,
}: {
  company: CompanyPage | CatalogPublicCompany;
  view: ProfileView;
  rights: ProfileRights;
}) {
  const t = useTranslations("portal.company");
  const ui = useTranslations("portal.ui");
  const catalogue = useTranslations("portal.catalogue");
  const agar = useTranslations("agarCdp");
  const locale = useLocale() as Locale;
  const format = useFormat();
  const small = useSmallScreen();
  const [sort, setSort] = useState<SortState>({ id: "name", dir: "asc" });
  const [openId, setOpenId] = useState<string | null>(null);

  const rows = productRows(company, view.verified, rights, locale, format.decimal);
  const compare = compareLabels(locale);
  const sortValue = (row: ProductRow) =>
    sort.id === "category" ? [row.type, row.tnved, row.kpved.join(", ")].join(" ") : sort.id === "capacity" ? (row.capacity ?? "") : (row.name ?? "");
  const direction = sort.dir === "asc" ? 1 : -1;
  const lines = rows.filter((row) => row.kind !== "extra").sort((a, b) => direction * compare(sortValue(a), sortValue(b)) || compare(a.id, b.id));
  const ordered = [...lines, ...rows.filter((row) => row.kind === "extra")];
  const labels: Record<(typeof FIELDS)[number], string> = {
    name: t("kv.productName"),
    category: t("kv.productCategory"),
    capacity: t("capacity"),
  };
  const nameOf = (row: ProductRow) => row.name ?? row.type ?? (row.kind === "extra" ? agar("removedProduct") : null);
  const openable = (row: ProductRow) => row.kind === "line";

  const badges = (row: ProductRow) => [
    row.group ? <Badge key="group" label={catalogue("groupValue", { group: row.group })} tone="info" /> : null,
    row.tier3 ? <Badge key="tier3" label={TIER_3} tone="info" /> : null,
  ];
  const menu = (row: ProductRow, name: string) => (
    <RowMenu
      name={name}
      fa="profile-product-menu"
      fv={row.id}
      items={[{ id: "profile-product-details", label: ui("rowActions.product"), icon: "file-text", onSelect: () => setOpenId(row.id) }]}
    />
  );
  const count = t("productCount", { count: ordered.length, total: format.number(ordered.length) });

  return (
    <div className="profile-card">
      <header className="profile-card-header">
        <div className="profile-section-caption">
          <h2>{t("tab.products")}</h2>
          <span className="text-xs text-slate-500 tabular-nums">{count}</span>
        </div>
        <ClarifySection profileId={company.profileId} section="products" />
      </header>
      {small ? (
        <div className="w-full overflow-x-auto thin-scroll" data-mobile-cards-viewport="">
          <MobileCardList>
            {ordered.length ? (
              ordered.map((row) => {
                const name = nameOf(row) ?? "—";
                return (
                  <MobileRowCard
                    key={row.id}
                    title={name}
                    open={openable(row) ? { onClick: () => setOpenId(row.id), fa: "profile-product-details", fv: row.id } : undefined}
                    badges={badges(row).filter(Boolean)}
                    // B-25: на телефоне карточку открывает нажатие (CaretRight); меню повторяло бы тот же переход.
                    fields={[
                      // Карточка телефона (`mobile-cards.js`): подпись «Категория», коды ТН ВЭД/КПВЭД — в значении.
                      { label: t("kv.productCategoryShort"), value: <Category row={row} /> },
                      { label: labels.capacity, value: row.capacity },
                    ]}
                  />
                );
              })
            ) : (
              <li className="mobile-row-card card">
                <EmptyState icon="package" title={t("productsEmpty")} />
              </li>
            )}
          </MobileCardList>
        </div>
      ) : (
        <div className="overflow-x-auto thin-scroll">
          <table className="profile-product-table w-full border-collapse text-left" style={{ tableLayout: "fixed" }}>
            <colgroup>
              <col style={{ width: "38%" }} />
              <col style={{ width: "32%" }} />
              <col style={{ width: "18%" }} />
              <col style={{ width: "12%" }} />
            </colgroup>
            <thead>
              <tr className="border-b border-border bg-slate-50/80 text-xs text-slate-500">
                {FIELDS.map((key) => {
                  const active = sort.id === key;
                  return (
                    <th key={key} className={`${TD} font-medium`} scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                      <button
                        type="button"
                        className="sort-header-button"
                        data-sort-active={active}
                        title={labels[key]}
                        aria-label={ui("sortByColumn", { name: labels[key] })}
                        data-fa="profile-product-sort"
                        data-fv={key}
                        onClick={() => setSort(nextSort(sort, key))}
                      >
                        <span>{labels[key]}</span>
                        <SortGlyph direction={active ? sort.dir : null} />
                      </button>
                    </th>
                  );
                })}
                <th scope="col" className="row-actions-cell">
                  {ui("rowActions.heading")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {ordered.length ? (
                ordered.map((row) => {
                  const name = nameOf(row);
                  return (
                    <tr key={row.id} className="hover:bg-slate-50/90 transition-colors">
                      <td className={TD}>
                        {name && openable(row) ? (
                          <button
                            type="button"
                            className={`profile-product-description ${linkClass} text-left`}
                            title={name}
                            data-fa="profile-product-details"
                            data-fv={row.id}
                            onClick={() => setOpenId(row.id)}
                          >
                            {name}
                          </button>
                        ) : name ? (
                          <span className="profile-product-description text-left" title={name}>{name}</span>
                        ) : (
                          <Missing />
                        )}
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">{badges(row)}</div>
                      </td>
                      <td className={TD}>
                        <Category row={row} />
                      </td>
                      <td className={`${TD} tabular-nums`}>{row.capacity ?? <Missing />}</td>
                      <td className="row-actions-cell">{openable(row) && name ? menu(row, name) : null}</td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={4}>
                    <EmptyState icon="package" title={t("productsEmpty")} />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {openId ? (
        <ProfileProductDetails
          row={ordered.find((row) => row.id === openId)}
          view={view}
          profileId={company.profileId}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </div>
  );
}

function Category({ row }: { row: ProductRow }) {
  const t = useTranslations("portal.company");
  if (row.kind === "extra") return <Missing />;
  return (
    <>
      <div className="font-medium text-slate-800">{row.type ?? <Missing />}</div>
      <div className="mt-1 text-xs text-slate-500 tabular-nums">{t("kv.tnvedLine", { code: row.tnved ?? "—" })}</div>
      <div className="mt-0.5 text-xs text-slate-500 tabular-nums">{t("kv.kpvedLine", { code: row.kpved.join(", ") || "—" })}</div>
    </>
  );
}
