import { ProfileFieldRemark } from "./review-notes";
import { useFieldRemarkLookup } from "./field-remark-context";
import { contactsSaveSchema, type ContactsWrite } from "@imbc/contracts";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { FieldErrorText } from "@/portal/ui/field";
import { Property } from "@/portal/ui/property";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { useFormat } from "@/i18n/format";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { normalizeKazakhstanPhone } from "@imbc/contracts";
import { requiredErrors, useFieldMessage, useProfileChoices, useProfileFieldId } from "./form-data";
import { useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import { ProfileRadioGroup, ProfileTextField } from "./form-fields";
import { formatPhone } from "@/portal/ui/validate";
import type { SectionFieldErrors } from "./section-draft";

type Contact = ContactsWrite["contacts"][number];
const empty = (): Contact => ({
  fullName: null,
  position: null,
  email: null,
  phone: null,
  roleId: null,
  isFocalPoint: false,
});
type ContactPanel = { mode: "view" | "edit" | "add" | "remove"; index: number; original: Contact; draft: Contact };

export function ContactsForm({
  value,
  onChange,
  disabled,
  errors,
  onPanelChange,
}: {
  value: ContactsWrite;
  onChange: (value: ContactsWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  onPanelChange?: (open: boolean) => void;
}) {
  const remarks = useFieldRemarkLookup();
  const format = useFormat();
  const t = useTranslations("profileEditor"),
    w = useTranslations("manufacturerProfileWorkspace"),
    ui = useTranslations("portal.ui");
  // B-30: частые должности контакта на языке интерфейса — подсказки поля «Должность».
  const positions = Object.values(t.raw("positionSuggestions") as Record<string, string>);
  const fieldId = useProfileFieldId(),
    id = useId(),
    small = useSmallScreen(),
    roles = useProfileChoices("contact_role");
  const [panel, setPanel] = useState<ContactPanel | null>(null),
    [localErrors, setLocalErrors] = useState<SectionFieldErrors>({});
  const [formRef, focusInvalid] = useFocusFirstInvalid<HTMLFormElement>();
  const path = (index: number) => `contacts.${index}`;
  const name = (row: Contact, index: number) => row.fullName || t("contactNumber", { number: format.number(index + 1) });
  const role = (row: Contact) => roles.choices.find((item) => item.value === row.roleId)?.label || "—";
  const open = (mode: ContactPanel["mode"], index: number) => {
    const original = value.contacts[index] ?? empty();
    setPanel({ mode, index, original, draft: { ...original } });
    setLocalErrors({});
    onPanelChange?.(!disabled);
  };
  const close = () => {
    setPanel(null);
    setLocalErrors({});
    onPanelChange?.(false);
  };
  const editable = !!panel && !disabled && (panel.mode === "add" || panel.mode === "edit");
  const patch = (changes: Partial<Contact>) => {
    setPanel((current) => (current ? { ...current, draft: { ...current.draft, ...changes } } : null));
    setLocalErrors({});
  };
  const currentErrors = { ...errors, ...localErrors };
  const focalPath = panel ? path(panel.index) + ".isFocalPoint" : "",
    focalError = useFieldMessage(currentErrors[focalPath]);
  const rolePath = panel ? path(panel.index) + ".roleId" : "";
  function apply() {
    if (!editable || !panel) return;
    const contacts =
      panel.mode === "add"
        ? [...value.contacts, panel.draft]
        : value.contacts.map((item, i) => (i === panel.index ? panel.draft : item));
    // MAN-13, SYS-06 (PP:155 `rowFields.contacts`): ФИО, роль, должность, email и телефон обязательны в окне контакта,
    // как в прототипе; черновик раздела по-прежнему принимает неполные строки (MAN-40), а отправку на проверку без этих
    // полей сервер не пропускает (`ContactsHandler.mandatoryInputs`).
    const prefix = path(panel.index);
    const required = requiredErrors(prefix, [
      ["fullName", panel.draft.fullName, "field_required"],
      ["roleId", panel.draft.roleId, "field_required"],
      ["position", panel.draft.position, "field_required"],
      ["email", panel.draft.email, "field_required"],
      ["phone", panel.draft.phone, "field_required"],
    ]);
    if (panel.draft.phone && panel.draft.phone !== panel.original.phone && !normalizeKazakhstanPhone(panel.draft.phone))
      required[prefix + ".phone"] = "phone_format";
    const result = contactsSaveSchema.safeParse({ contacts });
    if (!result.success || Object.keys(required).length) {
      const issues = (result.success ? [] : result.error.issues).map((issue) => [
        issue.message.startsWith("duplicate_") ? path(panel.index) + "." + String(issue.path.at(-1)) : issue.path.join("."),
        issue.message,
      ]);
      setLocalErrors({ ...Object.fromEntries(issues), ...required });
      focusInvalid();
      return;
    }
    onChange(result.data);
    close();
  }
  // PP:1084 `manufacturer-profile-row-menu`: «Просмотреть», «Редактировать», «Удалить» — без перестановки строк.
  const menu = (row: Contact, index: number) => (
    <div role="group" aria-label={t("contactNumber", { number: format.number(index + 1) })}>
      <RowMenu
        name={name(row, index)}
        fa="manufacturer-profile-row-menu"
        fv={String(index + 1)}
        items={[
          { id: "view", icon: "eye", label: w("rowView"), onSelect: () => open("view", index) },
          ...(!disabled
            ? [
                { id: "edit", icon: "pencil-simple", label: w("rowEdit"), onSelect: () => open("edit", index) },
                { id: "remove", icon: "trash", label: w("rowDelete"), danger: true, onSelect: () => open("remove", index) },
              ]
            : []),
        ]}
      />
    </div>
  );
  const referenceError = roles.isError && (
    <div role="alert" className="flex gap-2 text-sm text-destructive">
      <p>{t("referenceLoadError")}</p>
      <Button small label={t("retry")} disabled={roles.isFetching} onClick={() => void roles.refetch()} />
    </div>
  );
  return (
    <section id={fieldId("contacts")} className="mfr-main profile-card mfr-card" aria-labelledby={id + "-title"}>
      <header className="profile-card-header mfr-contact-header">
        <div>
          <h2 id={id + "-title"}>{t("contactsTitle")}</h2>
          <p id={id + "-hint"} className="text-sm text-muted-foreground">
            {t("contactsHint")}{" "}
            <span role="status">{value.contacts.length < 3 ? t("contactsRemaining", {number:format.number(3-value.contacts.length)}) : null}</span>
          </p>
        </div>
        {!disabled && <Button small icon="plus" label={t("addContact")} onClick={() => open("add", value.contacts.length)} />}
      </header>
      <div className="profile-card-body">
        {!panel && referenceError}
        {!value.contacts.length ? (
          <p>{w("emptyContacts")}</p>
        ) : small ? (
          <MobileCardList label={t("contactsTitle")}>
            {value.contacts.map((row, i) => (
              <MobileRowCard
                key={i}
                title={name(row, i)}
                open={{ onClick: () => open("view", i), fa: "manufacturer-profile-row", fv: String(i) }}
                menu={menu(row, i)}
                badges={
                  row.isFocalPoint
                    ? [
                        <span key="focal" className="badge badge--info">
                          {t("focalPoint")}
                        </span>,
                      ]
                    : []
                }
                fields={[
                  ...(["fullName","isFocalPoint"] as const).flatMap(k => remarks?.has(path(i) + "." + k) ? [{label:t(k === "fullName" ? "fullName" : "focalPoint"),value:<ProfileFieldRemark path={path(i) + "." + k}/>}] : []),
                  { label: t("role"), value: <>{role(row) || "—"}<ProfileFieldRemark path={path(i) + ".roleId"}/></> },
                  { label: t("position"), value: <>{row.position || "—"}<ProfileFieldRemark path={path(i) + ".position"}/></> },
                  { label: t("email"), value: <>{row.email || "—"}<ProfileFieldRemark path={path(i) + ".email"}/></> },
                  { label: t("phone"), value: <>{formatPhone(row.phone) || "—"}<ProfileFieldRemark path={path(i) + ".phone"}/></> },
                ]}
              />
            ))}
          </MobileCardList>
        ) : (
          // `F.table` прототипа (js/ui.js) с ширинами `widths.contacts` (PP:345).
          <div className="imbc-card overflow-hidden">
          <div className="w-full overflow-x-auto thin-scroll">
            <table className="data-table w-full table-fixed border-collapse text-left mfr-contact-table">
              <colgroup>
                {[21, 15, 17, 21, 16, 10].map((width, i) => (
                  <col key={i} style={{ width: `${width}%` }} />
                ))}
              </colgroup>
              <thead>
                <tr className="border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500">
                  {[t("fullName"), t("role"), t("position"), t("email"), t("phone")].map((label) => (
                    <th key={label} scope="col" className="py-3 px-3.5 font-medium">
                      {label}
                    </th>
                  ))}
                  {/* P2-21: «Действия» в таблицах профиля выровнены вправо. */}
                  <th scope="col" className="py-3 px-3.5 font-medium row-actions-cell text-right">
                    {w("actions")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px] tabular-nums">
                {value.contacts.map((row, index) => (
                  <tr data-manufacturer-profile-row={index} key={index} className="hover:bg-slate-50/90 transition-colors">
                    {(["fullName", "roleId", "position", "email", "phone"] as const).map((key) => (
                      <td key={key} className={key === "fullName" ? "py-3.5 px-3.5 break-words font-medium text-slate-900" : "py-3.5 px-3.5 break-words"}
                        id={panel?.index === index ? undefined : fieldId(path(index) + "." + key)}>
                        {key === "roleId"
                          ? role(row)
                          : key === "fullName"
                            ? name(row, index)
                            : (key === "phone" ? formatPhone(row.phone) : row[key]) || "—"}
                        {panel?.index !== index && <ProfileFieldRemark path={path(index) + "." + key}/>}
                        {panel?.index !== index && key === "roleId" && <ProfileFieldRemark path={path(index) + ".isFocalPoint"}/>}
                        {/* PP:376 `cell('category')`: под ролью — значок «Основной» (`focal`). */}
                        {key === "roleId" && row.isFocalPoint && (
                          <div>
                            <span className="badge badge--info">{t("focalShort")}</span>
                          </div>
                        )}
                      </td>
                    ))}
                    <td className="py-3.5 px-3.5 row-actions-cell text-right">{menu(row, index)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
        )}
      </div>
      {panel && (
        <Panel
          open
          kind={panel.mode === "remove" ? undefined : panel.mode === "view" ? "manufacturer-profile-detail" : "manufacturer-profile-row"}
          alert={panel.mode === "remove"}
          // PP:745, PP:807, PP:1078: «Добавить контакт», «Редактировать контакт», «Удалить запись?»; просмотр — ФИО.
          icon={panel.mode === "remove" ? "trash" : panel.mode === "add" ? "user-plus" : panel.mode === "edit" ? "pencil-simple" : "list-bullets"}
          title={
            panel.mode === "add"
              ? t("addContact")
              : panel.mode === "edit"
                ? t("editContact")
                : panel.mode === "remove"
                  ? w("deleteTitle")
                  : name(panel.original, panel.index)
          }
          dirty={editable && JSON.stringify(panel.original) !== JSON.stringify(panel.draft)}
          onClose={close}
          footer={
            <>
              <Button label={panel.mode === "view" ? ui("close") : ui("cancel")} data-fa="panel-close" />
              {editable && <Button primary type="submit" form={id + "-entry"} label={w("rowApply")} />}
              {panel.mode === "remove" && !disabled && (
                <Button
                  danger
                  icon="trash"
                  label={w("rowDelete")}
                  onClick={() => {
                    onChange({ contacts: value.contacts.filter((_, i) => i !== panel.index) });
                    close();
                  }}
                />
              )}
            </>
          }
        >
          {panel.mode === "remove" ? (
            <p className="text-sm text-slate-600">{w("deleteDetail", { name: name(panel.original, panel.index) })}</p>
          ) : panel.mode === "view" || !editable ? (
            // PP:1078 `manufacturer-profile-details`: столбцы строки списком свойств.
            <dl className="mfr-legal-grid">
              <Property label={t("fullName")}>
                {panel.original.fullName}
                <ProfileFieldRemark path={path(panel.index) + ".fullName"} />
              </Property>
              <Property label={t("role")}>
                {panel.original.roleId ? role(panel.original) : null}
                {panel.original.isFocalPoint && (
                  <div>
                    <span className="badge badge--info">{t("focalShort")}</span>
                  </div>
                )}
                <ProfileFieldRemark path={rolePath} />
                <ProfileFieldRemark path={focalPath} />
              </Property>
              <Property label={t("position")}>
                {panel.original.position}
                <ProfileFieldRemark path={path(panel.index) + ".position"} />
              </Property>
              <Property label={t("email")}>
                {panel.original.email}
                <ProfileFieldRemark path={path(panel.index) + ".email"} />
              </Property>
              <Property label={t("phone")}>
                {formatPhone(panel.original.phone)}
                <ProfileFieldRemark path={path(panel.index) + ".phone"} />
              </Property>
            </dl>
          ) : (
            // PP:155 `rowFields.contacts`, PP:322 `mfr-form-stack`: ФИО, роль, должность, email, телефон, основной — одной колонкой.
            <form
              ref={formRef}
              id={id + "-entry"}
              className="mfr-field-grid mfr-form-stack"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                apply();
              }}
            >
              {referenceError}
              <ProfileTextField
                path={path(panel.index) + ".fullName"}
                label={t("fullName")}
                placeholder={t("fullNameExample")}
                required
                value={panel.draft.fullName}
                disabled={false}
                errors={currentErrors}
                onChange={(text) => patch({ fullName: text })}
              />
              <ProfileRadioGroup
                path={rolePath}
                label={t("role")}
                required
                value={panel.draft.roleId}
                choices={roles.choices.filter((item) => !item.disabled || item.value === panel.draft.roleId)}
                disabled={roles.isPending || roles.isError}
                errors={currentErrors}
                onChange={(roleId) => patch({ roleId })}
              />
              {(["position", "email", "phone"] as const).map((key) => (
                <ProfileTextField
                  key={key}
                  path={path(panel.index) + "." + key}
                  label={t(key)}
                  placeholder={key === "email" ? t("emailExample") : undefined}
                  value={panel.draft[key]}
                  disabled={false}
                  errors={currentErrors}
                  type={key === "phone" ? "tel" : key === "email" ? "email" : "text"}
                  required
                  suggestions={key === "position" ? positions : undefined}
                  onChange={(text) => patch({ [key]: text })}
                />
              ))}
              {/* PP:316 `checkbox`: `label.mfr-primary-contact` — подпись и пояснение «Отображается первым…». */}
              <div>
                <label className="mfr-primary-contact" htmlFor={fieldId(focalPath)}>
                  <input
                    type="checkbox"
                    id={fieldId(focalPath)}
                    checked={panel.draft.isFocalPoint}
                    aria-labelledby={fieldId(focalPath) + "-label"}
                    aria-invalid={focalError ? true : undefined}
                    aria-describedby={fieldId(focalPath) + "-hint" + (focalError ? " " + fieldId(focalPath) + "-error" : "")}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      if (checked && value.contacts.some((row, i) => i !== panel.index && row.isFocalPoint))
                        setLocalErrors({ [focalPath]: "multiple_focal_points" });
                      else patch({ isFocalPoint: checked });
                    }}
                  />
                  <span>
                    <strong id={fieldId(focalPath) + "-label"}>{t("focalPoint")}</strong>
                    <small id={fieldId(focalPath) + "-hint"}>{t("focalPointHint")}</small>
                  </span>
                </label>
                <ProfileFieldRemark path={focalPath} />
                <FieldErrorText id={fieldId(focalPath)}>{focalError}</FieldErrorText>
              </div>
            </form>
          )}
        </Panel>
      )}
    </section>
  );
}
