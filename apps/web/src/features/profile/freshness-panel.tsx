import { SECTION_KINDS, profileFreshnessHistorySchema, type ProfileFreshnessReview, type SectionKind } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { CalendarClockIcon, CheckIcon, ChevronRightIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import type { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { FRESHNESS, useFreshnessConfirmation, useFreshnessReview } from "./freshness-data";
import { ProfileFieldPrefix } from "./form-data";
import { sectionPath } from "./profile-data";
import { useOwnProfileAuthority } from "./scope";

const badgeVariant = { active: "secondary", outdated: "outline", unresponsive: "destructive" } as const;
const HISTORY_LIMIT = 25;
const MAX_HISTORY_OFFSET = 1_000_000;
type Confirmation = ReturnType<typeof useFreshnessConfirmation>;
type Event = z.infer<typeof profileFreshnessHistorySchema>["items"][number];

export function FreshnessPanel({ profileId }: { profileId: string }) {
  const t = useTranslations("profileFreshness");
  const catalog = useTranslations("catalog");
  const format = useFormat();
  const heading = useId();
  const confirmation = useFreshnessConfirmation(profileId);
  const { view, busy, canConfirm } = confirmation;
  // MFR-02: в прототипе на странице профиля блока нет — подтверждение актуальности живёт в «Развитии»
  // («Актуальность профиля»). Здесь панель появляется, только когда нужно действие (данные устарели или
  // профиль не отвечает, UPD-03…05), и остаётся до ухода со страницы, чтобы показать результат подтверждения.
  // Ссылка «Вернуться к подтверждению» (`/profile#profile-freshness`) тоже открывает панель.
  const requested = useLocation().hash === "#profile-freshness";
  const [needed, setNeeded] = useState(false);
  if (view && (view.state !== "active" || requested) && !needed) setNeeded(true);
  if (!needed) return null;
  return (
    <section aria-labelledby={heading} id="profile-freshness" className="profile-card mfr-card">
      <header className="profile-card-header">
          <h3 className="flex items-center gap-2" id={heading}>
            <CalendarClockIcon className="size-5 text-primary" aria-hidden="true" />
            {t("title")}
          </h3>
          {view && <Badge variant={badgeVariant[view.state]}>{catalog(`status.${view.state}`)}</Badge>}
      </header>
      <div className="profile-card-body grid gap-4">
          <FreshnessFeedback confirmation={confirmation} />
          {view && (
            <>
              <p className="text-sm text-muted-foreground">{t(`stateHint.${view.state}`)}</p>
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <FreshnessDate title={t("cycleStarted")} value={view.anchorOn} formatted={format.date(view.anchorOn)} />
                {view.state !== "unresponsive" && (
                  <FreshnessDate title={t("quarterDate")} value={view.currentQuarterOn} formatted={format.date(view.currentQuarterOn)} />
                )}
                {view.responseDueOn && (
                  <FreshnessDate title={t("responseDue")} value={view.responseDueOn} formatted={format.date(view.responseDueOn)} />
                )}
              </dl>
              {view.outdatedByCertificate && (
                <Alert><AlertDescription>{t("certificate")}</AlertDescription></Alert>
              )}
              {!view.canConfirm && <p className="text-sm text-muted-foreground">{t("readOnly")}</p>}
              {view.state === "unresponsive" ? (
                <FreshnessProgress confirmed={view.confirmedSections} />
              ) : view.canConfirm && !confirmation.mobile && (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-sm text-muted-foreground">{t("confirmationHint")}</p>
                  <Button type="button" disabled={!canConfirm} onClick={() => void confirmation.confirm(null)}>
                    {t(busy ? "confirming" : confirmation.failure === "retryConfirm" ? "tryConfirmAgain" : "confirmProfile")}
                  </Button>
                </div>
              )}
              <FreshnessHistory profileId={profileId} />
            </>
          )}
      </div>
    </section>
  );
}

function FreshnessDate({ title, value, formatted }: { title: string; value: string; formatted: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{title}</dt>
      <dd><time dateTime={value}>{formatted}</time></dd>
    </div>
  );
}

function FreshnessProgress({ confirmed }: { confirmed: readonly SectionKind[] }) {
  const t = useTranslations("profileFreshness");
  const editor = useTranslations("profileEditor");
  const format = useFormat();
  const labelId = useId();
  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium" id={labelId}>{t("progress", {
        confirmed: format.number(confirmed.length),
        total: format.number(SECTION_KINDS.length),
      })}</h3>
      <ul aria-labelledby={labelId} className="divide-y rounded-lg border">
        {SECTION_KINDS.map((kind) => {
          const done = confirmed.includes(kind);
          return (
            <li key={kind} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <Link to={sectionPath(kind)} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-auto whitespace-normal text-start")}>
                {editor(`sections.${kind}`)} <ChevronRightIcon aria-hidden="true" />
              </Link>
              <Badge variant={done ? "secondary" : "outline"}>
                {done && <CheckIcon aria-hidden="true" />}
                {t(done ? "sectionConfirmed" : "sectionPending")}
              </Badge>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** UPD-05: the explicit action lives alongside the actual prefilled section. It does not save it. */
export function FreshnessSectionConfirmation({ profileId, kind, fields }: {
  profileId: string;
  kind: SectionKind;
  fields: (section: ProfileFreshnessReview["section"]) => ReactNode;
}) {
  const t = useTranslations("profileFreshness");
  const editor = useTranslations("profileEditor");
  const common = useTranslations("common");
  const heading = useId();
  const reviewId = useId();
  const [open, setOpen] = useState(false);
  const confirmation = useFreshnessConfirmation(profileId);
  const { view, confirmedAt, busy, canConfirm, failure } = confirmation;
  const canReview = view?.state === "unresponsive" && view.canConfirm && !view.confirmedSections.includes(kind);
  const review = useFreshnessReview(profileId, kind, open && canReview ? view.generation : null);
  if (view?.state !== "unresponsive" && !confirmedAt && !failure &&
    !confirmation.query.isError && !confirmation.authorityDenied) return null;
  const done = view?.confirmedSections.includes(kind) ?? false;
  const next = SECTION_KINDS.find((section) => section !== kind && !view?.confirmedSections.includes(section));
  return (
    <section aria-labelledby={heading}>
      <Card>
        <CardHeader><h2 className="font-semibold" id={heading}>{t("sectionTitle")}</h2></CardHeader>
        <CardContent className="grid gap-3">
          <FreshnessFeedback confirmation={confirmation} />
          {view?.state === "unresponsive" && (
            <p className="text-sm text-muted-foreground">{t(!view.canConfirm ? "readOnly" : "sectionHint")}</p>
          )}
          {canReview && (
            <Button type="button" variant="outline" className="justify-self-start" disabled={busy}
              aria-expanded={open} aria-controls={open ? reviewId : undefined} onClick={() => setOpen(!open)}>
              {t(open ? "hideVerified" : "showVerified")}
            </Button>
          )}
          {canReview && open && (
            <div className="grid gap-3 border-t pt-3" id={reviewId}>
              {review.isPending && <p className="text-sm text-muted-foreground" role="status">{t("verifiedLoading")}</p>}
              {(review.isError || review.denied) && (
                <>
                  <Alert variant="destructive"><AlertDescription>{t("verifiedError")}</AlertDescription></Alert>
                  <Button type="button" variant="outline" className="justify-self-start" disabled={review.isFetching}
                    onClick={() => void review.refetch()}>{common("retry")}</Button>
                </>
              )}
              {review.data && <ProfileFieldPrefix.Provider value={reviewId}>
                {fields(review.data.section)}
              </ProfileFieldPrefix.Provider>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {view?.state === "unresponsive" && (done ? (
              <Badge variant="secondary"><CheckIcon aria-hidden="true" />{t("sectionConfirmed")}</Badge>
            ) : review.data && !confirmation.mobile && (
              <Button type="button" disabled={!canConfirm || review.isFetching}
                onClick={() => void confirmation.confirm(kind, review.data?.generation)}>
                {t(busy ? "confirming" : failure === "retryConfirm" ? "tryConfirmAgain" : "confirmSection")}
              </Button>
            ))}
            {view?.state === "unresponsive" && done && next && (
              <Link className={cn(buttonVariants({ variant: "outline" }), "h-auto whitespace-normal text-start")} to={sectionPath(next)}>
                {t("nextSection", { section: editor(`sections.${next}`) })}
              </Link>
            )}
            <Link className={cn(buttonVariants({ variant: "ghost" }))} to="/profile#profile-freshness">
              {t("backToFreshness")}
            </Link>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

function FreshnessFeedback({ confirmation }: { confirmation: Confirmation }) {
  const t = useTranslations("profileFreshness");
  const common = useTranslations("common");
  const format = useFormat();
  const { confirmedAt, failure, query, busy, authorityDenied } = confirmation;
  const loadError = query.isError || authorityDenied;
  const refreshNeeded = loadError || failure === "scopeChanged" || failure === "permissionLost" || failure === "confirmError";
  return (
    <>
      {query.isPending && !loadError && <p role="status" className="text-sm text-muted-foreground">{t("loading")}</p>}
      {failure && <Alert variant="destructive"><AlertDescription>{t(failure)}</AlertDescription></Alert>}
      {loadError && <Alert variant="destructive"><AlertDescription>{t("loadError")}</AlertDescription></Alert>}
      {refreshNeeded && (
        <Button type="button" variant="outline" className="justify-self-start" disabled={busy || query.isFetching}
          onClick={() => void confirmation.refresh()}>{common("retry")}</Button>
      )}
      {confirmedAt && <p role="status" className="text-sm text-primary">{t("confirmedAt", { date: format.dateTime(confirmedAt) })}</p>}
    </>
  );
}

function FreshnessHistory({ profileId }: { profileId: string }) {
  const t = useTranslations("profileFreshness");
  const common = useTranslations("common");
  const catalog = useTranslations("catalog");
  const editor = useTranslations("profileEditor");
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const historyId = useId();
  const scope = useOwnProfileAuthority("freshness-history", profileId, offset);
  const organizationId = useMe().data?.user.organizationId;
  const query = useQuery({
    queryKey: scope.queryKey,
    enabled: open && scope.allowed,
    staleTime: 0,
    queryFn: ({ signal }) =>
      scope.read(signal, async () => {
        const page = profileFreshnessHistorySchema.parse(await api<unknown>(
          `${FRESHNESS}/history?offset=${offset}&limit=${HISTORY_LIMIT}`, { signal },
        ));
        if (page.items.some(({ before, after }) => [before, after].some(
          (state) => state.profileId !== profileId || state.organizationId !== organizationId,
        ))) throw new Error("Freshness history scope changed");
        return page;
      }),
  });
  const page = scope.allowed && !scope.authorityDenied && !query.isError ? query.data : undefined;

  function eventName(event: Event) {
    switch (event.action) {
      case "profile.update.confirmation": {
        if (event.before.state !== "unresponsive") return t("historyProfileConfirmed");
        const section = event.before.generation === event.after.generation
          ? event.after.confirmedSections.find((kind) => !event.before.confirmedSections.includes(kind))
          : event.before.confirmedSections.length === SECTION_KINDS.length - 1
            ? SECTION_KINDS.find((kind) => !event.before.confirmedSections.includes(kind))
            : undefined;
        return section ? t("historyNamedSection", { section: editor(`sections.${section}`) }) : t("historySectionConfirmed");
      }
      case "profile.freshness.confirmed": return t("historyCycleRestarted");
      case "profile.freshness.accepted_change": return t("historyChangeAccepted");
      case "profile.freshness.certificate": return t("historyCertificateUpdated");
      case "profile.freshness.grace_elapsed": return t("historyDeadlinePassed");
      case "profile.freshness.notice_sent": return t(`historyNotice.${event.after.kind ?? "unknown"}`);
      default: return t("historyStatusUpdated");
    }
  }

  return (
    <div className="grid gap-3 border-t pt-3">
      <Button type="button" variant="outline" className="justify-self-start" aria-expanded={open}
        aria-controls={open ? historyId : undefined} onClick={() => { setOpen(!open); setOffset(0); }}>
        {t(open ? "hideHistory" : "showHistory")}
      </Button>
      {open && (
        <section id={historyId} aria-label={t("history")} className="grid gap-2">
          {query.isPending && <p role="status" className="text-sm text-muted-foreground">{t("historyLoading")}</p>}
          {(query.isError || scope.authorityDenied) && (
            <>
              <Alert variant="destructive"><AlertDescription>{t("historyError")}</AlertDescription></Alert>
              <Button type="button" variant="outline" className="justify-self-start" disabled={query.isFetching}
                onClick={() => void query.refetch()}>{common("retry")}</Button>
            </>
          )}
          {page && (
            <>
              {page.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("historyEmpty")}</p>
              ) : (
                <ol className="divide-y rounded-lg border">
                  {page.items.map((event) => (
                    <li key={event.id} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[1fr_auto]">
                      <div>
                        <p>{eventName(event)}</p>
                        {event.before.state !== event.after.state && (
                          <p className="text-muted-foreground">{t("historyStatusChange", {
                            before: catalog(`status.${event.before.state}`),
                            after: catalog(`status.${event.after.state}`),
                          })}</p>
                        )}
                      </div>
                      <time className="text-muted-foreground" dateTime={event.at}>{format.dateTime(event.at)}</time>
                    </li>
                  ))}
                </ol>
              )}
              {(offset > 0 || offset + HISTORY_LIMIT < page.total) && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={offset === 0 || query.isFetching}
                    onClick={() => setOffset(offset - HISTORY_LIMIT)}>{t("historyPrevious")}</Button>
                  <Button type="button" size="sm" variant="outline"
                    disabled={offset + HISTORY_LIMIT >= page.total || offset + HISTORY_LIMIT > MAX_HISTORY_OFFSET || query.isFetching}
                    onClick={() => setOffset(offset + HISTORY_LIMIT)}>{t("historyNext")}</Button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
