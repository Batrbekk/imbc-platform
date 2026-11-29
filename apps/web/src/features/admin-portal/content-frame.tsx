import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Tabs } from "@/portal/ui/tabs";

const paths = {
  forecast: "/admin/forecast",
  nda: "/admin/nda",
  help: "/admin/content/help",
  news: "/admin/content/news",
} as const;
export type ContentTab = keyof typeof paths;
/** ADM-04 tabs point to the four existing independent, authorized workspaces. */
export function AdminContentFrame({ current, children }: { current: ContentTab; children: ReactNode }) {
  const t = useTranslations("adminContent"),
    navigate = useNavigate();
  return (
    <section data-screen="ADM-04" className="admin-page space-y-5 print:hidden">
      <PortalPageTitle title={t("title")} />
      <Tabs
        scope={t("title")}
        current={current}
        items={(Object.keys(paths) as ContentTab[]).map((k) => [k, t(k)] as const)}
        onChange={(v) => {
          if (v !== current && Object.hasOwn(paths, v)) void navigate(paths[v as ContentTab]);
        }}
      />
      {children}
    </section>
  );
}
