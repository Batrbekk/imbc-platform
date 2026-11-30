import {
  type AdminAccount,
  type AdminAccountResult,
  changeEmailSchema,
  INVITABLE_ROLES,
  type Role,
} from "@imbc/contracts";
import {
  type ComponentProps,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Field as PortalField, inputClass } from "@/portal/ui/field";
import { Panel } from "@/portal/ui/panel";

import { type Action, problemCode, useAdminAction, useProblemMessage } from "./admin-actions";

/**
 * Куда уходит фокус при закрытии диалога: ссылка на элемент или функция (Base UI `finalFocus`).
 * Тип общий: им же пользуются диалоги справочников.
 */
export type FinalFocus = ComponentProps<typeof DialogContent>["finalFocus"];

/**
 * Диалог действия: своя переведённая кнопка «Отмена» (у встроенной подпись «Close» не переводится),
 * закрытие возвращает фокус на кнопку-триггер или на `finalFocus` (кнопку меню строки). Пока `locked`
 * (запрос в пути), диалог не закрывается ни Escape, ни щелчком по подложке: итог действия не придёт
 * на уже закрытый диалог. Общий каркас: им пользуются и диалоги справочников.
 */
export function AdminDialog({
  open,
  onOpenChange,
  trigger,
  finalFocus,
  locked = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement;
  finalFocus?: FinalFocus;
  locked?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && locked) return;
        onOpenChange(next);
      }}
    >
      {trigger && <DialogTrigger render={trigger} />}
      {/* 01.12.2026: окно в рамке шторки портала (`final-dialog`): 640 px, шапка и подвал с границей, тело прокручивается. */}
      <DialogContent
        showCloseButton={false}
        finalFocus={finalFocus}
        data-admin-dialog=""
        className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-[14px] bg-white p-0 text-[13px] text-slate-900 shadow-xl ring-0 sm:max-w-[640px]"
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Форма в диалоге: поля, ошибка запроса и кнопки. Enter в поле отправляет форму. После неудачной
 * проверки (`focusRequest` растёт) фокус уходит на первое поле с ошибкой. Пока запрос в пути, «Отмена»
 * недоступна (диалог не закрывается); `submitDisabled` — «Сохранить» недоступна, пока значение не изменено.
 */
export function DialogForm({
  title,
  description,
  submitLabel,
  cancelLabel,
  pending,
  submitDisabled = false,
  error,
  focusRequest,
  onSubmit,
  icon,
  children,
}: {
  /** Значок в шапке, как у шторки портала. */
  icon?: string;
  title: string;
  description?: string;
  submitLabel: string;
  /** Подпись «Отмена»; по умолчанию — из текстов аккаунтов, страницы с другими текстами передают свою. */
  cancelLabel?: string;
  pending: boolean;
  submitDisabled?: boolean;
  error?: string;
  focusRequest: number;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const t = useTranslations("adminAccounts");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (focusRequest) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (submitDisabled) return;
    onSubmit();
  };
  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogHeader className="flex flex-row items-center gap-3 border-b border-border px-6 py-4 text-left">
        {icon && (
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-primary-soft text-primary">
            <Icon name={icon} />
          </span>
        )}
        <DialogTitle className="font-heading text-[20px] font-bold leading-snug text-slate-900 wrap-anywhere">{title}</DialogTitle>
      </DialogHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
        {description && <DialogDescription className="text-[12px] leading-relaxed text-slate-500 wrap-anywhere">{description}</DialogDescription>}
        <FieldGroup className="gap-4">{children}</FieldGroup>
        {error && (
          <p className="admin-error" role="alert" data-dialog-error="">
            {error}
          </p>
        )}
      </div>
      <DialogFooter className="mx-0 mb-0 flex-row flex-wrap items-center justify-between gap-3 rounded-none border-t border-border bg-white px-6 py-4">
        <DialogClose disabled={pending} render={<button type="button" className={buttonClass()} />}>
          {cancelLabel ?? t("cancel")}
        </DialogClose>
        <button type="submit" className={buttonClass({ primary: true })} disabled={pending || submitDisabled}>
          {pending && <Spinner aria-hidden="true" />}
          {submitLabel}
        </button>
      </DialogFooter>
    </form>
  );
}

/** Текстовое поле с подсказкой и ошибкой, связанными через aria-describedby. */
export function TextField({
  id,
  label,
  value,
  onChange,
  error,
  hint,
  type = "text",
  inputMode,
  autoComplete,
  maxLength,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: ReactNode;
  type?: "text" | "email";
  /** Клавиатура на телефоне; поле остаётся текстовым, число из него не получается. */
  inputMode?: "numeric" | "text";
  autoComplete?: string;
  maxLength?: number;
}) {
  const describedBy = [hint && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type={type}
        inputMode={inputMode}
        autoComplete={autoComplete}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={!!error}
        aria-describedby={describedBy}
      />
      {hint && <FieldDescription id={`${id}-help`}>{hint}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

/**
 * Выпадающий список с подписью над ним; `items` с вариантом `null` — подпись пустого выбора (Base UI).
 * `emptyOption` — выбираемый первым пунктом вариант «ничего»: значение поля `null` (необязательное поле, как
 * «Без группы»); его выбор вызывает `onSelect`. `errorAction` — кнопка под сообщением об ошибке (например «Повторить»).
 */
export function SelectField<T extends string>({
  id,
  label,
  value,
  onChange,
  options,
  placeholder,
  emptyOption,
  disabled,
  error,
  errorAction,
  hint,
}: {
  id: string;
  label: string;
  value: T | null;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
  placeholder?: string;
  emptyOption?: { label: string; onSelect: () => void };
  disabled?: boolean;
  error?: string;
  errorAction?: ReactNode;
  hint?: string;
}) {
  const labelId = `${id}-label`;
  const nullLabel = emptyOption?.label ?? placeholder;
  const items = nullLabel ? [{ value: null, label: nullLabel }, ...options] : [...options];
  const describedBy = [hint && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel id={labelId} htmlFor={id}>
        {label}
      </FieldLabel>
      <Select
        items={items}
        value={value}
        disabled={disabled}
        // Base UI передаёт null, когда выбран пункт без значения: это «ничего» (если оно есть в списке) или сброс.
        onValueChange={(next) => {
          if (next === null) {
            emptyOption?.onSelect();
            return;
          }
          const option = options.find((o) => o.value === next);
          if (option) onChange(option.value);
        }}
      >
        <SelectTrigger
          id={id}
          className="w-full"
          aria-labelledby={labelId}
          aria-invalid={!!error}
          aria-describedby={describedBy}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {emptyOption && <SelectItem value={null}>{emptyOption.label}</SelectItem>}
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <FieldDescription id={`${id}-help`}>{hint}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
      {error && errorAction}
    </Field>
  );
}

/**
 * Смена роли сотрудника IMBC (AUTH-06): открытые сеансы завершаются сразу — сказано до сохранения. Шторка портала
 * (`Panel`, как `admin-user-form` прототипа); пока запрос в пути, она не закрывается.
 */
export function ChangeRoleDialog({
  account,
  open,
  onOpenChange,
  finalFocus,
}: {
  account: AdminAccount;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("adminAccounts");
  const action = useAdminAction({
    request: (role: Role) =>
      api<AdminAccountResult>(`/v1/admin/accounts/${account.id}/role`, { method: "PUT", json: { role } }),
    done: () => t("roleChanged", { email: account.email }),
  });
  if (!open) return null;
  return <RoleForm account={account} action={action} close={() => { onOpenChange(false); finalFocus.current?.focus(); }} />;
}

function RoleForm({ account, action, close }: { account: AdminAccount; action: Action<Role>; close: () => void }) {
  // Адрес на момент открытия: перечитанный после успеха список не меняет заголовок закрывающейся шторки.
  const [email] = useState(account.email);
  const t = useTranslations("adminAccounts");
  const roles = useTranslations("roles");
  const problem = useProblemMessage();
  const id = useId();
  const imbcRoles: readonly Role[] = INVITABLE_ROLES.imbc;
  const [role, setRole] = useState<Role | null>(imbcRoles.includes(account.role) ? account.role : null);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => action.reset(), []); // eslint-disable-line react-hooks/exhaustive-deps -- новая шторка начинает без прежней ошибки
  const submit = () => {
    if (!role) {
      setInvalid(true);
      document.getElementById(`${id}-role`)?.focus();
      return;
    }
    action.run(role, { onSuccess: close });
  };
  return (
    <Panel
      open
      icon="user-switch"
      kind="admin-user-role"
      title={t("changeRoleTitle", { email })}
      dirty={role !== account.role}
      onClose={() => {
        if (!action.isPending) close();
      }}
      footer={
        <>
          <PortalButton label={t("cancel")} disabled={action.isPending} onClick={close} />
          <PortalButton primary type="submit" form={`${id}-form`} label={t("save")} disabled={action.isPending || role === account.role} />
        </>
      }
    >
      <form id={`${id}-form`} className="admin-form" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="admin-secondary">{t("changeRoleHint")}</p>
        <fieldset id={`${id}-role`} aria-label={t("role")}>
          <legend>{t("role")} *</legend>
          {imbcRoles.map((value) => (
            <label className="admin-check" key={value}>
              <input
                type="radio"
                name={`${id}-role`}
                value={value}
                checked={role === value}
                onChange={() => {
                  setRole(value);
                  setInvalid(false);
                  if (action.isError) action.reset();
                }}
              />{" "}
              {roles(value)}
            </label>
          ))}
          {invalid && <p className="admin-error" role="alert">{t("fieldErrors.role")}</p>}
        </fieldset>
        {action.isError && <p className="admin-error" role="alert">{problem(action.error)}</p>}
      </form>
    </Panel>
  );
}

/**
 * Смена почты-логина производителя (ADM-05, MAN-05): сеансы и доверенные устройства завершаются, код
 * подтверждения приходит на новый адрес. Шторка портала; ошибка «адрес занят» — у поля.
 */
export function ChangeEmailDialog({
  account,
  open,
  onOpenChange,
  finalFocus,
}: {
  account: AdminAccount;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("adminAccounts");
  const action = useAdminAction({
    request: (email: string) =>
      api<AdminAccountResult>(`/v1/admin/accounts/${account.id}/email`, { method: "PUT", json: { email } }),
    done: (result) => t("emailChanged", { email: result.account.email }),
  });
  if (!open) return null;
  return <EmailForm account={account} action={action} close={() => { onOpenChange(false); finalFocus.current?.focus(); }} />;
}

function EmailForm({ account, action, close }: { account: AdminAccount; action: Action<string>; close: () => void }) {
  const [email] = useState(account.email);
  const t = useTranslations("adminAccounts");
  const problem = useProblemMessage();
  const id = useId();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  useEffect(() => action.reset(), []); // eslint-disable-line react-hooks/exhaustive-deps -- новая шторка начинает без прежней ошибки
  const code = problemCode(action.error);
  // Письмо на новый адрес уходит только приглашённому (установка пароля); у неактивного и заблокированного
  // его нет — подсказка не обещает ни сеансов, ни письма.
  const emailHint =
    account.state === "invited"
      ? `${t("changeEmailHint")} ${t("changeEmailInvitedHint")}`
      : account.state === "inactive" || account.state === "blocked"
        ? t("changeEmailHintIdle")
        : t("changeEmailHint");
  const submit = () => {
    const parsed = changeEmailSchema.safeParse({ email: value });
    if (!parsed.success) {
      setInvalid(true);
      document.getElementById(`${id}-email`)?.focus();
      return;
    }
    action.run(parsed.data.email, {
      onSuccess: close,
      onError: (error) => {
        if (problemCode(error) === "email_exists") document.getElementById(`${id}-email`)?.focus();
      },
    });
  };
  const fieldError = invalid ? t("fieldErrors.email") : code === "email_exists" ? t("errors.email_exists") : undefined;
  return (
    <Panel
      open
      icon="at"
      kind="admin-user-email"
      title={t("changeEmailTitle", { email })}
      dirty={Boolean(value)}
      onClose={() => {
        if (!action.isPending) close();
      }}
      footer={
        <>
          <PortalButton label={t("cancel")} disabled={action.isPending} onClick={close} />
          <PortalButton primary type="submit" form={`${id}-form`} label={t("save")} disabled={action.isPending} />
        </>
      }
    >
      <form id={`${id}-form`} className="admin-form" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="admin-secondary">{emailHint}</p>
        <PortalField id={`${id}-email`} label={t("newEmail") + " *"}>
          <input
            id={`${id}-email`}
            type="email"
            autoFocus
            autoComplete="off"
            maxLength={254}
            className={inputClass}
            aria-label={t("newEmail")}
            aria-invalid={Boolean(fieldError) || undefined}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setInvalid(false);
              if (action.isError) action.reset();
            }}
          />
          {fieldError && <p className="admin-error" role="alert">{fieldError}</p>}
        </PortalField>
        {action.isError && code !== "email_exists" && <p className="admin-error" role="alert">{problem(action.error)}</p>}
      </form>
    </Panel>
  );
}
