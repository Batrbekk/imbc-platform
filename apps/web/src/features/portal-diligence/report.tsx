import { Tabs } from "@base-ui/react/tabs";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { useCopyValue } from "@/portal/ui/copy-value";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import type { Report } from "./client";
import { taxRoundingGap } from "./tax-rounding";
import { useCheckName } from "@/features/diligence/check-names";
const tabs = {
  overview: "tabOverview",
  registries: "tabRegistries",
  taxes: "tabTaxes",
  contracts: "tabContracts",
} as const;
const groups = ["enterprise", "finance", "procurement"] as const;
export function Risk({ risk }: { risk: Report["risk"] }) {
  const t = useTranslations("portalDiligence");
  return risk ? (
    <Badge
      label={risk === "red" ? t("red") : t("review." + risk)}
      tone={risk === "green" ? "success" : risk === "amber" ? "warning" : "danger"}
    />
  ) : null;
}
function Section({ id, heading, children }: { id: string; heading: string; children: ReactNode }) {
  return (
    <section className="adata-section" data-report-section={id}>
      <h3>{heading}</h3>
      {children}
    </section>
  );
}
function DataTable({
  label,
  columns,
  rows,
  numeric = [],
}: {
  label: string;
  columns: string[];
  rows: { cells: ReactNode[]; text: string[] }[];
  numeric?: number[];
}) {
  const mobile = useSmallScreen(),
    t = useTranslations("portalDiligence"),
    actions = useTranslations("portal.ui.rowActions"),
    copy = useCopyValue(),
    f = useFormat();
  const menu = (idx: number) => (
    <RowMenu
      name={label + ", " + f.number(idx + 1)}
      fa="diligence-row-menu"
      items={[{ id: "copy", icon: "copy", label: t("copy"), onSelect: () => void copy(rows[idx]!.text.join("\t")) }]}
    />
  );
  if (!rows.length) return <p className="adata-note">{t("report.noData")}</p>;
  if (mobile)
    return (
      <ul className="mobile-card-list" aria-label={label}>
        {rows.map(({ cells }, i) => (
          <li key={i} className="card mobile-row-card">
            <header className="mobile-card-header">
              <h4 className="mobile-card-heading">{cells[0]}</h4>
              {menu(i)}
            </header>
            <dl className="mobile-card-fields">
              {cells.slice(1).map((v, j) => (
                <div className="mobile-card-field" key={columns[j + 1]}>
                  <dt className="mobile-card-label">{columns[j + 1]}</dt>
                  <dd className="mobile-card-value">{v}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    );
  return (
    <div className="adata-table-wrap">
      <table className="data-table adata-table" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={c} scope="col" data-align={numeric.includes(i) ? "number" : undefined}>
                {c}
              </th>
            ))}
            <th scope="col" className="row-actions-cell">
              <span className="sr-only">{actions("heading")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ cells }, i) => (
            <tr key={i}>
              {cells.map((c, j) => (
                <td key={j} data-align={numeric.includes(j) ? "number" : undefined}>
                  {c}
                </td>
              ))}
              <td className="row-actions-cell">{menu(i)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Registries({ rows }: { rows: Report["registries"] }) {
  // B-22: the provider title by its canonical key in the interface language; unknown titles stay as received.
  const name = useCheckName();
  const t = useTranslations("portalDiligence"),
    f = useFormat(),
    [expanded, setExpanded] = useState<string[]>(["enterprise"]);
  if (!rows.length) return <p className="adata-note">{t("report.noData")}</p>;
  const present = groups.filter((g) => rows.some((r) => r.code.startsWith("company_" + g + "."))),
    all = present.every((g) => expanded.includes(g));
  const answered = (r: typeof rows) =>
    t("report.answered", {
      answered: f.number(r.filter((x) => x.mark !== "no_answer").length),
      total: f.number(r.length),
    });
  return (
    <>
      <div className="adata-registry-tools">
        <span className="adata-note">{answered(rows)}</span>
        <button
          type="button"
          className="section-nav-btn"
          data-report-expand-all=""
          onClick={() => setExpanded(all ? [] : [...present])}
        >
          <Icon name="list-bullets" />
          <span>{t(all ? "report.collapseAll" : "report.expandAll")}</span>
        </button>
      </div>
      <Section id="companyRegisters" heading={t("report.companyRegisters")}>
        <div className="adata-groups">
          {present.map((g) => {
            const entries = rows.filter((x) => x.code.startsWith("company_" + g + "."));
            return (
              <details key={g} data-report-group={g} open={expanded.includes(g)}>
                <summary
                  onClick={(e) => {
                    e.preventDefault();
                    setExpanded((a) => (a.includes(g) ? a.filter((x) => x !== g) : [...a, g]));
                  }}
                >
                  <div>
                    <strong>{t("report." + g)}</strong>
                  </div>
                  <span className="adata-group-status">{answered(entries)}</span>
                  <Icon name="caret-down" />
                </summary>
                <DataTable
                  label={t("report." + g)}
                  columns={[t("report.check"), t("report.assessment")]}
                  rows={entries.map((r) => {
                    const mark = t(
                      (
                        {
                          clear: "report.clear",
                          finding: "finding",
                          shown_only: "shownOnly",
                          no_answer: "report.noAnswer",
                        } as const
                      )[r.mark],
                    );
                    return {
                      text: [name(r.label), mark],
                      cells: [
                        name(r.label),
                        <Badge
                          label={mark}
                          tone={
                            r.mark === "clear"
                              ? "success"
                              : r.mark === "finding"
                                ? "warning"
                                : r.mark === "shown_only"
                                  ? "info"
                                  : "neutral"
                          }
                        />,
                      ],
                    };
                  })}
                />
              </details>
            );
          })}
        </div>
      </Section>
    </>
  );
}
function Provenance({ report, field }: { report: Report; field: string }) {
  const t = useTranslations("portalDiligence");
  return report.overview.manualFields?.includes(field) ? (
    <small className="adata-note">{t("manualField")}</small>
  ) : null;
}
function Overview({ report }: { report: Report }) {
  const name = useCheckName();
  const t = useTranslations("portalDiligence"),
    f = useFormat(),
    rows = report.registries,
    marks = {
      clear: "report.clear",
      finding: "finding",
      shown_only: "shownOnly",
      no_answer: "report.noAnswer",
    } as const;
  const tones = { clear: "success", finding: "warning", shown_only: "info", no_answer: "neutral" } as const;
  const factors = rows.filter((x) => x.mark === "finding");
  const list = (r: typeof rows) => (
    <ul className="adata-factors">
      {r.map((x) => (
        <li key={x.code}>
          <div>
            <small>{t("report." + x.code.split(".")[0]!.replace("company_", ""))}</small>
            <strong>{name(x.label)}</strong>
          </div>
          <Badge label={t("finding")} tone="warning" />
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <div className="adata-overview-grid">
        <div className="adata-index">
          <h3>{t("report.index")}</h3>
          <p className="adata-note">{t("unknown")}</p>
        </div>
        <Section id="findings" heading={t("report.findings")}>
          {rows.length ? (
            <dl className="adata-counts">
              {(Object.keys(marks) as (keyof typeof marks)[]).map((k) => (
                <div key={k} className="adata-finding" data-tone={tones[k]}>
                  <dt>{t(marks[k])}</dt>
                  <dd>{f.number(rows.filter((x) => x.mark === k).length)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="adata-note">{t("report.noData")}</p>
          )}
        </Section>
      </div>
      <Section id="riskFactors" heading={t("report.riskFactors")}>
        {factors.length ? (
          <>
            {list(factors.slice(0, 4))}
            {factors.length > 4 ? (
              // Collapsible shadcn/ui вместо нативного `<details>` (голый треугольник ▶): подпись и стрелка меняются при раскрытии.
              <Collapsible className="adata-more">
                <CollapsibleTrigger className="adata-more-trigger">
                  <span>{t("report.showFindings", { count: f.number(factors.length) })}</span>
                  <span>{t("report.fewerFindings")}</span>
                  <Icon name="caret-down" />
                </CollapsibleTrigger>
                <CollapsibleContent>{list(factors.slice(4))}</CollapsibleContent>
              </Collapsible>
            ) : null}
          </>
        ) : (
          <p className="adata-note">{t(rows.some((x) => x.mark !== "no_answer") ? "notRecorded" : "report.noData")}</p>
        )}
      </Section>
      <Section id="companyInfo" heading={t("report.companyInfo")}>
        <dl className="adata-facts">
          {[
            [t("legalName"), report.overview.companyName],
            [t("report.bin"), report.overview.bin],
            [t("report.taxRegime"), report.overview.taxRegime, "taxRegime"],
          ].map(([key, value, field]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>
                {value ?? t("unknown")}
                {field && value !== null ? <Provenance report={report} field={field} /> : null}
              </dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}
export function ReportPanel({ report, company, close,context }: { report: Report; company: string; close: () => void;context?: import("react").ReactNode }) {
  const t = useTranslations("portalDiligence"),
    fmt = useFormat(),
    date = usePortalFormat().date;
  const [tab, setTab] = useState<keyof typeof tabs>("overview");
  const money = (s: string | null) => (s === null ? t("unknown") : t("currency", { value: fmt.decimal(s) }));
  const partial =
    !report.risk ||
    Object.values(report.overview).some((x) => x === null) ||
    !report.registries.length ||
    report.registries.some((x) => x.mark === "no_answer") ||
    !report.taxPayments.length ||
    report.taxPayments.some((x) => x.tax === null || x.payroll === null || x.total === null) ||
    report.contracts?.count == null ||
    report.contracts?.total == null;
  return (
    <Panel
      open
      title={t("report.title")}
      eyebrow={company}
      icon="shield-check"
      kind="diligence-report"
      dirty={false}
      onClose={close}
    >
      <Tabs.Root
        value={tab}
        onValueChange={(v) => setTab(v as keyof typeof tabs)}
        render={(props) => <div {...props} className="contents" />}
      >
        {context ? <div className="adata-context">{context}</div> : null}
        <div className="adata-rail">
          <div className="adata-meta">
            {report.risk ? (
              <span data-report-risk="">
                <Risk risk={report.risk} />
              </span>
            ) : null}
            <span className="adata-ready">
              <Icon name={partial ? "clock" : "file-text"} />
              {t(partial ? "report.partial" : "report.ready")}
            </span>
            <span>
              {t("report.checkedOn")} <time dateTime={report.checkedAt}>{date(report.checkedAt)}</time>
            </span>
          </div>
          <Tabs.List className="final-tabs adata-tabs" aria-label={t("report.title")}>
            {(Object.keys(tabs) as (keyof typeof tabs)[]).map((k) => (
              <Tabs.Tab key={k} value={k} id={"adata-tab-" + k} data-report-tab={k} data-final-tab="">
                {t("report." + tabs[k])}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </div>
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((k) => (
          <Tabs.Panel
            key={k}
            value={k}
            id={"adata-page-" + k}
            data-report-page={k}
            className="adata-page thin-scroll"
            tabIndex={0}
          >
            {tab === k &&
              (k === "overview" ? (
                <Overview report={report} />
              ) : k === "registries" ? (
                <Registries rows={report.registries} />
              ) : k === "taxes" ? (
                <>
                  <div className="adata-regime">
                    <span>{t("report.taxRegime")}</span>
                    <strong>
                      {report.overview.taxRegime ?? t("unknown")}
                      {report.overview.taxRegime !== null ? <Provenance report={report} field="taxRegime" /> : null}
                    </strong>
                  </div>
                  <Section id="taxYears" heading={t("report.tabTaxes")}>
                    <DataTable
                      label={t("report.tabTaxes")}
                      columns={["year", "taxes", "payroll", "total"].map((s) => t("report." + s))}
                      numeric={[1, 2, 3]}
                      rows={report.taxPayments.map((r) => {
                        const gap = taxRoundingGap(r.tax, r.payroll, r.total);
                        const text = [String(r.year), money(r.tax), money(r.payroll), money(r.total) + (gap ? " *" : "")];
                        return {
                          text,
                          cells: [
                            <strong>{text[0]}</strong>,
                            ...(["tax", "payroll", "total"] as const).map((field, i) => (
                              <>
                                {field === "total" ? <strong>{money(r.total)}</strong> : text[i + 1]}
                                {field === "total" && gap ? (
                                  <sup className="adata-rounding-mark" title={t("report.taxRoundingMark")} data-tax-rounding={r.year}>
                                    *<span className="sr-only">{t("report.taxRoundingMark")}</span>
                                  </sup>
                                ) : null}
                                {r[field] !== null ? (
                                  <Provenance report={report} field={`tax:${r.year}:${field}`} />
                                ) : null}
                              </>
                            )),
                          ],
                        };
                      })}
                    />
                    {(() => {
                      const gaps = report.taxPayments
                        .map((r) => taxRoundingGap(r.tax, r.payroll, r.total))
                        .filter((g): g is string => g !== null);
                      if (!gaps.length) return null;
                      const widest = gaps.reduce((a, b) => (Number(b) > Number(a) ? b : a));
                      return (
                        <p className="adata-note" data-tax-rounding-note="">
                          {/* До 1 ₸ — округление каждой суммы у Adata; больше — причина не известна, её не придумываем. */}
                          {t(Number(widest) <= 1 ? "report.taxRounding" : "report.taxMismatch", { difference: money(widest) })}
                        </p>
                      );
                    })()}
                  </Section>
                </>
              ) : !report.contracts ? (
                <p className="adata-note">{t("report.noData")}</p>
              ) : (
                <dl className="adata-contract-totals">
                  <div>
                    <dt>{t("report.count")}</dt>
                    <dd>
                      {report.contracts.count === null ? t("unknown") : fmt.decimal(report.contracts.count)}
                      {report.contracts.count !== null ? <Provenance report={report} field="contracts:count" /> : null}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("report.allStatusesTotal")}</dt>
                    <dd>
                      {money(report.contracts.total)}
                      {report.contracts.total !== null ? <Provenance report={report} field="contracts:total" /> : null}
                    </dd>
                  </div>
                </dl>
              ))}
          </Tabs.Panel>
        ))}
      </Tabs.Root>
    </Panel>
  );
}
