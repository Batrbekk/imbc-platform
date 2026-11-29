import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { Tabs } from "@/portal/ui/tabs";

const paths = {
  accounts: "/admin/accounts",
  organizations: "/admin/accounts?tab=organizations",
  assignment: "/admin/reviews",
  invitations: "/admin/migration-invitations",
} as const;

export type UsersTab = keyof typeof paths;

/** The migration records and SME assignments retain their established, independently guarded URLs. */
export function AdminUserTabs({ current }: { current: UsersTab }) {
  const t = useTranslations("adminUsers");
  const navigate = useNavigate();
  return (
    <Tabs
      scope={t("title")}
      current={current}
      items={(Object.keys(paths) as UsersTab[]).map((tab) => [tab, t(tab)] as const)}
      onChange={(value) => {
        if (Object.hasOwn(paths, value)) void navigate(paths[value as UsersTab]);
      }}
    />
  );
}
