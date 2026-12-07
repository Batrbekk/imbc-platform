import {
  CREATABLE_ORGANIZATION_TYPES,
  createOrganizationSchema,
  deleteOrganizationResultSchema,
  editOrganizationSchema,
  organizationDetailSchema,
  type AdminOrganization,
  type AdminOrganizationResult,
  type OrganizationDetail,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { api, ApiError } from "@/lib/api";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Field, inputClass } from "@/portal/ui/field";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { toast } from "@/portal/ui/toast-store";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ADMIN_ACCOUNTS_KEY, useProblemMessage } from "@/routes/app/admin-actions";

type CreatableType = (typeof CREATABLE_ORGANIZATION_TYPES)[number];
export type OrganizationPanelMode = { kind: "view"; org: AdminOrganization } | { kind: "edit"; org: AdminOrganization } | { kind: "create" };

/** Бейдж типа организации, как `roleBadge` прототипа: оператор — синий, наблюдатель — серый. */
export function OrganizationTypeBadge({ type }: { type: AdminOrganization["type"] }) {
  const t = useTranslations("adminAccounts");
  return <Badge label={t(`typeValue.${type}`)} tone={type === "operator" ? "info" : "neutral"} />;
}

/**
 * Подтверждение удаления (прототип `admin-org-delete`: шторка `alert` с названием, пояснением, «Отмена» и «Удалить»).
 * Сервер удаляет мягко и только без действующих учётных записей, отзывает ключи Pull API и пишет аудит (ADM-03,
 * DBML 28.11); отказ «есть учётные записи» закрывает шторку и перечитывает список, как в прототипе.
 */
export function OrganizationDelete({ org, close }: { org: AdminOrganization; close: () => void }) {
  const t = useTranslations("adminOrganizations");
  const cache = useQueryClient();
  const problem = useProblemMessage();
  const [error, setError] = useState<string | null>(null);
  const commit = useMutation({
    mutationFn: async () => deleteOrganizationResultSchema.parse(await api<unknown>("/v1/admin/organizations/" + org.id, { method: "DELETE" })),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ADMIN_ACCOUNTS_KEY });
      close();
      toast(t("deleted"), { type: "success" });
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) void cache.invalidateQueries({ queryKey: ADMIN_ACCOUNTS_KEY });
      if (err instanceof ApiError && (err.code === "organization_has_accounts" || err.code === "not_found")) {
        close();
        toast(err.code === "not_found" ? problem(err) : t("hasAccounts"), { type: "warning", important: true });
      } else setError(problem(err));
    },
  });
  return (
    <Panel
      open
      alert
      icon="trash"
      kind="admin-organization-delete"
      title={t("deleteTitle")}
      onClose={() => {
        if (!commit.isPending) close();
      }}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" disabled={commit.isPending} />
          <Button danger label={t("delete")} data-fa="admin-org-delete-confirm" data-fv={org.id} disabled={commit.isPending} onClick={() => commit.mutate()} />
        </>
      }
    >
      <div className="space-y-2">
        <strong>{org.name}</strong>
        <p>{t("deleteBody")}</p>
        {error && (
          <p className="text-xs text-red-700" role="alert">
            {error}
          </p>
        )}
      </div>
    </Panel>
  );
}

/**
 * Шторки вкладки «Организации» (ADM-03, прототип `admin-org-detail` и `admin-organization`): карточка, правка и
 * добавление. Название и примечание правит PUT с ожидаемыми значениями; «Основной оператор» — отдельный
 * PUT major-operator (GEN-05); тип задаётся только при создании (изменение типа не принято, delta v1.4).
 */
export function OrganizationPanel({
  mode,
  access,
  close,
  invite,
}: {
  mode: OrganizationPanelMode;
  /** «Доступ к API»: число действующих ключей оператора; undefined — неизвестно. */
  access?: ReactNode;
  close: () => void;
  /** После добавления: открыть приглашение в новую организацию. */
  invite: (organizationId: string) => void;
}) {
  if (mode.kind === "create") return <OrganizationEditor close={close} invite={invite} />;
  return <OrganizationRecord org={mode.org} editing={mode.kind === "edit"} access={access} close={close} invite={invite} />;
}

function OrganizationRecord({
  org,
  editing,
  access,
  close,
  invite,
}: {
  org: AdminOrganization;
  editing: boolean;
  access?: ReactNode;
  close: () => void;
  invite: (organizationId: string) => void;
}) {
  const t = useTranslations("adminOrganizationDetail"),
    o = useTranslations("adminOrganizations");
  const uri = "/v1/admin/organizations/" + org.id;
  const detail = useQuery({
    queryKey: ["admin", "organization", org.id],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => organizationDetailSchema.parse(await api<unknown>(uri, { signal })),
  });
  if (editing) {
    if (detail.isSuccess && detail.data.canEdit)
      return <OrganizationEditor current={detail.data} close={close} invite={invite} reload={() => void detail.refetch()} />;
    // Row → Edit opens the editor immediately, including while its record and field permissions are loading.
    // No inputs or Save until the complete version used by PUT's optimistic concurrency check is available.
    return (
      <Panel open kind="admin-organization-edit" icon="buildings" title={o("editTitle")} onClose={close}
        footer={<Button label={o("cancel")} onClick={close} />}>
        {detail.isPending ? <p role="status">{t("loading")}</p> :
          detail.isError ? <div role="alert">{t("unavailable")} <Button label={t("retry")} onClick={() => void detail.refetch()} /></div> :
          <p role="status">{t("editUnavailable")}</p>}
      </Panel>
    );
  }
  const d = detail.data;
  return (
    <Panel open kind="admin-organization" icon="buildings" title={d?.name ?? org.name} onClose={close} footer={<Button label={t("close")} onClick={close} />}>
      {detail.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : detail.isError ? (
        <div role="alert">
          {t("unavailable")} <Button label={t("retry")} onClick={() => void detail.refetch()} />
        </div>
      ) : (
        <div className="admin-form" data-cabinet-result="admin-organization-detail">
          <Property label={o("type")}>
            <OrganizationTypeBadge type={detail.data.type} />
          </Property>
          <Property label={o("main")}>{detail.data.isMajorOperator ? o("yes") : o("no")}</Property>
          <Property label={o("accountsCount")}>{String(detail.data.members)}</Property>
          {detail.data.type === "operator" && access !== undefined && <Property label={o("api")}>{access}</Property>}
          {detail.data.note && <Property label={o("domain")}>{detail.data.note}</Property>}
        </div>
      )}
    </Panel>
  );
}

type EditorError = "name" | "duplicate" | "managed" | "problem";

function OrganizationEditor({
  current,
  close,
  invite,
  reload,
}: {
  current?: OrganizationDetail;
  close: () => void;
  invite: (organizationId: string) => void;
  reload?: () => void;
}) {
  const t = useTranslations("adminOrganizationDetail"),
    o = useTranslations("adminOrganizations"),
    a = useTranslations("adminAccounts"),
    problem = useProblemMessage(),
    small = useSmallScreen(),
    id = useId(),
    cache = useQueryClient();
  const [name, setName] = useState(current?.name ?? ""),
    [note, setNote] = useState(current?.note ?? ""),
    [type, setType] = useState<CreatableType>(current?.type === "observer" ? "observer" : "operator"),
    [major, setMajor] = useState(current?.isMajorOperator ?? false),
    [error, fail] = useState<{ kind: EditorError; cause?: unknown } | null>(null);
  const creating = !current;
  const commit = useMutation({
    mutationFn: async () => {
      if (!current) {
        const input = createOrganizationSchema.parse({ name, type, isMajorOperator: type === "operator" && major, note });
        return (await api<AdminOrganizationResult>("/v1/admin/organizations", { method: "POST", json: input })).organization.id;
      }
      if (current.name !== name.trim() || current.note !== note.trim()) {
        const change = editOrganizationSchema.parse({ name, note, expected: { name: current.name, note: current.note } });
        organizationDetailSchema.parse(await api<unknown>("/v1/admin/organizations/" + current.id, { method: "PUT", json: change }));
      }
      if (current.type === "operator" && current.isMajorOperator !== major)
        await api<AdminOrganizationResult>(`/v1/admin/organizations/${current.id}/major-operator`, { method: "PUT", json: { isMajorOperator: major } });
      return current.id;
    },
    onSuccess: (organizationId) => {
      void cache.invalidateQueries({ queryKey: ADMIN_ACCOUNTS_KEY });
      void cache.invalidateQueries({ queryKey: ["admin", "organization", organizationId] });
      close();
      toast(o(creating ? "added" : "saved"), { type: "success", openLabel: o("invite"), open: () => invite(organizationId) });
    },
    onError: (err) => {
      const code = err instanceof ApiError ? err.code : "";
      // 404 и 409: список мог устареть (как у `useAdminAction`).
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) void cache.invalidateQueries({ queryKey: ADMIN_ACCOUNTS_KEY });
      if (code === "organization_changed") {
        // Как в прототипе: запись изменилась — шторка закрывается, список перечитывается, причина — в уведомлении.
        void cache.invalidateQueries({ queryKey: ADMIN_ACCOUNTS_KEY });
        reload?.();
        close();
        toast(t("changed"), { type: "warning", important: true });
      } else if (code === "organization_exists") fail({ kind: "duplicate" });
      else if (code === "organization_identity_managed") fail({ kind: "managed" });
      else fail({ kind: "problem", cause: err });
    },
  });
  const valid = createOrganizationSchema.safeParse({ name, type, isMajorOperator: type === "operator" && major, note }).success;
  const submit = () => {
    if (commit.isPending || small) return;
    if (!name.trim() || !valid) {
      fail({ kind: "name" });
      document.getElementById(id + "-name")?.focus();
      return;
    }
    fail(null);
    commit.mutate();
  };
  const dirty = creating
    ? Boolean(name || note || major || type !== "operator")
    : current.name !== name || current.note !== note || current.isMajorOperator !== major;
  const message =
    error?.kind === "problem"
      ? problem(error.cause)
      : error?.kind === "managed"
        ? t("managed")
        : null;
  return (
    <Panel
      open
      kind={creating ? "admin-organization-form" : "admin-organization-edit"}
      icon="buildings"
      title={o(creating ? "add" : "editTitle")}
      dirty={dirty}
      onClose={() => {
        if (!commit.isPending) close();
      }}
      footer={
        <>
          <button type="button" data-fa="close-panel" className="button h-9 px-4 text-[13px]" disabled={commit.isPending}>
            {o("cancel")}
          </button>
          <button type="submit" form={id + "-form"} className="button button--primary h-9 px-4 text-[13px]" disabled={commit.isPending}>
            {o(creating ? "create" : "save")}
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
        <Field id={id + "-name"} label={o("orgName") + " *"} hint={current && !current.canRename ? t("fixedName") : undefined}>
          <input
            id={id + "-name"}
            name="name"
            className={inputClass}
            required
            minLength={2}
            maxLength={300}
            readOnly={!!current && !current.canRename}
            value={name}
            aria-invalid={error?.kind === "name" || error?.kind === "duplicate" || undefined}
            onChange={(e) => {
              setName(e.target.value);
              if (error) fail(null);
            }}
          />
          {(error?.kind === "name" || error?.kind === "duplicate") && (
            <p className="admin-error" role="alert">
              {error.kind === "duplicate" ? t("duplicate") : o("enterName")}
            </p>
          )}
        </Field>
        <fieldset>
          <legend>{o("type")} *</legend>
          {CREATABLE_ORGANIZATION_TYPES.map((value) => (
            <label className="admin-check" key={value}>
              <input
                type="radio"
                name="type"
                value={value}
                checked={type === value}
                disabled={!creating}
                onChange={() => {
                  setType(value);
                  if (value !== "operator") setMajor(false);
                }}
              />{" "}
              {a(`typeValue.${value}`)}
            </label>
          ))}
          {!creating && <p className="admin-secondary">{o("typeFixed")}</p>}
        </fieldset>
        <div>
          <label className="admin-check">
            <input type="checkbox" name="main" checked={major} disabled={type !== "operator"} onChange={(e) => setMajor(e.target.checked)} />
            {o("main")}
          </label>
          <p className="admin-secondary">{o("mainHint")}</p>
        </div>
        <Field id={id + "-note"} label={o("domain")}>
          <input id={id + "-note"} name="note" className={inputClass} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {message && (
          <p className="admin-error" role="alert">
            {message}
          </p>
        )}
      </form>
    </Panel>
  );
}
