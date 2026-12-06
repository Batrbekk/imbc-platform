import { Tabs } from "@base-ui/react/tabs";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { useCopyValue } from "@/portal/ui/copy-value";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import type { Report, ReportContent } from "./client";
import { taxRoundingGap } from "./tax-rounding";
import { useCheckName } from "@/features/diligence/check-names";
const tabs = {
  overview: "tabOverview",
  registries: "tabRegistries",
  taxes: "tabTaxes",
  contracts: "tabContracts",
} as const;
type Tab = keyof typeof tabs;
const groups = ["enterprise", "finance", "procurement"] as const;
type Line = ReportContent["registries"][number];
/**
 * Counters of «Результаты проверки» as in the approved design (`riskTones` of `shared-views.js`), from the marks of
 * IMBC-14: a finding is critical; a shown-only line that needs a person is attention, otherwise for information only
 * (a version published before 06.12.2026 has no flag: IMBC-14 reads its shown-only line as attention). «Недоступно» —
 * a register Adata could not reach — has no mark in our data, so it stays zero and hidden.
 */
const STATUSES = ["critical", "attention", "info", "clear", "noAnswer", "unavailable"] as const;
type Status = (typeof STATUSES)[number];
const TONES: Record<Status, "danger" | "warning" | "info" | "success" | "neutral"> = {
  critical: "danger",
  attention: "warning",
  info: "info",
  clear: "success",
  noAnswer: "neutral",
  unavailable: "neutral",
};
const statusOf = (x: Line): Status =>
  x.mark === "finding"
    ? "critical"
    : x.mark === "shown_only"
      ? x.attention === false
        ? "info"
        : "attention"
      : x.mark === "clear"
        ? "clear"
        : "noAnswer";
/**
 * Owner 06.12.2026: «если чего-то нет в отчёте, скипай». A tab, block or row Adata returned nothing for is left out;
 * there are no empty states. Shared by the published version and the preview before publication.
 */
function reportTabs(report: ReportContent): Tab[] {
  const c = report.contracts;
  return (Object.keys(tabs) as Tab[]).filter((k) =>
    k === "overview"
      ? true
      : k === "registries"
        ? report.registries.length > 0
        : k === "taxes"
          ? report.taxPayments.length > 0 || report.overview.taxRegime !== null
          : !!c && (c.count !== null || c.total !== null),
  );
}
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
function Registries({ rows }: { rows: ReportContent["registries"] }) {
  // B-22: the provider title by its canonical key in the interface language; unknown titles stay as received.
  const name = useCheckName();
  const t = useTranslations("portalDiligence"),
    f = useFormat(),
    [expanded, setExpanded] = useState<string[]>(["enterprise"]);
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
            // As in the design: per group, the critical and attention counts that are not zero.
            const flags = (["critical", "attention"] as const).map((s) => {
              const n = entries.filter((x) => statusOf(x) === s).length;
              return n ? <Badge key={s} label={`${t("report." + s)}: ${f.number(n)}`} tone={TONES[s]} /> : null;
            });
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
                  <span className="adata-group-status">
                    {flags}
                    {answered(entries)}
                  </span>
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
/** Only versions published before 06.12.2026 have values added by IMBC; they keep their mark. */
function Provenance({ report, field }: { report: ReportContent; field: string }) {
  const t = useTranslations("portalDiligence");
  return report.overview.manualFields?.includes(field) ? (
    <small className="adata-note">{t("manualField")}</small>
  ) : null;
}
function Overview({ report }: { report: ReportContent }) {
  const name = useCheckName();
  const t = useTranslations("portalDiligence"),
    f = useFormat(),
    date = usePortalFormat().date,
    rows = report.registries,
    o = report.overview,
    index = report.reliabilityIndex ?? null;
  const count = (s: Status) => rows.filter((x) => statusOf(x) === s).length;
  // «Нет ответа» and «Недоступно» only when not zero (owner 06.12.2026).
  const shown = STATUSES.filter((s) => (s !== "noAnswer" && s !== "unavailable") || count(s) > 0);
  const factors = rows
    .filter((x) => statusOf(x) === "critical" || statusOf(x) === "attention")
    .sort((a, b) => Number(statusOf(b) === "critical") - Number(statusOf(a) === "critical"));
  const list = (r: typeof rows) => (
    <ul className="adata-factors">
      {r.map((x) => (
        <li key={x.code}>
          <div>
            <small>{t("report." + x.code.split(".")[0]!.replace("company_", ""))}</small>
            <strong>{name(x.label)}</strong>
          </div>
          <Badge label={t("report." + statusOf(x))} tone={TONES[statusOf(x)]} />
        </li>
      ))}
    </ul>
  );
  const facts = (
    [
      ["bin", o.bin],
      ["director", o.director],
      ["founders", o.founders?.length ? o.founders.join(", ") : null],
      ["registeredOn", o.registeredOn ? date(o.registeredOn) : null],
      ["legalForm", o.legalForm],
    ] as [string, string | null | undefined][]
  ).filter((x): x is [string, string] => !!x[1]);
  const tone = report.risk === "green" ? "success" : report.risk === "red" ? "danger" : "warning";
  return (
    <>
      {index !== null || rows.length ? (
        <div className="adata-overview-grid" data-index={index !== null ? "" : undefined}>
          {index !== null ? (
            // «Индекс благонадёжности» of the design: shown only when Adata returned it (owner 06.12.2026).
            <div className="adata-index" data-report-index="">
              <h3>{t("report.index")}</h3>
              <p>
                <strong>{f.number(index)}</strong>
                <span>{t("report.indexScale")}</span>
              </p>
              <meter min={0} max={100} value={index} aria-label={t("report.index")} data-tone={tone} />
            </div>
          ) : null}
          {rows.length ? (
            <Section id="findings" heading={t("report.findings")}>
              <dl className="adata-counts" data-count={shown.length}>
                {shown.map((k) => (
                  <div key={k} className="adata-finding" data-tone={TONES[k]} data-status={k}>
                    <dt>{t("report." + k)}</dt>
                    <dd>{f.number(count(k))}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          ) : null}
        </div>
      ) : null}
      {rows.length ? (
        <Section id="riskFactors" heading={t("report.riskFactors")}>
          {factors.length ? (
            <>
              {list(factors.slice(0, 4))}
              {factors.length > 4 ? (
                // Как в прототипе (shared-views.js `reportOverview`): `<details class="adata-more">`, подпись меняется при раскрытии.
                <details className="adata-more">
                  <summary>
                    <span>{t("report.showFindings", { count: f.number(factors.length) })}</span>
                    <span>{t("report.fewerFindings")}</span>
                  </summary>
                  {list(factors.slice(4))}
                </details>
              ) : null}
            </>
          ) : (
            <p className="adata-clear">
              <Icon name="check-circle" />
              {t("report.noFindings")}
            </p>
          )}
        </Section>
      ) : null}
      {facts.length ? (
        <Section id="companyInfo" heading={t("report.companyInfo")}>
          <dl className="adata-facts">
            {facts.map(([key, value]) => (
              <div key={key}>
                <dt>{t("report." + key)}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      ) : null}
    </>
  );
}
function Taxes({ report }: { report: ReportContent }) {
  const t = useTranslations("portalDiligence"),
    fmt = useFormat();
  const money = (s: string | null) => (s === null ? "—" : t("currency", { value: fmt.decimal(s) }));
  const gaps = report.taxPayments
    .map((r) => taxRoundingGap(r.tax, r.payroll, r.total))
    .filter((g): g is string => g !== null);
  const widest = gaps.length ? gaps.reduce((a, b) => (Number(b) > Number(a) ? b : a)) : null;
  return (
    <>
      {report.overview.taxRegime !== null ? (
        <div className="adata-regime">
          <span>{t("report.taxRegime")}</span>
          <strong>
            {report.overview.taxRegime}
            <Provenance report={report} field="taxRegime" />
          </strong>
        </div>
      ) : null}
      {report.taxPayments.length ? (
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
                      {r[field] !== null ? <Provenance report={report} field={`tax:${r.year}:${field}`} /> : null}
                    </>
                  )),
                ],
              };
            })}
          />
          {widest !== null ? (
            <p className="adata-note" data-tax-rounding-note="">
              {/* До 1 ₸ — округление каждой суммы у Adata; больше — причина не известна, её не придумываем. */}
              {t(Number(widest) <= 1 ? "report.taxRounding" : "report.taxMismatch", { difference: money(widest) })}
            </p>
          ) : null}
        </Section>
      ) : null}
    </>
  );
}
function Contracts({ report }: { report: ReportContent }) {
  const t = useTranslations("portalDiligence"),
    fmt = useFormat(),
    c = report.contracts!;
  return (
    <dl className="adata-contract-totals" data-cells={c.count !== null && c.total !== null ? 2 : 1}>
      {c.count !== null ? (
        <div>
          <dt>{t("report.count")}</dt>
          <dd>
            {fmt.decimal(c.count)}
            <Provenance report={report} field="contracts:count" />
          </dd>
        </div>
      ) : null}
      {c.total !== null ? (
        <div>
          <dt>{t("report.allStatusesTotal")}</dt>
          <dd>
            {t("currency", { value: fmt.decimal(c.total) })}
            <Provenance report={report} field="contracts:total" />
          </dd>
        </div>
      ) : null}
    </dl>
  );
}
/** The report body of «Отчёт Due Diligence (Adata)»: meta line, tabs that have data, and the selected page. */
export function ReportBody({ report, context }: { report: ReportContent; context?: ReactNode }) {
  const t = useTranslations("portalDiligence"),
    date = usePortalFormat().date;
  const present = reportTabs(report);
  const [chosen, setTab] = useState<Tab>("overview");
  const tab = present.includes(chosen) ? chosen : "overview";
  const partial = !report.risk || report.registries.some((x) => x.mark === "no_answer");
  const page = (k: Tab) =>
    k === "overview" ? (
      <Overview report={report} />
    ) : k === "registries" ? (
      <Registries rows={report.registries} />
    ) : k === "taxes" ? (
      <Taxes report={report} />
    ) : (
      <Contracts report={report} />
    );
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(v) => setTab(v as Tab)}
      render={(props) => <div {...props} className="contents" />}
    >
      {context ? <div className="adata-context">{context}</div> : null}
      <div className="adata-rail" data-tabs={present.length > 1 ? "" : undefined}>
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
        {/* Only the overview has data: no tab switch at all (owner 06.12.2026). */}
        {present.length > 1 ? (
          <Tabs.List className="final-tabs adata-tabs" aria-label={t("report.title")}>
            {present.map((k) => (
              <Tabs.Tab key={k} value={k} id={"adata-tab-" + k} data-report-tab={k} data-final-tab="">
                {t("report." + tabs[k])}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        ) : null}
      </div>
      {present.length > 1 ? (
        present.map((k) => (
          <Tabs.Panel
            key={k}
            value={k}
            id={"adata-page-" + k}
            data-report-page={k}
            className="adata-page thin-scroll"
            tabIndex={0}
          >
            {tab === k ? page(k) : null}
          </Tabs.Panel>
        ))
      ) : (
        <section
          id="adata-page-overview"
          data-report-page="overview"
          className="adata-page thin-scroll"
          tabIndex={0}
          aria-label={t("report.tabOverview")}
        >
          {page("overview")}
        </section>
      )}
    </Tabs.Root>
  );
}
export function ReportPanel({
  report,
  company,
  close,
  context,
}: {
  report: ReportContent;
  company: string;
  close: () => void;
  context?: ReactNode;
}) {
  const t = useTranslations("portalDiligence");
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
      <ReportBody report={report} context={context} />
    </Panel>
  );
}
