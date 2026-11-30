import { ProfileFieldRemark, useFieldRemarkLookup } from "./review-notes";
import { useProfileFieldId, moveRow, useFieldMessage, useProfileChoices } from "./form-data";
import type { ContactsWrite } from "@imbc/contracts";
import { PlusIcon } from "lucide-react";
import { useId } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field";
import { useFormat } from "@/i18n/format";
import { RowMenu } from "@/portal/ui/row-menu";
import { ProfileChoiceField, ProfileTextField } from "./form-fields";
import type { SectionFieldErrors } from "./section-draft";

type Contact = ContactsWrite["contacts"][number];
type RoleChoice = { value: string; label: string; disabled?: boolean };

export function ContactsForm({
  value,
  onChange,
  disabled,
  errors,
  onError,
}: {
  value: ContactsWrite;
  onChange: (value: ContactsWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  onError: (path: string, code: string) => void;
}) {
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileEditor");
  const id = useId();
  const titleId = `${id}-contacts-title`;
  const hintId = `${id}-contacts-hint`;
  const roles = useProfileChoices("contact_role");
  const phoneView = useSmallScreen(),
    w = useTranslations("manufacturerProfileWorkspace");

  const remarks=useFieldRemarkLookup();

  function changeRows(contacts: Contact[]) {
    onChange({ ...value, contacts });
  }

  function changeContact(index: number, patch: Partial<Contact>) {
    changeRows(value.contacts.map((contact, position) => (position === index ? { ...contact, ...patch } : contact)));
  }

  function changeFocalPoint(index: number, checked: boolean) {
    if (checked && value.contacts.some((contact, position) => position !== index && contact.isFocalPoint)) {
      onError(`contacts.${index}.isFocalPoint`, "multiple_focal_points");
      return;
    }
    changeContact(index, { isFocalPoint: checked });
  }

  function addContact() {
    changeRows([
      ...value.contacts,
      {
        fullName: null,
        position: null,
        email: null,
        phone: null,
        roleId: null,
        isFocalPoint: false,
      },
    ]);
  }

  return (
    <section
      id={fieldId("contacts")}
      className="mfr-main profile-card mfr-card"
      aria-labelledby={titleId}
      aria-describedby={hintId}
    >
      <header className="profile-card-header mfr-contact-header">
        <div>
          <h2 id={titleId} className="text-base font-medium">
            {t("contactsTitle")}
          </h2>
          <p id={hintId} className="text-sm text-muted-foreground">
            {t("contactsHint")}
          </p>
        </div>
        {!disabled && (
          <Button type="button" variant="outline" onClick={addContact}>
            <PlusIcon />
            {t("addContact")}
          </Button>
        )}
      </header>
      <div className="profile-card-body">
        {roles.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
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
        )}
        {!value.contacts.length ? (
          <p className="text-sm text-muted-foreground">{w("emptyContacts")}</p>
        ) : phoneView ? (
          <MobileCardList label={t("contactsTitle")}>
            {value.contacts.map((contact, index) => (
              <MobileRowCard
                key={index}
                title={contact.fullName || t("contactNumber", { number: index + 1 })}
                badges={
                  contact.isFocalPoint
                    ? [
                        <span key="focal" className="badge badge--info">
                          {t("focalPoint")}
                        </span>,
                      ]
                    : []
                }
                fields={[
                  {
                    label: t("role"),
                    value: <>{roles.choices.find((choice) => choice.value === contact.roleId)?.label ?? "—"}<ProfileFieldRemark path={`contacts.${index}.roleId`}/></>,
                  },
                  { label: t("position"), value: <>{contact.position || "—"}<ProfileFieldRemark path={`contacts.${index}.position`}/></> },
                  { label: t("email"), value: <>{contact.email || "—"}<ProfileFieldRemark path={`contacts.${index}.email`}/></> },
                  { label: t("phone"), value: <>{contact.phone || "—"}<ProfileFieldRemark path={`contacts.${index}.phone`}/></> },
                  { label: t("fullName"), value: remarks?.has(`contacts.${index}.fullName`) ? <ProfileFieldRemark path={`contacts.${index}.fullName`}/> : null },
                  { label: t("focalPoint"), value: remarks?.has(`contacts.${index}.isFocalPoint`) ? <ProfileFieldRemark path={`contacts.${index}.isFocalPoint`}/> : null },
                ]}
              />
            ))}
          </MobileCardList>
        ) : (
          <div className="w-full overflow-x-auto thin-scroll">
            <table className="data-table w-full table-fixed border-collapse text-left mfr-contact-table">
              <colgroup>
                {[21, 15, 17, 21, 16, 10].map((width, i) => (
                  <col key={i} style={{ width: width + "%" }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  {[t("fullName"), t("role"), t("position"), t("email"), t("phone"), w("actions")].map((label) => (
                    <th scope="col" key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {value.contacts.map((contact, index) => (
                  <ContactRow
                    key={index}
                    value={contact}
                    index={index}
                    count={value.contacts.length}
                    hintId={hintId}
                    disabled={disabled}
                    errors={errors}
                    choices={roles.choices}
                    choicesDisabled={roles.isPending || roles.isError}
                    onChange={(patch) => changeContact(index, patch)}
                    onFocalChange={(checked) => changeFocalPoint(index, checked)}
                    onMove={(to) => changeRows(moveRow(value.contacts, index, to))}
                    onRemove={() => changeRows(value.contacts.filter((_, position) => position !== index))}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function ContactRow({
  value,
  index,
  count,
  hintId,
  disabled,
  errors,
  choices,
  choicesDisabled,
  onChange,
  onFocalChange,
  onMove,
  onRemove,
}: {
  value: Contact;
  index: number;
  count: number;
  hintId: string;
  disabled: boolean;
  errors: SectionFieldErrors;
  choices: readonly RoleChoice[];
  choicesDisabled: boolean;
  onChange: (patch: Partial<Contact>) => void;
  onFocalChange: (checked: boolean) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileEditor");
  const format = useFormat();
  const path = `contacts.${index}`;
  const titleId = `${fieldId(path)}-title`;
  const focalPath = `${path}.isFocalPoint`;
  const focalError = useFieldMessage(errors[focalPath]);
  const focalErrorId = `${fieldId(focalPath)}-error`;
  const selectedRole = choices.some((choice) => choice.value === value.roleId) ? value.roleId : null;

  const textField = (key: "fullName" | "position" | "email" | "phone", type: "text" | "email" | "tel" = "text") => (
    <ProfileTextField
      path={`${path}.${key}`}
      label={t(key)}
      value={value[key]}
      onChange={(next) => onChange({ [key]: next })}
      disabled={disabled}
      errors={errors}
      type={type}
    />
  );
  return (
    <tr data-manufacturer-profile-row={index}>
      <td>{textField("fullName")}</td>
      <td>
        <ProfileChoiceField
          path={`${path}.roleId`}
          label={t("role")}
          value={selectedRole}
          onChange={(roleId) => onChange({ roleId })}
          disabled={disabled || choicesDisabled}
          errors={errors}
          choices={choices}
        />
        <Field orientation="horizontal" data-invalid={Boolean(focalError)} className="mt-2 mfr-focal">
          <Checkbox
            id={fieldId(focalPath)}
            checked={value.isFocalPoint}
            onCheckedChange={onFocalChange}
            disabled={disabled}
            aria-invalid={Boolean(focalError)}
            aria-describedby={focalError ? `${hintId} ${focalErrorId}` : hintId}
          />
          <FieldContent>
            <FieldLabel htmlFor={fieldId(focalPath)}>{t("focalPoint")}</FieldLabel>
            <ProfileFieldRemark path={focalPath}/>{focalError && <FieldError id={focalErrorId}>{focalError}</FieldError>}
          </FieldContent>
        </Field>
      </td>
      <td>{textField("position")}</td>
      <td>{textField("email", "email")}</td>
      <td>{textField("phone", "tel")}</td>
      <td>
        <div role="group" aria-labelledby={titleId} className="mfr-contact-actions">
          <span className="sr-only" id={titleId}>
            {t("contactNumber", { number: format.number(index + 1) })}
          </span>
          {!disabled && (
            <RowMenu
              name={value.fullName || t("contactNumber", { number: format.number(index + 1) })}
              fa="manufacturer-profile-row-menu"
              fv={String(index + 1)}
              items={[
                {
                  id: "edit",
                  icon: "pencil-simple",
                  label: t("edit"),
                  onSelect: () => document.getElementById(fieldId(path + ".fullName"))?.focus(),
                },
                ...(index > 0
                  ? [{ id: "up", icon: "arrow-up", label: t("moveUp"), onSelect: () => onMove(index - 1) }]
                  : []),
                ...(index < count - 1
                  ? [{ id: "down", icon: "arrow-down", label: t("moveDown"), onSelect: () => onMove(index + 1) }]
                  : []),
                { id: "remove", icon: "trash", label: t("remove"), danger: true, onSelect: onRemove },
              ]}
            />
          )}
        </div>
      </td>
    </tr>
  );
}
