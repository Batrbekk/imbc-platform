import {
  INVITABLE_ROLES,
  inviteAccountSchema,
  PERSON_NAME_PROHIBITED_CHARACTERS,
  PROHIBITED_CHARACTERS_ISSUE,
  type AdminAccountResult,
  type AdminOrganization,
  type Role,
} from "@imbc/contracts";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { Choice } from "@/portal/ui/choice";
import { Field, inputClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { problemCode, useAdminAction, useProblemMessage } from "@/routes/app/admin-actions";

type Input = ReturnType<typeof inviteAccountSchema.parse>;
type FormRole = Exclude<Role, "manufacturer">;
const eligibleRoles: FormRole[] = ["operator", "observer", "expert", "director", "administrator"];
const allowed = (org: AdminOrganization, role: FormRole) =>
  org.type !== "manufacturer" && (INVITABLE_ROLES[org.type] as readonly Role[]).includes(role);
type Issue = "fullName" | "email" | "organizationId" | "role";
/** Неверное значение поля — длина или вид, либо символ, который не принимает служба учётных записей (ADM-01). */
type IssueKind = "value" | "characters";

/** Invite the account to the selected real organization. The identity service sends its one-use action to the recipient. */
export function InviteAccount({ organizations, secondary = false }: { organizations: AdminOrganization[]; secondary?: boolean }) {
  const t = useTranslations("adminAccounts"),
    [open, show] = useState(false);
  return (
    <>
      <button
        type="button"
        className={secondary ? "button h-9 px-4 text-[13px]" : "button button--primary h-9 px-4 text-[13px]"}
        onClick={() => show(true)}
      >
        <Icon name={secondary ? "user-plus" : "plus"} />
        {t("inviteUser")}
      </button>
      {open && <InviteForm organizations={organizations} close={() => show(false)} />}
    </>
  );
}
/** Форма приглашения; `organizationId` — организация из меню строки «Организации» (роль — по её типу). */
export function InviteForm({
  organizations,
  close,
  organizationId: initialOrganization,
}: {
  organizations: AdminOrganization[];
  close: () => void;
  organizationId?: string;
}) {
  const t = useTranslations("adminAccounts"),
    roles = useTranslations("roles"), auth = useTranslations("portal.auth"),
    id = useId(),
    problem = useProblemMessage();
  const [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [role, setRole] = useState<FormRole>(() => {
      const org = organizations.find((o) => o.id === initialOrganization);
      return org?.type === "observer" ? "observer" : org?.type === "imbc" ? "expert" : "operator";
    }),
    [organizationId, select] = useState(initialOrganization ?? ""),
    [startRole] = useState(role);
  const [invalid, errors] = useState<Map<Issue, IssueKind>>(new Map());
  const action = useAdminAction({
    request: (input: Input) => api<AdminAccountResult>("/v1/admin/accounts", { method: "POST", json: input }),
    done: (r) => t("invited", { email: r.account.email }),
  });
  const changed = (k: Issue) => {
    errors((old) => new Map([...old].filter(([i]) => i !== k)));
    if (action.isError) action.reset();
  };
  const candidates = organizations.filter((o) => allowed(o, role));
  const selected = candidates.some((o) => o.id === organizationId) ? organizationId : "";
  const serverCode = problemCode(action.error);
  // Отказ Keycloak по имени или почте (400 full_name_invalid, email_invalid) — у своего поля, а не общим текстом.
  const nameError =
    invalid.get("fullName") === "characters" || serverCode === "full_name_invalid"
      ? t("fieldErrors.fullNameCharacters", { characters: PERSON_NAME_PROHIBITED_CHARACTERS })
      : invalid.has("fullName")
        ? t("fieldErrors.fullName")
        : undefined;
  const emailError =
    invalid.get("email") === "characters"
      ? t("fieldErrors.emailCharacters")
      : invalid.has("email")
        ? t("fieldErrors.email")
        : serverCode === "email_exists" || serverCode === "email_invalid"
          ? t(`errors.${serverCode}`)
          : undefined;
  function submit() {
    if (action.isPending || window.matchMedia("(max-width: 768px)").matches) return;
    const parsed = inviteAccountSchema.safeParse({ email, fullName: name, organizationId: selected, role });
    if (!parsed.success || !selected) {
      const issues = new Map<Issue, IssueKind>();
      for (const i of parsed.success ? [] : parsed.error.issues) {
        const kind: IssueKind = i.message === PROHIBITED_CHARACTERS_ISSUE ? "characters" : "value";
        // Длина важнее символов: сначала то, что исправить проще всего.
        if (!issues.has(i.path[0] as Issue) || kind === "value") issues.set(i.path[0] as Issue, kind);
      }
      if (!selected) issues.set("organizationId", "value");
      errors(issues);
      const bad = (["fullName", "email", "role", "organizationId"] as const).find((k) => issues.has(k));
      if (bad) document.getElementById(id + "-" + bad)?.focus();
      return;
    }
    action.run(parsed.data, {
      onSuccess: close,
      onError: (e) => {
        const code = problemCode(e);
        if (code === "email_exists" || code === "email_invalid") document.getElementById(id + "-email")?.focus();
        if (code === "full_name_invalid") document.getElementById(id + "-fullName")?.focus();
      },
    });
  }
  return (
    <Panel
      open
      title={t("inviteUser")}
      icon="pencil-simple"
      kind="admin-user-form"
      onClose={() => {
        if (!action.isPending) close();
      }}
      dirty={Boolean(name || email || (selected && selected !== initialOrganization) || role !== startRole)}
      footer={
        <>
          <button
            type="button"
            data-fa="close-panel"
            className="button h-9 px-4 text-[13px]"
            disabled={action.isPending}
          >
            {t("cancel")}
          </button>
          <button
            type="submit"
            form={id + "-form"}
            className="button button--primary h-9 px-4 text-[13px]"
            disabled={action.isPending}
          >
            {t("inviteUser")}
          </button>
        </>
      }
    >
      <form
        id={id + "-form"}
        className="admin-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field id={id + "-fullName"} label={auth("fullName")} required>
          <input
            id={id + "-fullName"}
            name="fullName"
            aria-label={auth("fullName")}
            placeholder={auth("nameExample")}
            className={inputClass}
            required
            maxLength={200}
            value={name}
            onChange={(e) => {
              changed("fullName");
              setName(e.target.value);
            }}
            aria-invalid={Boolean(nameError) || undefined}
            aria-describedby={nameError ? id + "-name-error" : undefined}
          />
          {nameError && (
            <p id={id + "-name-error"} className="admin-error">
              {nameError}
            </p>
          )}
        </Field>
        <Field id={id + "-email"} label={auth("loginEmail")} required>
          <input
            id={id + "-email"}
            name="email"
            aria-label={auth("loginEmail")}
            placeholder="name@company.kz"
            className={inputClass}
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            value={email}
            onChange={(e) => {
              changed("email");
              setEmail(e.target.value);
            }}
            aria-invalid={Boolean(emailError) || undefined}
            aria-describedby={emailError ? id + "-email-error" : undefined}
          />
          {emailError && (
            <p id={id + "-email-error"} className="admin-error">
              {emailError}
            </p>
          )}
        </Field>
        <Field id={id + "-role"} label={t("role")} required>
          <Choice
            id={id + "-role"}
            name="role"
            ariaLabel={t("role")}
            value={role}
            options={eligibleRoles.map((v) => ({ value: v, label: roles(v) }))}
            onChange={(v) => {
              const next = eligibleRoles.find((r) => r === v);
              if (!next) return;
              setRole(next);
              changed("role");
              changed("organizationId");
              const options = organizations.filter((o) => allowed(o, next));
              select(
                options.some((o) => o.id === selected)
                  ? selected
                  : options.length === 1 && options[0].type === "imbc"
                    ? options[0].id
                    : "",
              );
            }}
          />
        </Field>
        <Field id={id + "-organizationId"} label={t("organization")} required>
          <Choice
            id={id + "-organizationId"}
            name="organizationId"
            ariaLabel={t("organization")}
            placeholder={t("chooseOrganization")}
            value={selected}
            options={candidates.map((o) => ({ value: o.id, label: o.name }))}
            onChange={(v) => {
              if (candidates.some((o) => o.id === v)) {
                changed("organizationId");
                select(v);
              }
            }}
          />
          {invalid.has("organizationId") && (
            <p className="admin-error" role="alert">
              {t("fieldErrors.organization")}
            </p>
          )}
        </Field>
        {action.isError && !emailError && !nameError && (
          <p className="admin-error" role="alert">
            {problem(action.error)}
          </p>
        )}
      </form>
    </Panel>
  );
}
