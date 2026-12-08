import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";
import { PORTAL_NEWS_DIGEST_FREQUENCIES, portalNewsList } from "@imbc/contracts";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { useDigest, type DigestDraft } from "./digest-state";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";

/**
 * News digest of the operator (OP-07 prototype: «Дайджест новостей», «Сразу / Еженедельно / Ежемесячно»).
 * The news page and the optional email digest share a period. Email requires separate consent. «Сразу» keeps the usual feed and notices; a weekly or monthly digest summarises the previous calendar
 * week or month (Asia/Almaty, the period comes from the server). The choice is stored by the server, not the browser.
 */
/** `F.notificationDigestButton`: the button with the current state; opens the settings panel at the digest card. */
export function DigestButton({ actor, onOpen }: { actor: string; onOpen: () => void }) {
  const t = useTranslations("portalNews.digest");
  const digest = useDigest(actor).data;
  const state = digest ? (digest.enabled ? t("frequency." + digest.frequency) : t("off")) : null;
  return (
    <button
      type="button"
      id="news-digest-button"
      className="news-digest-button button button--secondary inline-flex items-center justify-center gap-2 h-9 px-4 text-[13px] rounded-[8px] bg-white hover:bg-slate-100 border border-border text-slate-700 font-medium transition-colors cursor-pointer whitespace-nowrap"
      aria-label={state ? t("configure", { state }) : t("title")}
      data-fa="notification-settings"
      data-fv="digest"
      onClick={onOpen}
    >
      <Icon name="newspaper" />
      <span>{t("title")}</span>
      {state ? (
        <span className="notification-digest-status" data-enabled={String(digest!.enabled)}>
          <span className="notification-digest-dot" aria-hidden="true" />
          {state}
        </span>
      ) : null}
    </button>
  );
}

/** The digest card at the top of the notification settings panel (`notification-digest-card` of the prototype). */
export function DigestCard({ value, onChange, busy, focus }: {
  value: DigestDraft;
  onChange: (next: DigestDraft) => void;
  busy: boolean;
  focus?: boolean;
}) {
  const t = useTranslations("portalNews.digest");
  return (
    <section id="notification-digest-block" className="notification-digest-card" aria-labelledby="notification-digest-label">
      <div className="notification-setting-heading">
        <h3 id="notification-digest-label">{t("title")}</h3>
        <button
          type="button"
          id="notification-setting-digestEnabled"
          className="notification-setting-toggle"
          role="switch"
          aria-checked={value.enabled}
          aria-labelledby="notification-digest-label"
          disabled={busy}
          autoFocus={focus}
          onClick={() => onChange({ ...value, enabled: !value.enabled, emailEnabled: false })}
        >
          <span className="notification-switch-track" aria-hidden="true">
            <span className="notification-switch-thumb" />
          </span>
        </button>
      </div>
      <p className="notification-digest-description">{t("description")}</p>
      <div id="notification-digest-frequency" className="notification-digest-frequency" hidden={!value.enabled}>
        <fieldset disabled={!value.enabled || busy}>
          <legend>{t("legend")}</legend>
          <div className="notification-frequency-group">
            {PORTAL_NEWS_DIGEST_FREQUENCIES.map((f) => (
              <label key={f} className="notification-frequency-option">
                <input
                  type="radio"
                  id={"notification-frequency-" + f}
                  name="notificationDigestFrequency"
                  value={f}
                  checked={value.frequency === f}
                  onChange={() => onChange({ ...value, frequency: f, emailEnabled: f === "immediate" ? false : value.emailEnabled })}
                />
                <span>{t("frequency." + f)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {value.frequency !== "immediate" && <label className="notification-frequency-option">
          <input type="checkbox" checked={value.emailEnabled} disabled={!value.enabled || busy}
            onChange={e => onChange({...value, emailEnabled:e.target.checked})} />
          <span>{t("emailOptIn")}</span>
        </label>}
      </div>
    </section>
  );
}

/**
 * The digest itself on the news page: the news of the previous week or month in one card, with the newest headlines
 * and a link that applies the period to the feed. The headlines come from the same news projection as the feed.
 */
export function DigestSummary({ actor, onShow }: { actor: string; onShow: (period: { from: string; to: string }) => void }) {
  const t = useTranslations("portalNews.digest");
  const news = useTranslations("portalNews");
  const lang = useLocale();
  const format = useFormat();
  const digest = useDigest(actor).data;
  const period = digest?.enabled && digest.frequency !== "immediate" ? digest.period : null;
  const items = useQuery({
    queryKey: ["portal-news", "digest-summary", actor, lang, period?.from, period?.to],
    enabled: !!period,
    retry: false,
    queryFn: async ({ signal }) =>
      portalNewsList.parse(
        await api("/v1/news?" + new URLSearchParams({ from: period!.from, to: period!.to, limit: "3", language: lang }), { signal }),
      ),
  });
  if (!period || !digest || !items.data) return null;
  const total = items.data.total;
  return (
    <section className="imbc-card news-digest-summary p-4 space-y-3" aria-labelledby="news-digest-summary-title" data-news-digest={digest.frequency}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-[8px] bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
            <Icon name="newspaper" />
          </span>
          <div className="min-w-0">
            <h2 id="news-digest-summary-title" className="font-heading text-[15px] font-bold text-slate-900">
              {t(digest.frequency === "weekly" ? "summaryWeekly" : "summaryMonthly")}
            </h2>
            <p className="text-xs text-slate-500 tabular-nums">
              {t("period", { from: format.dateNumeric(period.from), to: format.dateNumeric(period.to) })}
            </p>
          </div>
        </div>
        <Badge label={t("count", { count: total, total: format.number(total) })} tone={total ? "info" : "neutral"} />
      </div>
      {total ? (
        <ul className="space-y-1.5">
          {items.data.items.map((n) => (
            <li key={n.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
              <span className="text-slate-500 tabular-nums">{format.dateNumeric(n.publishedAt)}</span>
              <span className="font-medium text-slate-900 break-words">{n.title}</span>
              <span className="text-slate-500">· {news("triggers." + n.trigger)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-slate-500">{t("empty")}</p>
      )}
      {total ? (
        <Button small label={t("showAll")} icon="arrow-right" onClick={() => onShow(period)} />
      ) : null}
    </section>
  );
}
