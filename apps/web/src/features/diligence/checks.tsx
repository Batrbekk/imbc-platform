import { DILIGENCE_CHECK_GROUPS, type DiligenceCheckRead } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge, type BadgeTone } from "@/portal/ui/badge";
import { Disclosure } from "@/portal/ui/disclosure";
import { EmptyState } from "@/portal/ui/empty-state";
import { useAdataValue, useCheckName } from "./check-names";

type Check = Pick<DiligenceCheckRead, "id" | "groupName" | "subjectName" | "checkName" | "adataValue" | "mark" | "attention">;

/** Отметка строки: тон по смыслу (IMBC-14) — критично, требует внимания, без замечаний, для сведения, нет ответа. */
function markTone(check: Pick<Check, "mark" | "attention">): BadgeTone {
  return check.mark === "finding" ? "danger" : check.attention ? "warning" : check.mark === "clear" ? "success" : check.mark === "shown_only" ? "info" : "neutral";
}

/**
 * Замечания владельца 06.12.2026 (B-22, SYS-07): одна карточка проверки на всех списках — название по словарю
 * `diligence.checkNames` (неизвестное — как прислал источник), группа и субъект, значение Adata человекочитаемо
 * («Да»/«Нет», числа и суммы через форматтер) и бейдж отметки.
 */
export function DiligenceCheckList({ checks, showGroup = false }: { checks: readonly Check[]; showGroup?: boolean }) {
  const t = useTranslations("diligence"),
    name = useCheckName(),
    value = useAdataValue();
  return (
    <ul className="sme-list dd-checks">
      {checks.map((check) => (
        <li key={check.id} className="dd-check" data-mark={check.mark}>
          <div className="sme-cell">
            <strong title={name(check.checkName) === check.checkName ? undefined : check.checkName}>{name(check.checkName)}</strong>
            <small>
              {showGroup ? `${t(`groups.${check.groupName}`)} · ` : null}
              {check.subjectName}
            </small>
          </div>
          <dl className="dd-check-value">
            <dt>{t("value")}</dt>
            {/* Adata strings may be exact decimals or JSON counters; the formatter never rounds them. */}
            <dd>{check.adataValue === null ? t("marks.no_answer") : value(check.adataValue)}</dd>
          </dl>
          <span className="dd-check-mark">
            <Badge label={t(`marks.${check.mark}`)} tone={markTone(check)} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Block({ title, count, children }: { title: string; count?: string; children: React.ReactNode }) {
  return (
    <section className="imbc-card sme-block" aria-label={title}>
      <header>
        <h2 className="section-title">{title}</h2>
        {count !== undefined ? <span className="dd-count tabular-nums">{count}</span> : null}
      </header>
      {children}
    </section>
  );
}

export function DiligenceChecks({ checks }: { checks: readonly Check[] }) {
  const t = useTranslations("diligence"),
    format = useFormat();
  const grouped = DILIGENCE_CHECK_GROUPS.map((group) => ({ group, checks: checks.filter((check) => check.groupName === group) })).filter(
    (group) => group.checks.length > 0,
  );
  const critical = checks.filter((check) => check.mark === "finding"),
    attention = checks.filter((check) => check.attention);
  return (
    <div className="min-w-0 space-y-5">
      <Block title={t("groupSummary")}>
        {grouped.length ? (
          <dl className="dd-groups">
            {grouped.map(({ group, checks: rows }) => {
              const findings = rows.filter((check) => check.mark === "finding").length,
                notes = rows.filter((check) => check.attention).length;
              return (
                <div key={group} className="dd-group" data-findings={findings > 0 || undefined}>
                  <dt>{t(`groups.${group}`)}</dt>
                  <dd>
                    {t("counts", { count: rows.length, total: format.number(rows.length), findings: format.number(findings) })}
                    {notes ? <Badge label={t("attentionCount", { count: notes, total: format.number(notes) })} tone="warning" /> : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : (
          <EmptyState icon="shield-check" title={t("noChecksTitle")} subtitle={t("noChecks")} />
        )}
      </Block>
      <Block title={t("critical")} count={format.number(critical.length)}>
        {critical.length ? <DiligenceCheckList checks={critical} showGroup /> : <EmptyState variant="inline" title={t("noCritical")} />}
      </Block>
      <Block title={t("attention")} count={format.number(attention.length)}>
        {attention.length ? <DiligenceCheckList checks={attention} showGroup /> : <EmptyState variant="inline" title={t("noAttention")} />}
      </Block>
      {grouped.length ? (
        <section className="space-y-3" aria-label={t("allChecks")}>
          <div>
            <h2 className="section-title">{t("allChecks")}</h2>
            <p className="section-subtitle">{t("allChecksHint")}</p>
          </div>
          <div className="dd-all">
            {grouped.map(({ group, checks: rows }) => (
              <Disclosure
                key={group}
                className="dd-disclosure"
                title={
                  <span className="dd-disclosure-title">
                    <span>{t(`groups.${group}`)}</span>
                    <span className="dd-count tabular-nums">{format.number(rows.length)}</span>
                  </span>
                }
              >
                <DiligenceCheckList checks={rows} />
              </Disclosure>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
