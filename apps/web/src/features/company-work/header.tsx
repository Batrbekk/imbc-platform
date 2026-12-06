import { type ReactNode, useEffect, useRef } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { PortalPageTitle } from "@/portal/ui/page-title";

export type CompanyWorkPage = "records" | "surveys" | "diligence" | "agar";

/**
 * Замечания владельца 06.12.2026: внутренние страницы компании у Специалиста IMBC и ГД («Внутренние записи»,
 * «Обследования», «Due Diligence», «AGAR / CDP») открываются с одной шапкой — название страницы, компания, возврат туда,
 * откуда пришли, и переход между этими страницами без возврата в карточку. Права на каждую страницу проверяет сервер
 * (GEN-08); ссылки только ведут на адреса, которые уже доступны ролям expert и director.
 */
export function CompanyWorkHeader({
  profileId,
  page,
  title,
  company,
  back,
  actions,
  from,
}: {
  profileId: string;
  page: CompanyWorkPage;
  title: string;
  company?: string;
  back: { to: string; label: string };
  actions?: ReactNode;
  /** Адрес возврата, который получит соседняя страница (`location.state.from`). */
  from?: string;
}) {
  const t = useTranslations("companyWork"),
    records = useTranslations("imbcRecords"),
    surveys = useTranslations("siteSurvey"),
    diligence = useTranslations("diligence"),
    agar = useTranslations("agarCdp");
  const links: [CompanyWorkPage, string, string][] = [
    ["records", `/imbc/profiles/${profileId}/records`, records("title")],
    ["surveys", `/imbc/profiles/${profileId}/site-surveys`, surveys("title")],
    ["diligence", `/imbc/profiles/${profileId}/due-diligence`, diligence("title")],
    ["agar", `/imbc/profiles/${profileId}/agar-cdp`, agar("title")],
  ];
  const nav = useRef<HTMLElement>(null);
  // На телефоне переключатель прокручивается по горизонтали (без переноса): текущая страница сразу видна.
  useEffect(() => {
    const box = nav.current,
      current = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (box && current && box.scrollWidth > box.clientWidth) box.scrollLeft = current.offsetLeft - box.offsetLeft - 16;
  }, [page]);
  return (
    <div className="company-work-header">
      <PageTitle title={title} />
      <PortalPageTitle
        title={title}
        subtitle={company}
        actions={
          <>
            {actions}
            <Link className={buttonClass()} to={back.to} data-fa="company-work-back">
              <Icon name="arrow-left" />
              <span>{back.label}</span>
            </Link>
          </>
        }
      />
      <nav ref={nav} className="company-work-nav" aria-label={t("nav")}>
        {links.map(([key, to, label]) => (
          <Link key={key} to={to} state={from ? { from } : undefined} aria-current={key === page ? "page" : undefined}>
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
