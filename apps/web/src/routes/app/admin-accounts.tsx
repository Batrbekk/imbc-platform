import { can } from "@imbc/contracts";
import { Navigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { AccountDirectory } from "@/features/admin-users/directory";
import { OrganizationsTab } from "@/features/admin-users/organizations";
import { useMe } from "@/lib/session";

import { AccountSurface } from "./admin-actions";

/**
 * Кабинет администратора IMBC: организации и аккаунты (ADM-01, ADM-02, ADM-03, ADM-05, GEN-05).
 * Профиля производителя, БИН и документов нет ни в ответе, ни на странице (ADM-06). Ответ читается без
 * строгой схемы: новое необязательное поле API страницу не ломает (NFR-06). Права проверяет сервер
 * (GEN-08); интерфейс только не предлагает недоступное.
 */
export function AdminAccountsPage() {
  const [params] = useSearchParams(), session = useMe(), a = useTranslations("adminAccounts");
  if (!session.isSuccess || session.data.user.role !== "administrator" || session.data.user.organizationType !== "imbc" ||
      !can(session.data.user.role, "accounts.manage")) {
    return <><PageTitle title={a("title")}/><p role={session.isPending ? "status" : "alert"}>{session.isPending ? a("title") : a("errors.forbidden")}</p></>;
  }
  const user = session.data.user;
  if (params.get("tab") === "assignment") return <Navigate replace to="/admin/reviews" />;
  if (params.get("tab") === "invitations") return <Navigate replace to="/admin/migration-invitations" />;
  return <AccountSurface.Provider value>
    {params.get("tab") === "organizations" ? <OrganizationsTab/> :
      <AccountDirectory key={[user.id, user.organizationId, params.get("state"), params.get("role")].join(":")}
        actorId={user.id} orgId={user.organizationId} initialState={params.get("state")} initialRole={params.get("role")}/>}
  </AccountSurface.Provider>;
}

