import { catalogDownloadContext, destinationFor, helpFeed, type Role } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { useLiveRefresh,WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { api,ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Icon } from "@/portal/ui/icon";
import { GhostButton, Button } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { SkeletonCards } from "@/portal/ui/skeleton";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
const icons = {
  catalogue: "buildings",
  profile: "identification-card",
  analytics: "chart-bar",
  inquiries: "chats-circle",
  access: "key",
  tasks: "list-checks",
  development: "plant",
  documents: "files",
};
const screens = {
  operator: "HELP",
  observer: "OBS-HELP",
  director: "GD-help",
  expert: "SME-help",
  administrator: "ADM-help",
  manufacturer: "MFR-HELP",
};
export function HelpPage() {
  const me = useMe({ revalidateSensitiveView: true }),
    t = useTranslations("portalHelp");
  if (me.isError) return <ErrorState title={t("error")} onRetry={() => void me.refetch()} />;
  if (!me.data) return <SkeletonCards />;
  const context = catalogDownloadContext(me.data.user);
  return <Reader key={context} context={context} role={me.data.user.role} />;
}
function Reader({ role, context }: { role: Role; context: string }) {
  const t = useTranslations("portalHelp"),
    names = useTranslations("portal.roles"),
    lang = useLocale(),
    loc = useLocation(),
    small = useSmallScreen();
  const [search, setSearch] = useState(""),
    [topic, setTopic] = useState(""),
    [opened, setOpened] = useState<string | null>(null),
    [notice, setNotice] = useState(""),
    input = useRef<HTMLInputElement>(null);
  const read = useQuery({
    queryKey: ["help", "reader", context, lang],
    queryFn: async ({ signal }) =>
      helpFeed.parse(
        await api("/v1/help?language=" + lang, { signal, passive: true, headers: { "x-imbc-help-context": context } }),
      ),
    refetchOnWindowFocus:false,
    retry: false,
    gcTime: 0,
  });
  useLiveRefresh(!(read.error instanceof ApiError && [401,403,409].includes(read.error.status)),WORKFLOW_REFRESH_MS,()=>read.refetch({cancelRefetch:false,throwOnError:true}));
  const home = destinationFor(role, null),
    from = destinationFor(role, loc.state?.from),
    back = from.split(/[?#]/)[0] === "/help" ? home : from;
  if (read.isError) return <ErrorState title={t("error")} onRetry={() => void read.refetch()} />;
  if (!read.data) return <SkeletonCards />;
  const items = read.data.items,
    email = read.data.supportEmail,
    categories = [...new Set(items.map((a) => a.category))],
    sel = categories.some((x) => x === topic) ? topic : "",
    needle = search.trim().toLocaleLowerCase(lang);
  const rows = items.filter(
    (a) =>
      (!sel || sel === a.category) &&
      [a.content, a.title, t("topic." + a.category)].some((v) => v.toLocaleLowerCase(lang).includes(needle)),
  );
  const current = opened ?? items[0]?.id,
    clear = () => {
      setSearch("");
      input.current?.focus();
    };
  return (
    <section
      className="help-page" data-cabinet-result="role-help"
      data-screen={screens[role]}
      data-role-help={role === "expert" ? "sme" : role === "administrator" ? "admin" : role}
    >
      <header className="help-hero">
        <div className="help-hero-heading">
          <div>
            <h1 className="page-title">{t("helpTitle")}</h1>
            <p className="section-subtitle">{names(role)}</p>
          </div>
          <Link to={back} className="help-back">
            <Icon name="arrow-left" />
            {t("back")}
          </Link>
        </div>
        <div className="help-search">
          <Icon name="magnifying-glass" />
          <input
            ref={input}
            id="help-search-input"
            type="search"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("searchHelp")}
            aria-label={t("searchHelp")}
            aria-controls="help-faq-list"
          />
          <button type="button" id="help-search-clear" aria-label={t("clear")} hidden={!search} onClick={clear}>
            <Icon name="x" />
          </button>
        </div>
      </header>
      <div className="help-categories" role="group" aria-label={t("topics")}>
        {categories.map((c) => (
          <button
            type="button"
            key={c}
            className="help-category"
            data-help-category={c}
            aria-pressed={c === sel}
            onClick={() => setTopic(c === sel ? "" : c)}
          >
            <span className="help-category-icon">
              <Icon name={icons[c]} />
            </span>
            <span className="help-category-copy">
              <span className="help-category-title">{t("topic." + c)}</span>
              <span className="help-category-description">
                {t("count", { n: items.filter((a) => a.category === c).length })}
              </span>
            </span>
          </button>
        ))}
      </div>
      <div className="help-main">
        <section className="help-faq-card" aria-labelledby="help-faq-title">
          <header className="help-faq-heading">
            <div>
              <h2 id="help-faq-title" className="section-title">
                {t("faq")}
              </h2>
              <p id="help-current-category" className="section-subtitle">
                {sel ? t("topic." + sel) : t("allTopics")}
              </p>
            </div>
            <span id="help-result-count" className="help-result-count" aria-live="polite">
              {t("count", { n: rows.length })}
            </span>
          </header>
          <div id="help-faq-list">
            {rows.map((a) => {
              const open = current === a.id;
              return (
                <article key={a.id} className="help-faq-item">
                  <h3>
                    <button
                      id={"help-question-" + a.id}
                      className="help-faq-trigger"
                      type="button"
                      aria-expanded={open}
                      aria-controls={"help-answer-" + a.id}
                      onClick={() => setOpened(open ? "" : a.id)}
                    >
                      <span className="help-faq-question">
                        <span className="help-category-tag">{t("topic." + a.category)}</span>
                        <span>{a.title}</span>
                      </span>
                      <span className="help-faq-chevron">
                        <Icon name="caret-down" />
                      </span>
                    </button>
                  </h3>
                  <div
                    id={"help-answer-" + a.id}
                    className="help-faq-panel"
                    data-open={open}
                    role="region"
                    aria-labelledby={"help-question-" + a.id}
                    aria-hidden={!open}
                  >
                    <div className="help-faq-answer">
                      <p className="whitespace-pre-line">{a.content}</p>
                    </div>
                  </div>
                </article>
              );
            })}
            {!rows.length && (
              <EmptyState icon="question"
                title={t("empty")}
                subtitle={search || sel ? t("emptyHint") : ""}
                action={
                  !!(search || sel) && (
                    <Button
                      icon="arrow-counter-clockwise"
                      label={t("reset")}
                      onClick={() => {
                        setTopic("");
                        clear();
                      }}
                    />
                  )
                }
              />
            )}
          </div>
        </section>
        <aside className="help-sidebar">
          <section className="help-side-card help-support">
            <div className="help-support-heading">
              <span className="help-support-icon">
                <Icon name="chats-circle" />
              </span>
              <h2>{t("support")}</h2>
            </div>
            {email ? (
              <>
                <p className="help-support-status">
                  <span aria-hidden="true" />
                  {t("supportHours")}
                </p>
                <div className="help-support-email">
                  <span>{email}</span>
                  <GhostButton
                    icon="copy"
                    label={t("copyEmail")}
                    onClick={() => {
                      void (async () => {
                        try {
                          await navigator.clipboard.writeText(email);
                          setNotice("copied");
                        } catch {
                          setNotice("copyFailed");
                        }
                      })();
                    }}
                  />
                </div>
              </>
            ) : (
              <p className="help-support-status">{t("unconfigured")}</p>
            )}
            {role === "operator" && !small ? (
              <Link to="/operator/requests?compose=imbc" className="help-primary">
                <Icon name="chat-circle-text" />
                {t("write")}
              </Link>
            ) : email ? (
              <a href={"mailto:" + email} className="help-primary">
                <Icon name="envelope-simple" />
                {t("write")}
              </a>
            ) : null}
            {notice && <span role="status">{t(notice)}</span>}
          </section>
        </aside>
      </div>
    </section>
  );
}
