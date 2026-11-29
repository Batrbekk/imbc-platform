import {
  INVITABLE_ROLES,
  inviteAccountSchema,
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

/** Invite the account to the selected real organization. The identity service sends its one-use action to the recipient. */
export function InviteAccount({ organizations }: { organizations: AdminOrganization[] }) {
  const t = useTranslations("adminAccounts"),
    [open, show] = useState(false);
  return (
    <>
      <button type="button" className="button button--primary h-9 px-4 text-[13px]" onClick={() => show(true)}>
        <Icon name="plus" />
        {t("inviteUser")}
      </button>
      {open && <InviteForm organizations={organizations} close={() => show(false)} />}
    </>
  );
}
function InviteForm({ organizations, close }: { organizations: AdminOrganization[]; close: () => void }) {
  const t = useTranslations("adminAccounts"),
    roles = useTranslations("roles"),
    id = useId(),
    problem = useProblemMessage();
  const [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [role, setRole] = useState<FormRole>("operator"),
    [organizationId, select] = useState("");
  const [invalid, errors] = useState<Set<Issue>>(new Set());
  const action = useAdminAction({
    request: (input: Input) => api<AdminAccountResult>("/v1/admin/accounts", { method: "POST", json: input }),
    done: (r) => t("invited", { email: r.account.email }),
  });
  const changed = (k: Issue) => {
    errors((old) => new Set([...old].filter((i) => i !== k)));
    if (action.isError) action.reset();
  };
  const candidates = organizations.filter((o) => allowed(o, role));
  const selected = candidates.some((o) => o.id === organizationId) ? organizationId : "";
  const emailError = invalid.has("email")
    ? t("fieldErrors.email")
    : problemCode(action.error) === "email_exists"
      ? t("errors.email_exists")
      : undefined;
  function submit() {
    if (action.isPending || window.matchMedia("(max-width: 768px)").matches) return;
    const parsed = inviteAccountSchema.safeParse({ email, fullName: name, organizationId: selected, role });
    if (!parsed.success || !selected) {
      const issues = new Set<Issue>(!parsed.success ? parsed.error.issues.map((i) => i.path[0] as Issue) : []);
      if (!selected) issues.add("organizationId");
      errors(issues);
      const bad = (["fullName", "email", "role", "organizationId"] as const).find((k) => issues.has(k));
      if (bad) document.getElementById(id + "-" + bad)?.focus();
      return;
    }
    action.run(parsed.data, {
      onSuccess: close,
      onError: (e) => {
        if (problemCode(e) === "email_exists") document.getElementById(id + "-email")?.focus();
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
      dirty={Boolean(name || email || selected || role !== "operator")}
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
            {t("invite")}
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
        <Field id={id + "-fullName"} label={t("name") + " *"}>
          <input
            id={id + "-fullName"}
            name="fullName"
            aria-label={t("name")}
            className={inputClass}
            required
            maxLength={200}
            value={name}
            onChange={(e) => {
              changed("fullName");
              setName(e.target.value);
            }}
            aria-invalid={invalid.has("fullName") || undefined}
            aria-describedby={invalid.has("fullName") ? id + "-name-error" : undefined}
          />
          {invalid.has("fullName") && (
            <p id={id + "-name-error"} className="admin-error">
              {t("fieldErrors.fullName")}
            </p>
          )}
        </Field>
        <Field id={id + "-email"} label={t("email") + " *"}>
          <input
            id={id + "-email"}
            name="email"
            aria-label={t("email")}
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
        <Field id={id + "-role"} label={t("role") + " *"}>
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
        <Field id={id + "-organizationId"} label={t("organization") + " *"}>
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
        {action.isError && !emailError && (
          <p className="admin-error" role="alert">
            {problem(action.error)}
          </p>
        )}
      </form>
    </Panel>
  );
}
