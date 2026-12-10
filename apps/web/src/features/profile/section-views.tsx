import { Missing } from "@/features/catalogue/catalogue-cells";
import { ReviewItemSlot, ReviewItemSlots } from "./review-item-slot";
import { useAnnualCapacityLabel } from "./annual-capacity";
/**
 * MFR-02, режим просмотра разделов профиля (PP:267 `scalarForm`, ветка `!editable()`; PP:391 `rowList`;
 * PP:458 `general`, PP:508 `staffBody`, PP:515 `certs`, PP:528 `docs`, PP:538 `productBody`, PP:545 `production`).
 * В прототипе просмотр — это те же карточки раздела без полей ввода: значения через `F.property`, списки — таблица
 * с меню «⋯» (на телефоне — карточки строк), файлы — строка `.mfr-file` с кнопкой «Просмотреть».
 * Форма правки остаётся прежней и показывается только в режиме правки (MAN-45).
 */
import {
  COMPANY_ISO_CODES,
  entryDisplayName,
  PRODUCTION_GALLERY_LIMIT,
  productionPhotoCategories,
  type CertificatesRead,
  type ContactsRead,
  type DocumentsRead,
  type MainInformationRead,
  type PersonnelRead,
  type ProductionRead,
  type ProductsRead,
  type ProfileFile,
} from "@imbc/contracts";
import { useContext, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { DataTable } from "@/portal/ui/data-table";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { RowMenu, type RowMenuItem } from "@/portal/ui/row-menu";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { formatPhone } from "@/portal/ui/validate";
import { ProfileFileLine } from "./file-line";
import { DocumentArchive } from "./document-archive";
import { ProfileCard as Card, ProfileNotice as Notice, Note } from "./profile-card";
import { commodityTypeLabel } from "./commodity-label";
import { canDownloadFile } from "./file-capabilities";
import { useProfileChoices } from "./form-data";
import { CompactReviewNotes, ReviewRemarkControls, useFieldRemarkLookup } from "./field-remark-context";
import { ProfileFieldRemark, ProfileReviewNote } from "./review-notes";
import { StaffFilePreview } from "./staff-file-preview";
import { FileThumbnail } from "@/portal/ui/file-viewer";
import { useFileScope } from "./file-scope";
import { ProfileEditModeContext } from "./workspace-state";

type Locale = "en" | "ru" | "kk";
const useView = () => useTranslations("profileView");

/** Просмотр сохранённого файла в панели (`manufacturer-profile-file`, PP:950) — тот же просмотрщик, что в форме. */
function useFileViewer() {
  const [file, setFile] = useState<ProfileFile | null>(null);
  return {
    open: setFile,
    viewer: file ? <StaffFilePreview file={file} onClose={() => setFile(null)} /> : null,
  };
}
function ViewButton({ file, open }: { file: ProfileFile | null | undefined; open: (file: ProfileFile) => void }) {
  const t = useView();
  return canDownloadFile(file) ? <Button small icon="eye" label={t("view")} onClick={() => open(file)} /> : null;
}

/** Колонки строк: таблица `F.table` на компьютере, `mobile-row-card` на телефоне (PP:394 `rowListBody`). */
type Column<Row> = { id: string; header: string; cell: (row: Row) => ReactNode; strong?: boolean };
function Rows<Row>({
  group,
  rows,
  rowKey,
  title,
  columns,
  mobileTitleCell = false,
  widths,
  menu,
  empty,
}: {
  group: string;
  rows: Row[];
  rowKey: (row: Row) => string;
  title: (row: Row) => string;
  columns: Column<Row>[];
  mobileTitleCell?: boolean;
  widths?: number[];
  menu?: (row: Row) => RowMenuItem[];
  empty: string;
}) {
  const mobile = useSmallScreen();
  if (!rows.length) return <Note>{empty}</Note>;
  if (mobile)
    return (
      <ul className="grid gap-2.5" data-manufacturer-mobile-cards={group}>
        {rows.map((row) => {
          const items = menu?.(row) ?? [];
          return (
            <li key={rowKey(row)} className="mobile-row-card card" data-manufacturer-profile-row={rowKey(row)}>
              <header className="mobile-card-header">
                <h3 className="mobile-card-heading">{mobileTitleCell ? columns[0]?.cell(row) : title(row)}</h3>
                {items.length ? <RowMenu name={title(row)} items={items} fa="manufacturer-profile-row-menu" fv={rowKey(row)} /> : null}
              </header>
              <dl className="mobile-card-fields">
                {columns.slice(1).map((column) => (
                  <div key={column.id} className="mobile-card-field">
                    <dt className="mobile-card-label">{column.header}</dt>
                    <dd className="mobile-card-value">{column.cell(row)}</dd>
                  </div>
                ))}
              </dl>
            </li>
          );
        })}
      </ul>
    );
  return (
    <div data-review-group={group}>
      <DataTable
        rows={rows}
        rowKey={rowKey}
        columnWidths={widths}
        // P2-22: DataTable gives `className` to the header cell too; the emphasis of the first column stays in the
        // body cell, so every <th> keeps one style and alignment.
        columns={columns.map((column, index) => ({
          id: column.id,
          header: column.header,
          cell: index === 0 || column.strong
            ? (row: Row) => <span className="font-medium text-slate-900">{column.cell(row)}</span>
            : column.cell,
          className: "break-words",
        }))}
        rowActions={
          menu
            ? (row) => {
                const items = menu(row);
                return items.length ? (
                  <RowMenu name={title(row)} items={items} fa="manufacturer-profile-row-menu" fv={rowKey(row)} />
                ) : null;
              }
            : undefined
        }
        empty={null}
      />
    </div>
  );
}

/** «Просмотреть» строки: панель со свойствами (`manufacturer-profile-details`, PP:1077). */
function useDetails() {
  const [details, setDetails] = useState<{ title: string; pairs: [string, ReactNode][] } | null>(null);
  const ui = useTranslations("portal.ui");
  return {
    show: (title: string, pairs: [string, ReactNode][]) => setDetails({ title, pairs }),
    panel: details ? (
      <Panel
        open
        title={details.title}
        icon="list-bullets"
        kind="manufacturer-profile-detail"
        onClose={() => setDetails(null)}
        footer={<Button label={ui("close")} data-fa="close-panel" />}
      >
        <div className="mfr-legal-grid">
          {details.pairs.map(([label, value]) => (
            <Property key={label} label={label}>
              {value}
            </Property>
          ))}
        </div>
      </Panel>
    ) : null,
  };
}

const today = () => new Date().toISOString().slice(0, 10);
/** `expiry(item)` (PP:334): просрочен или истекает в ближайшие 45 дней. */
function expiry(expiresOn: string | null): "expired" | "expiring" | null {
  if (!expiresOn) return null;
  const now = today();
  if (expiresOn < now) return "expired";
  return (Date.parse(expiresOn) - Date.parse(now)) / 86400000 <= 45 ? "expiring" : null;
}

/** A saved field remark stays attached to its own value in the review. */
function ReviewableProperty({ path, label, children }: { path: string; label: string; children: ReactNode }) {
  const compact = useContext(CompactReviewNotes);
  const note = <ProfileFieldRemark path={path} />;
  return <div className={compact ? "review-property" : undefined}>
    <Property label={label} suffix={compact ? note : undefined}>{children}</Property>
    {!compact && note}
  </div>;
}

/** PP:458 `general`: «Бренд и описание», «Юридические сведения», «Связь и производственные площадки». */
export function MainInformationView({ data }: { data: MainInformationRead }) {
  const t = useView(),
    w = useTranslations("manufacturerProfileWorkspace"),
    mode = useContext(ProfileEditModeContext),
    staff = useFileScope().staff,
    // Проверка анкеты (REV-05, MAN-23): подписи — из сохранённой редакции, без текущего справочника.
    regions = useProfileChoices("region", data.selectedRegions, !staff);
  const value = data.editable;
  const regionName = (id: string | null) => (id && regions.choices.find((choice) => choice.value === id)?.label) || "";
  const logo = data.logo && value.logoFileId === data.logo.fileId && canDownloadFile(data.logo) &&
    ["image/png", "image/jpeg"].includes(data.logo.mediaType ?? "") ? data.logo : null;
  const text = (value: string | null | undefined) => (value ? <span className="break-words">{value}</span> : null);
  const sites = value.sites.map((site, index) => ({ site, index }));
  const canEditSites = Boolean(mode?.canBegin && !mode.editing);
  return (
    <div className="mfr-stack" data-profile-view="main_information">
      <Card title={w("brand")}>
        {logo ? (
          <div className="mfr-brand">
            <img className="mfr-logo" alt={w("logo")} src={`/api/v1/files/${logo.fileId}/content?version=${logo.versionNumber}`} />
          </div>
        ) : null}
        <ReviewItemSlot file={data.logo} />
        <ReviewableProperty label={t("description")} path="description">
          {value.description ? <span className="whitespace-pre-wrap">{value.description}</span> : null}
        </ReviewableProperty>
      </Card>
      <LegalDetailsCard data={data} />
      <Card title={w("connection")}>
        <div className="mfr-field-grid">
          <ReviewableProperty label={t("website")} path="website">{text(value.website)}</ReviewableProperty>
          <ReviewableProperty label={t("companyPhone")} path="companyPhone">
            {value.companyPhone ? <span className="tabular-nums">{formatPhone(value.companyPhone)}</span> : null}
          </ReviewableProperty>
          <ReviewableProperty label={t("companyEmail")} path="contactEmail">{text(value.contactEmail)}</ReviewableProperty>
          {/* Решение владельца 03.12.2026 (REV-05): Специалист IMBC в проверке анкеты видит адрес входа производителя рядом
              с контактами компании, только для чтения. Сервер отдаёт его лишь в проекции проверки, роли SME. */}
          {staff ? (
            <div data-review-login-email="">
              <Property label={t("loginEmail")}>
                {data.loginEmail ? (
                  <>
                    {text(data.loginEmail)}
                    <Note>{t("loginHint")}</Note>
                  </>
                ) : null}
              </Property>
            </div>
          ) : null}
        </div>
        <div className="mfr-subheader">
          <div>
            <h4>{t("sites")}</h4>
            <Note>{t("sitesHint")}</Note>
          </div>
        </div>
        <Rows
          group="sites"
          rows={sites}
          rowKey={({ site, index }) => site.identityId ?? String(index)}
          title={({ site }) => regionName(site.regionId) || site.address || ""}
          widths={canEditSites ? [33, 53, 14] : [36, 64]}
          columns={[
            { id: "region", header: t("region"), cell: ({ site }) => regionName(site.regionId) || null },
            {
              id: "address",
              header: t("siteAddress"),
              cell: ({ site }) => [site.city, site.address].filter(Boolean).join(", ") || null,
            },
          ]}
          // PP:1083: у опубликованного профиля «Изменить» площадку начинает общий режим правки (beginEdit).
          menu={canEditSites ? () => [{ id: "manufacturer-profile-edit-row", icon: "pencil-simple", label: t("edit"), onSelect: () => mode?.setEditing(true) }] : undefined}
          empty={t("emptySites")}
        />
        <ProfileFieldRemark path="sites" />
      </Card>
    </div>
  );
}

/** «Юридические сведения» (PP:458): сведения Adata в сетке подписей; общая для просмотра и правки. */
export function LegalDetailsCard({ data }: { data: MainInformationRead }) {
  const t = useView(),
    e = useTranslations("profileEditor"),
    format = useFormat(),
    // Специалист IMBC в проверке анкеты (REV-05) видит адрес входа не здесь, а в карточке «Связь» рядом с контактами.
    staff = useFileScope().staff;
  const legal = data.legalInformation;
  // Источник Adata: в прототипе плашка без пояснения; пояснение остаётся, только когда сведения не получены.
  const source =
    data.source.provenance === "migration"
      ? e("sourceMigration")
      : data.source.state === "waiting"
        ? e("sourceWaiting")
        : data.source.state === "received"
          ? null
          : e("sourceUnavailable");
  const known = data.source.state === "received" || data.source.provenance === "migration";
  const property = (label: string, value: ReactNode) => value || known ? <Property label={label}>{value || <Missing />}</Property> : null;
  const text = (value: string | null | undefined) => (value ? <span className="break-words">{value}</span> : null);
  return (
    <Card title={t("legal")}>
        <Notice title={t("adataHint")} text={source} />
        <div className="mfr-legal-grid">
          <Property label={t("bin")}>{text(data.bin)}</Property>
          {property(t("legalName"), legal.legalName && <span translate="no">{legal.legalName}</span>)}
          {property(t("legalForm"), text(legal.legalForm))}
          {property(t("leader"), text(legal.directorFullName))}
          {property(t("registeredOn"), legal.stateRegisteredOn && format.dateNumeric(legal.stateRegisteredOn))}
          {property(t("legalAddress"), text(legal.legalAddress))}
          {(known || legal.oked.length > 0) && <Property label={t("oked")}>
            {legal.oked.length
              ? legal.oked.map((entry) => (
                  <span key={entry.code} className="block">
                    <span className="tabular-nums">{entry.code}</span>
                    {entry.name ? ` — ${entry.name}` : ""}
                  </span>
                ))
              : null}
          </Property>}
          {(known || legal.founders.length > 0) && <Property label={t("founders")}>
            {legal.founders.length ? (
              <>
                {legal.founders.map((name, index) => (
                  <span key={index}>
                    {index ? ", " : ""}
                    <span>{name}</span>
                  </span>
                ))}
                <br />
              </>
            ) : <Missing />}
            <Note>{t("foundersHint")}</Note>
          </Property>}
          {staff ? null : (
            <Property label={t("loginEmail")}>
              {data.loginEmail}
              <Note>{t("loginHint")}</Note>
            </Property>
          )}
          {/* Название на английском из Adata (MAN-07) в прототипе не показано; остаётся последним, когда оно есть. */}
          {legal.alternativeName ? (
            <Property label={t("englishName")}>
              <span translate="no">{legal.alternativeName}</span>
            </Property>
          ) : null}
        </div>
      </Card>
  );
}

/** PP:547 `contacts`: таблица контактов с меню «Просмотреть». */
export function ContactsView({ data, selectedRoles, review = false }: { data: ContactsRead; review?: boolean; selectedRoles?: MainInformationRead["selectedRegions"] }) {
  const t = useView(),
    e = useTranslations("profileEditor"),
    // Проверка анкеты (REV-05) передаёт роли, сохранённые с редакцией: снятая со справочника роль всё равно подписана.
    roles = useProfileChoices("contact_role", selectedRoles, !useFileScope().staff),
    details = useDetails();
  const role = (id: string | null) => (id && roles.choices.find((choice) => choice.value === id)?.label) || null;
  const rows = data.contacts.map((contact, index) => ({ contact, index }));
  const controls = useContext(ReviewRemarkControls), notes = useFieldRemarkLookup(), r = useTranslations("smeReview");
  const hasMarkedField = review && Array.from(notes?.keys() ?? []).some(path => path.startsWith("contacts."));
  type Contact = (typeof rows)[number];
  const cell = ({ index }: Contact, field: keyof Contact["contact"], value: ReactNode, extra?: ReactNode) => {
    const marks = <><ProfileFieldRemark path={`contacts.${index}.${field}`} compact={review} quickAdd={review} />{extra}</>;
    return review ? <span className="review-contact-cell"><span className="review-contact-value">{value}</span>
      <span className="review-contact-cell-actions">{marks}</span></span> : <>{value}{marks}</>;
  };
  const columns: Column<Contact>[] = [
    { id: "contactName", header: t("contactName"), cell: row => cell(row, "fullName", row.contact.fullName) },
    { id: "category", header: t("role"), cell: row => cell(row, "roleId", <>{role(row.contact.roleId)}
      {row.contact.isFocalPoint && <span className="block"><Badge tone="info" label={t("focal")} /></span>}</>,
      <ProfileFieldRemark compact={review} path={`contacts.${row.index}.isFocalPoint`} />) },
    { id: "role", header: t("position"), cell: row => cell(row, "position", row.contact.position) },
    { id: "email", header: t("email"), cell: row => cell(row, "email", row.contact.email) },
    { id: "phone", header: t("phone"), cell: row => cell(row, "phone", <span className="tabular-nums">{row.contact.phone ? formatPhone(row.contact.phone) : null}</span>) },
  ];
  const content = (
    <>
      <Rows
        group="contacts"
        rows={rows}
        rowKey={({ index }) => String(index)}
        title={({ contact }) => contact.fullName ?? ""}
        mobileTitleCell={review}
        widths={review ? [20, 17, 18, 24, 21] : [21, 15, 17, 21, 16, 10]}
        columns={columns}
        menu={review ? undefined : (row) => [
          {
            id: "manufacturer-profile-details",
            icon: "eye",
            label: t("view"),
            onSelect: () =>
              details.show(row.contact.fullName ?? "", columns.map((column) => [column.header, column.cell(row)])),
          },
        ]}
        empty={t("emptyContacts")}
      />
      <ProfileFieldRemark compact={review} path="contacts" />
      {review && rows.length > 0 && (controls?.add || hasMarkedField) && <p className="review-contact-hint">
        <Icon name="info" /><span>{[controls?.add && r("contactFieldsHint"), hasMarkedField && r("contactNotesHint")].filter(Boolean).join(" ")}</span>
      </p>}
    </>
  );
  return (
    <div className="mfr-stack" data-profile-view="contacts">
      {review ? content : <Card title={e("sections.contacts")} description={t("contactsHint")}>{content}</Card>}
      {details.panel}
    </div>
  );
}

/** PP:508 `staffBody`: численность, граждане РК и файлы оргструктуры и резюме. */
export function PersonnelView({ data }: { data: PersonnelRead }) {
  const t = useView(),
    w = useTranslations("manufacturerProfileWorkspace"),
    format = useFormat(),
    files = useFileViewer();
  const v = data.editable,
    total = data.totalHeadcount;
  const count = (value: number | null | undefined) => (value == null ? null : <span className="tabular-nums">{format.number(value)}</span>);
  const share = data.citizenSharePct ?? null;
  // Доля граждан РК (UPD-08): в прототипе выводится из числа не-граждан; здесь число граждан хранится отдельно.
  const nonCitizens = total !== null && v.citizenCount != null && v.citizenCount <= total ? total - v.citizenCount : null;
  const metric = (id: string, label: string, amount: ReactNode) => (
    <div className="mfr-staff-metric">
      <span>{label}</span>
      <output id={`mfr-profile-${id}`} aria-label={label}>
        {amount}
      </output>
    </div>
  );
  const staffFiles = (group: "chart" | "cvs", list: ProfileFile[], ids: string[], title: string, empty: string) => {
    const rows = ids.map((id) => list.find((file) => file.fileId === id)).filter((file): file is ProfileFile => !!file);
    return (
      <section className="mfr-staff-upload" data-review-group={group} aria-labelledby={`mfr-staff-${group}`}>
        <header>
          <h4 id={`mfr-staff-${group}`}>{title}</h4>
        </header>
        {rows.length
          ? rows.map((file) => (
              <div key={file.fileId} className="mfr-staff-file" data-profile-item={file.fileId}>
                <span className="mfr-file-name">
                  <Icon name="file-text" />
                  <span>{file.originalName}</span>
                </span>
                <div className="mfr-action-row">
                  <ViewButton file={file} open={files.open} />
                </div>
                <ProfileReviewNote kind="file" id={file.fileId} />
                <ReviewItemSlot file={file} />
              </div>
            ))
          : <Note>{empty}</Note>}
      </section>
    );
  };
  return (
    <div className="mfr-stack" data-profile-view="personnel">
      <Card title={t("headcount")}>
        <div className="mfr-staff-grid">
          {(
            [
              ["productionWorkersCount", t("productionStaff")],
              ["engineersCount", t("engineeringStaff")],
              ["managersCount", t("managementStaff")],
            ] as const
          ).map(([path, label]) => (
            <ReviewableProperty key={path} path={path} label={label}>{count(v[path])}</ReviewableProperty>
          ))}
          {metric("total", t("total"), total === null ? "—" : format.number(total))}
        </div>
        <section className="mfr-staff-citizenship">
          <h4>{t("foreignStaff")}</h4>
          <div className="mfr-staff-grid">
            <ReviewableProperty path="citizenCount" label={t("nonCitizens")}>{count(nonCitizens)}</ReviewableProperty>
            {metric(
              "citizen-share",
              t("citizenShare"),
              share === null || total === null || v.citizenCount == null
                ? "—"
                : w("citizenCountSummary", {
                    percent: format.number(share),
                    count: format.number(v.citizenCount),
                    total: format.number(total),
                  }),
            )}
            {/* P1-№6: «Из них нерезиденты» убрано — одно поле не-граждан РК (MAN-18). */}
          </div>
        </section>
      </Card>
      <Card title={t("staffDocs")}>
        <div className="mfr-staff-docs">
          {staffFiles("chart", data.organisationCharts, v.organisationChartIds, t("orgChart"), t("emptyChart"))}
          {staffFiles("cvs", data.cvs, v.cvFileIds, t("cvs"), t("emptyCvs"))}
        </div>
        <ProfileFieldRemark path="organisationChartIds" />
      </Card>
      {files.viewer}
    </div>
  );
}

/** PP:515 `certs`: три обязательных ISO, сертификаты продукции и другие сертификаты. */
export function CertificatesView({ data }: { data: CertificatesRead }) {
  const t = useView(),
    format = useFormat(),
    locale = useLocale() as Locale,
    files = useFileViewer();
  const rows = data.editable.certificates.map((row, index) => ({
    row,
    index,
    record: data.certificates.find((item) => item.identityId === row.identityId),
  }));
  const typeName = (entry: (typeof rows)[number]) =>
    entry.row.customTypeName ||
    (entry.record?.certificateType
      ? entryDisplayName(entry.record.certificateType.names, locale, entry.record.certificateType.code)
      : "");
  const hasFile = (entry: (typeof rows)[number]) => !!entry.row.fileId && entry.record?.file?.fileId === entry.row.fileId;
  const requiredIds = new Set(data.requiredTypes.map((type) => type.id));
  // REV-05: специалист IMBC видит и заявленное отсутствие сертификата, тип которого при подаче не был обязательным.
  const staff = useFileScope().staff;
  const declared = staff
    ? rows.flatMap((entry) => {
        const type = entry.record?.certificateType;
        return entry.row.notHeld && type && !requiredIds.has(type.id) ? [{ id: type.id, code: type.code, names: type.names }] : [];
      })
    : [];
  const required: { id: string; code: string; names: (typeof data.requiredTypes)[number]["names"] }[] = [
    ...data.requiredTypes,
    ...declared.filter((type, index) => declared.findIndex((other) => other.id === type.id) === index),
  ];
  const description = (code: string) => {
    const index = COMPANY_ISO_CODES.findIndex((iso) => iso.toLowerCase() === code.toLowerCase());
    return index < 0 ? undefined : t((["iso9001", "iso14001", "iso45001"] as const)[index]);
  };
  const products = (identityId: string) =>
    (data.productLinks ?? [])
      .filter((link) => link.certificateIdentityId === identityId)
      .map((link) => (locale === "en" ? link.nameEn || link.nameRu : link.nameRu || link.nameEn))
      .filter(Boolean)
      .join(", ");
  const fileList = (list: typeof rows) =>
    list.length ? (
      list.map((entry) => (
        <div key={entry.row.identityId} className="mfr-file" data-profile-item={entry.row.identityId}>
          <span className="mfr-file-icon">
            <Icon name="file-text" />
          </span>
          <div className="min-w-0">
            <b>{[typeName(entry), entry.row.number].filter(Boolean).join(", ")}</b>
            {entry.record?.file?.originalName ? <Note>{entry.record.file.originalName}</Note> : null}
            {products(entry.row.identityId) ? <Note>{products(entry.row.identityId)}</Note> : null}
            <Badge tone="success" label={t(entry.record?.status === "verified" ? "verifiedFile" : "uploaded")} />
            <ProfileReviewNote kind="certificate" id={entry.row.identityId} />
          </div>
          <div className="mfr-action-row">
            <ViewButton file={entry.record?.file} open={files.open} />
          </div>
          <ReviewItemSlot certificateId={entry.row.identityId} file={entry.record?.file} />
        </div>
      ))
    ) : (
      <Note>{t("emptyCertificates")}</Note>
    );
  const others = (group: "product" | "other") =>
    rows.filter((entry) => entry.row.group === group && !requiredIds.has(entry.row.certificateTypeId ?? "") && hasFile(entry));
  return (
    <div className="mfr-stack" data-profile-view="certificates">
      <Notice title={t("isoRequired")} text={t("isoHint")} />
      {required.map((type) => {
        const entry = rows.find((item) => item.row.certificateTypeId === type.id && hasFile(item)),
          absent = rows.find((item) => item.row.certificateTypeId === type.id && item.row.notHeld);
        const name = entryDisplayName(type.names, locale, type.code);
        return (
          <Card
            key={type.id}
            title={name}
            description={description(type.code)}
            action={
              entry ? (
                expiry(entry.row.expiresOn) ? (
                  <Badge tone={expiry(entry.row.expiresOn) === "expired" ? "danger" : "warning"} label={t(expiry(entry.row.expiresOn)!)} />
                ) : (
                  <Badge tone="success" label={t("uploaded")} />
                )
              ) : null
            }
          >
            <div data-review-group={type.code}>
              {entry ? (
                <div className="mfr-file" data-profile-item={entry.row.identityId}>
                  <div>
                    <b>{entry.row.number || name}</b>
                    <Note>
                      {entry.row.expiresOn
                        ? t("validUntil", { date: format.dateNumeric(entry.row.expiresOn) })
                        : t("validUntil", { date: "—" })}
                    </Note>
                    {entry.record?.file?.originalName ? <Note>{entry.record.file.originalName}</Note> : null}
                    <ProfileReviewNote kind="certificate" id={entry.row.identityId} />
                  </div>
                  <div className="mfr-action-row">
                    <ViewButton file={entry.record?.file} open={files.open} />
                  </div>
                </div>
              ) : null}
              {/* В прототипе флажок отсутствия виден и в просмотре, но недоступен. */}
              {COMPANY_ISO_CODES.some((iso) => iso.toLowerCase() === type.code.toLowerCase()) ? (
                <label className="mfr-check">
                  <input type="checkbox" checked={!!absent} disabled readOnly />
                  {t("declareAbsence")}
                </label>
              ) : null}
              <ReviewItemSlot certificateId={(entry ?? absent)?.row.identityId} file={entry?.record?.file} />
            </div>
          </Card>
        );
      })}
      <Card title={t("productCerts")} description={t("productCertHint")}>
        {fileList(others("product"))}
      </Card>
      <Card title={t("otherCerts")} description={t("optional")}>
        {fileList(others("other"))}
      </Card>
      {files.viewer}
    </div>
  );
}

/** PP:528 `docs`: архив, обязательные документы и дополнительные документы. */
export function DocumentsView({ data }: { data: DocumentsRead }) {
  const t = useView(),
    locale = useLocale() as Locale,
    files = useFileViewer();
  const rows = data.editable.documents.map((row) => ({
    row,
    record: data.documents.find((item) => item.identityId === row.identityId),
  }));
  const attached = (entry: (typeof rows)[number]) => !!entry.row.fileId && entry.record?.file?.fileId === entry.row.fileId;
  const archive = rows.flatMap((entry) => (attached(entry) && entry.record?.file ? [entry.record.file] : []));
  const requiredIds = new Set(data.requiredTypes.map((type) => type.id));
  const extra = rows.filter((entry) => !requiredIds.has(entry.row.documentTypeId ?? "") && attached(entry));
  return (
    <div className="mfr-stack" data-profile-view="documents">
      <div className="mfr-document-tools">
        <Note>{t("docsHint")}</Note>
        <DocumentArchive files={archive} label={t("downloadAll")} />
      </div>
      {data.requiredTypes.map((type) => {
        const entry = rows.find((item) => item.row.documentTypeId === type.id && attached(item)) ??
          rows.find((item) => item.row.documentTypeId === type.id);
        const has = !!entry && attached(entry);
        return (
          <Card
            key={type.id}
            title={entryDisplayName(type.names, locale, type.code)}
            action={<Badge tone={has ? "success" : "neutral"} label={t(has ? "uploaded" : "missing")} />}
          >
            <div className="mfr-file" data-profile-item={entry?.row.identityId}>
              <span>{has ? entry.record?.file?.originalName : t("missing")}</span>
              <div className="mfr-action-row">{has ? <ViewButton file={entry.record?.file} open={files.open} /> : null}</div>
              <ReviewItemSlot documentId={entry?.row.identityId} file={entry?.record?.file} />
            </div>
            {entry ? <ProfileReviewNote kind="document" id={entry.row.identityId} /> : null}
          </Card>
        );
      })}
      <Card title={t("extraDocs")} description={t("optional")}>
        {extra.length
          ? extra.map((entry) => (
              <div key={entry.row.identityId} className="mfr-file" data-profile-item={entry.row.identityId}>
                <span className="mfr-file-icon">
                  <Icon name="file-text" />
                </span>
                <div className="min-w-0">
                  <b>
                    {entry.row.customName ||
                      (entry.record?.documentType
                        ? entryDisplayName(entry.record.documentType.names, locale, entry.record.documentType.code)
                        : entry.record?.file?.originalName)}
                  </b>
                  {entry.record?.file?.originalName ? <Note>{entry.record.file.originalName}</Note> : null}
                  <Badge tone="success" label={t(entry.record?.status === "verified" ? "verifiedFile" : "uploaded")} />
                  <ProfileReviewNote kind="document" id={entry.row.identityId} />
                </div>
                <div className="mfr-action-row">
                  <ViewButton file={entry.record?.file} open={files.open} />
                </div>
                <ReviewItemSlot documentId={entry.row.identityId} file={entry.record?.file} />
              </div>
            ))
          : <Note>{t("emptyDocuments")}</Note>}
      </Card>
      {files.viewer}
    </div>
  );
}

/** PP:538 `productBody`: «Из e-Ondiris», «Вручную» и «Выписка e-Ondiris». */
export function ProductsView({ data }: { data: ProductsRead }) {
  const t = useView(),
    format = useFormat(),
    locale = useLocale() as Locale,
    details = useDetails(),
    files = useFileViewer(),
    staff = useFileScope().staff,
    review = useTranslations("profileProducts"),
    yesNo = useTranslations("reviewWorkflow");
  type Line = ProductsRead["lines"][number];
  const name = (line: Line) => (locale === "en" ? line.nameEn || line.nameRu : line.nameRu || line.nameEn) ?? "";
  const siteLabel = (line: Line) => {
    // Без справочника регионов: сохранённый раздел не делает текущих запросов к справочникам (MAN-23).
    const site = (data.relatedChoices?.sites ?? []).find((item) => item.identityId === line.productionSiteIdentityId);
    return site ? [site.city, site.address].filter(Boolean).join(", ") || null : null;
  };
  const annual = useAnnualCapacityLabel();
  const capacity = (line: Line) => {
    const unit = data.selectedReferences.units.find((item) => item.id === line.capacityUnitId);
    if (line.capacityQuantity && unit) {
      const text = entryDisplayName(unit.names, locale, unit.code);
      return `${format.decimal(line.capacityQuantity)} ${line.source === "manual" ? annual(unit.code, text) : text}`;
    }
    return line.capacityText || (line.capacityQuantity ? format.decimal(line.capacityQuantity) : null);
  };
  // Коды с названием из справочника, как в форме: «0000000001 — Задвижки» (MAN-23).
  const coded = (code: string, reference: ProductsRead["selectedReferences"]["tnVed"][number] | undefined) => {
    const name = reference ? entryDisplayName(reference.names, locale, reference.code) : code;
    return name === code ? code : `${code} — ${name}`;
  };
  const tnved = (line: Line) =>
    line.tnVedCode ? coded(line.tnVedCode, data.selectedReferences.tnVed.find((item) => item.id === line.tnVedEntryId)) : null;
  const kpved = (line: Line) =>
    line.kpved
      .map((entry) => coded(entry.code, data.selectedReferences.kpved.find((item) => item.id === entry.entryId)))
      .join(", ") || null;
  const commodity = (line: Line) => {
    const type = data.selectedReferences.commodityTypes.find((item) => item.id === line.commodityTypeId);
    return type ? commodityTypeLabel(type, locale) : null;
  };
  const certificates = (line: Line) =>
    (data.relatedChoices?.productCertificates ?? [])
      .filter((certificate) => line.certificateIdentityIds.includes(certificate.identityId))
      .map((certificate) =>
        [
          certificate.certificateType
            ? entryDisplayName(certificate.certificateType.names, locale, certificate.certificateType.code)
            : certificate.customTypeName,
          certificate.number,
        ].filter(Boolean).join(", "),
      )
      .join("; ") || null;
  const sourceBadge = (line: Line) =>
    line.source === "e_ondiris" ? (
      <span className="mfr-source">
        <Badge tone="info" label={t("registrySource")} />
      </span>
    ) : (
      <Badge label={t("manualSource")} />
    );
  const columns: Column<Line>[] = [
    { id: "itemName", header: t("itemName"), cell: name },
    { id: "siteId", header: t("site"), cell: siteLabel },
    { id: "tnved", header: t("tnved"), cell: (line) => (line.tnVedCode ? <span className="tabular-nums">{line.tnVedCode}</span> : null) },
    { id: "capacityShort", header: t("capacity"), cell: capacity },
  ];
  const menu = (line: Line): RowMenuItem[] => [
    {
      id: "manufacturer-profile-product",
      icon: "eye",
      label: t("view"),
      onSelect: () =>
        details.show(name(line), [
          [t("productName"), line.nameRu],
          [t("productEnglish"), line.nameEn],
          [t("productType"), commodity(line)],
          [t("hsCode"), tnved(line)],
          [t("kpved"), kpved(line)],
          [t("capacityValue"), capacity(line)],
          [t("productSite"), siteLabel(line)],
          [t("localShare"), line.inCountryValueShare ? `${format.decimal(line.inCountryValueShare)}%` : null],
          [t("certificateIds"), certificates(line)],
          [t("note"), line.note],
          [t("source"), sourceBadge(line)],
          // REV-05: специалисту IMBC — сведения реестра позиции в том виде, как их сохранил производитель.
          ...(staff
            ? ([
                [review("registration"), line.unifiedRegisterRegistrationNumber],
                [review("includedOn"), line.unifiedRegisterIncludedOn ? format.date(line.unifiedRegisterIncludedOn) : null],
                [review("registerActive"), line.unifiedRegisterActive === null ? null : yesNo(line.unifiedRegisterActive ? "yes" : "no")],
                [review("enstru"), [line.enstruCode, line.enstruName].filter(Boolean).join(" — ") || null],
              ] as [string, ReactNode][])
            : []),
        ]),
    },
  ];
  const table = (lines: Line[]) => (
    <Rows group="products" rows={lines} rowKey={(line) => line.identityId} title={name} columns={columns}
      widths={[29, 26, 17, 18, 10]} menu={menu} empty={t("emptyProducts")} />
  );
  return (
    <div className="mfr-stack" data-profile-view="products">
      <Card title={t("registrySource")} description={t("productHint")}>
        {table(data.lines.filter((line) => line.source === "e_ondiris"))}
      </Card>
      <Card title={t("manualSource")}>{table(data.lines.filter((line) => line.source !== "e_ondiris"))}</Card>
      <Card title={t("extract")} description={t("extractHint")}>
        {data.extract ? (
          <div className="mfr-file">
            <span>{data.extract.originalName}</span>
            <div className="mfr-action-row">
              <ViewButton file={data.extract} open={files.open} />
            </div>
          </div>
        ) : (
          <Note>{t("missing")}</Note>
        )}
        <ReviewItemSlot file={data.extract} />
        <ProfileFieldRemark path="unifiedRegisterExtractId" />
      </Card>
      {details.panel}
      {files.viewer}
    </div>
  );
}

/** PP:552 `production`: производственная база, оборудование и фотографии производства. */
export function ProductionView({ data }: { data: ProductionRead }) {
  const t = useView(),
    format = useFormat(),
    locale = useLocale() as Locale,
    details = useDetails(),
    files = useFileViewer();
  const v = data.editable;
  const reviewing = useContext(ReviewItemSlots) !== null;
  const refName = (list: ProductionRead["selectedReferences"]["processes"], id: string | null) => {
    const entry = id ? list.find((item) => item.id === id) : undefined;
    return entry ? entryDisplayName(entry.names, locale, entry.code) : null;
  };
  const processes = v.processEntryIds.map((id) => refName(data.selectedReferences.processes, id)).filter(Boolean).join(", ");
  const products = (ids: string[]) =>
    (data.productChoices ?? [])
      .filter((product) => ids.includes(product.identityId))
      .map((product) => (locale === "en" ? product.nameEn || product.nameRu : product.nameRu || product.nameEn))
      .filter(Boolean)
      .join(", ") || null;
  type Row = { row: ProductionRead["editable"]["equipment"][number]; index: number };
  const rows: Row[] = v.equipment.map((row, index) => ({ row, index }));
  const columns: Column<Row>[] = [
    { id: "itemName", header: t("itemName"), cell: ({ row }) => row.name },
    { id: "equipmentType", header: t("equipmentType"), cell: ({ row }) => refName(data.selectedReferences.equipmentTypes, row.typeId) },
    { id: "quantity", header: t("quantity"), cell: ({ row }) => (row.quantity == null ? null : format.number(row.quantity)) },
    { id: "productIds", header: t("productIds"), cell: ({ row }) => products(row.productIdentityIds) },
  ];
  const photoDetails = new Map(v.photoDetails?.map((row) => [row.fileId, row]));
  const photos = v.photoIds
    .map((id) => data.photos.find((file) => file.fileId === id))
    .filter((file): file is ProfileFile => !!file);
  return (
    <div className="mfr-stack" data-profile-view="production">
      <Notice title={t("productionHint")} />
      <Card title={t("productionBase")}>
        <div className="mfr-field-grid">
          {(
            [
              ["areaSqm", t("area"), v.areaSqm ? format.decimal(v.areaSqm) : null],
              ["workshopCount", t("workshops"), v.workshopCount == null ? null : format.number(v.workshopCount)],
              ["utilisationPercent", t("utilisation"), v.utilisationPercent ? format.decimal(v.utilisationPercent) : null],
              ["processEntryIds", t("processes"), processes || null],
            ] as const
          ).map(([path, label, value]) => (
            <ReviewableProperty key={path} path={path} label={label}>{value}</ReviewableProperty>
          ))}
        </div>
      </Card>
      <Card title={t("equipment")}>
        <Rows
          group="equipmentRows"
          rows={rows}
          rowKey={({ index }) => String(index)}
          title={({ row }) => row.name ?? ""}
          widths={[25, 25, 13, 25, 12]}
          columns={columns}
          menu={(row) => [
            {
              id: "manufacturer-profile-details",
              icon: "eye",
              label: t("view"),
              onSelect: () => details.show(row.row.name ?? "", columns.map((column) => [column.header, column.cell(row)])),
            },
          ]}
          empty={t("emptyEquipment")}
        />
        {reviewing && data.equipmentPhotos.map((photo, index) => photo && (
          <ProfileFileLine key={index} id={photo.fileId} title={v.equipment[index]?.name} details={[photo.originalName]}
            actions={<ViewButton file={photo} open={files.open} />}>
            <ReviewItemSlot file={photo} />
          </ProfileFileLine>
        ))}
        <ProfileFieldRemark path="equipment" />
      </Card>
      <Card title={t("gallery")} description={t("galleryCount", { count: format.number(photos.length), limit: format.number(PRODUCTION_GALLERY_LIMIT) })}>
        {productionPhotoCategories.map((category) => {
          const matching = photos.filter((file) => (photoDetails.get(file.fileId)?.category ?? "inside") === category);
          return (
            <div key={category} className="mfr-gallery-category">
              <h4>{t(category)}</h4>
              {matching.length ? (
                <ul className="profile-gallery-grid">
                  {matching.map((file) => {
                    const caption = photoDetails.get(file.fileId)?.caption || file.originalName || t("photo");
                    return (
                      <li key={file.fileId} className={reviewing ? "profile-card" : undefined} data-profile-item={file.fileId}>
                        <button
                          type="button"
                          className="profile-gallery-preview w-full"
                          aria-label={t("openPhoto", { name: caption })}
                          onClick={() => files.open(file)}
                          disabled={!canDownloadFile(file)}
                        >
                          {/* A-04, A-30: миниатюра — точка предпросмотра по одной (R17). Прежде все снимки грузились
                              сразу из `content`: сервер допускает два чтения на пользователя, третий снимок получал
                              503 и оставался пустой рамкой; каждое чтение писалось в аудит как скачивание. */}
                          {canDownloadFile(file) ? (
                            <FileThumbnail
                              fileId={file.fileId}
                              version={file.versionNumber}
                              mediaType={file.mediaType ?? "image/png"}
                              byteSize={file.byteSize}
                            />
                          ) : null}
                          <span className="profile-gallery-caption">
                            {caption}
                            <Icon name="arrows-out" />
                          </span>
                        </button>
                        <ReviewItemSlot file={file} />
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <Note>{t("emptyGallery")}</Note>
              )}
            </div>
          );
        })}
      </Card>
      {details.panel}
      {files.viewer}
    </div>
  );
}
