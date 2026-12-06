import { ProfileFieldRemark } from "./review-notes";
import { useFieldRemarkLookup } from "./field-remark-context";
import { contactsSaveSchema, type ContactsWrite } from "@imbc/contracts";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { useFormat } from "@/i18n/format";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { moveRow, requiredErrors, useFieldMessage, useProfileChoices, useProfileFieldId } from "./form-data";
import { useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import { ProfileTextField } from "./form-fields";
import { formGridClass, formGridFull } from "@/portal/ui/form-grid-class";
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
  const rolePath = panel ? path(panel.index) + ".roleId" : "",
    roleError = useFieldMessage(currentErrors[rolePath]);
  function apply() {
    if (!editable || !panel) return;
    const contacts =
      panel.mode === "add"
        ? [...value.contacts, panel.draft]
        : value.contacts.map((item, i) => (i === panel.index ? panel.draft : item));
    // A-17, SYS-06: ФИО и хотя бы один способ связи (email или телефон) обязательны; пустой контакт не добавляется.
    const prefix = path(panel.index);
    const required = {
      ...requiredErrors(prefix, [["fullName", panel.draft.fullName, "contact_name_required"]]),
      ...(!panel.draft.email?.trim() && !panel.draft.phone?.trim()
        ? { [prefix + ".email"]: "contact_method_required", [prefix + ".phone"]: "contact_method_required" }
        : {}),
    };
    const result = contactsSaveSchema.safeParse({ contacts });
    if (!result.success || Object.keys(required).length) {
      const issues = (result.success ? [] : result.error.issues).map((issue) => [
        issue.message.startsWith("duplicate_") ? path(panel.index) + "." + String(issue.path.at(-1)) : issue.path.join("."),
        issue.message,
      ]);
      setLocalErrors({ ...required, ...Object.fromEntries(issues) });
      focusInvalid();
      return;
    }
    onChange(result.data);
    close();
  }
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
                ...(index > 0
                  ? [
                      {
                        id: "up",
                        icon: "arrow-up",
                        label: t("moveUp"),
                        onSelect: () => onChange({ contacts: moveRow(value.contacts, index, index - 1) }),
                      },
                    ]
                  : []),
                ...(index < value.contacts.length - 1
                  ? [
                      {
                        id: "down",
                        icon: "arrow-down",
                        label: t("moveDown"),
                        onSelect: () => onChange({ contacts: moveRow(value.contacts, index, index + 1) }),
                      },
                    ]
                  : []),
                {
                  id: "remove",
                  icon: "trash",
                  label: t("remove"),
                  danger: true,
                  onSelect: () => open("remove", index),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
  const referenceError = roles.isError && (
    <div role="alert" className="flex gap-2 text-sm text-destructive">
      <p>{t("referenceLoadError")}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={roles.isFetching}
        onClick={() => void roles.refetch()}
      >
        {t("retry")}
      </Button>
    </div>
  );
  return (
    <section id={fieldId("contacts")} className="mfr-main profile-card mfr-card" aria-labelledby={id + "-title"}>
      <header className="profile-card-header mfr-contact-header">
        <div>
          <h2 id={id + "-title"}>{t("contactsTitle")}</h2>
          <p id={id + "-hint"} className="text-sm text-muted-foreground">
            {t("contactsHint")}
          </p>
        </div>
        {!disabled && (
          <Button type="button" variant="outline" onClick={() => open("add", value.contacts.length)}>
            <PlusIcon />
            {t("addContact")}
          </Button>
        )}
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
          kind="manufacturer-profile-row"
          icon={panel.mode === "remove" ? "trash" : "user"}
          title={panel.mode === "add" ? t("addContact") : name(panel.original, panel.index)}
          dirty={editable && JSON.stringify(panel.original) !== JSON.stringify(panel.draft)}
          onClose={close}
          footer={
            <>
              <Button type="button" variant="outline" data-fa="panel-close">
                {panel.mode === "view" ? ui("close") : ui("cancel")}
              </Button>
              {editable && (
                <Button type="submit" form={id + "-entry"}>
                  {w("rowApply")}
                </Button>
              )}
              {panel.mode === "remove" && !disabled && (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    onChange({ contacts: value.contacts.filter((_, i) => i !== panel.index) });
                    close();
                  }}
                >
                  {t("remove")}
                </Button>
              )}
            </>
          }
        >
          {panel.mode === "remove" ? (
            <p>{w("removeContactConfirm", { name: name(panel.original, panel.index) })}</p>
          ) : (
            <form
              ref={formRef}
              id={id + "-entry"}
              className={formGridClass(2)}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                apply();
              }}
            >
              {referenceError && <div className={formGridFull}>{referenceError}</div>}
              {/* Компоновка форм (QA 02.12): «ФИО» и «Должность», «Почта» и «Телефон» — парами; роль и отметка — на всю ширину. */}
              {(["fullName", "position", "email", "phone"] as const).map((key) => (
                <ProfileTextField
                  key={key}
                  path={path(panel.index) + "." + key}
                  label={t(key)}
                  value={panel.draft[key]}
                  disabled={!editable}
                  errors={currentErrors}
                  type={key === "phone" ? "tel" : key === "email" ? "email" : "text"}
                  required={key === "fullName"}
                  hint={key === "phone" && editable ? t("phoneHint") : undefined}
                  suggestions={key === "position" ? positions : undefined}
                  onChange={(text) => patch({ [key]: text })}
                />
              ))}
              {editable ? (
                <Field data-invalid={!!roleError} className={formGridFull}>
                  <span id={fieldId(rolePath) + "-label"}>{t("role")}</span>
                  <RadioGroup
                    id={fieldId(rolePath)}
                    aria-labelledby={fieldId(rolePath) + "-label"}
                    aria-describedby={roleError ? fieldId(rolePath) + "-error" : undefined}
                    aria-invalid={!!roleError}
                    className={"mfr-contact-roles " + formGridClass(2) + " form-grid--tight"}
                    value={panel.draft.roleId ?? ""}
                    disabled={roles.isPending || roles.isError}
                    onValueChange={(next: string) => patch({ roleId: next || null })}
                  >
                    {[{ value: "", label: t("selectPlaceholder"), disabled: false }, ...roles.choices].map((item) => (
                      <label key={item.value} className="mfr-certificate-choice">
                        <Radio.Root
                          value={item.value}
                          disabled={item.disabled}
                          className="grid size-4 place-items-center rounded-full border border-input data-checked:border-primary"
                        >
                          <Radio.Indicator className="size-2 rounded-full bg-primary" />
                        </Radio.Root>
                        {item.label}
                      </label>
                    ))}
                  </RadioGroup>
                  {roleError && <FieldError id={fieldId(rolePath) + "-error"}>{roleError}</FieldError>}
                </Field>
              ) : (
                <div className={formGridFull}>
                  <span>{t("role")}</span>
                  <p>{role(panel.draft)}</p>
                </div>
              )}
              <Field orientation="horizontal" data-invalid={!!focalError} className={"mfr-primary-contact " + formGridFull}>
                <Checkbox
                  id={fieldId(focalPath)}
                  checked={panel.draft.isFocalPoint}
                  disabled={!editable}
                  aria-invalid={!!focalError}
                  aria-describedby={focalError ? id + "-hint " + fieldId(focalPath) + "-error" : id + "-hint"}
                  onCheckedChange={(checked) => {
                    if (checked && value.contacts.some((row, i) => i !== panel.index && row.isFocalPoint))
                      setLocalErrors({ [focalPath]: "multiple_focal_points" });
                    else patch({ isFocalPoint: checked });
                  }}
                />
                <FieldContent>
                  <ProfileFieldRemark path={rolePath}/>
                  <FieldLabel htmlFor={fieldId(focalPath)}>{t("focalPoint")}</FieldLabel>
                  <ProfileFieldRemark path={focalPath}/>
                  {focalError && <FieldError id={fieldId(focalPath) + "-error"}>{focalError}</FieldError>}
                </FieldContent>
              </Field>
            </form>
          )}
        </Panel>
      )}
    </section>
  );
}
