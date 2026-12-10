import {
  legalTextForLocale,
  ndaAdminScopeHeaders,
  ndaVersionDetailSchema,
  portalNdaDraftInput,
  portalNdaEdition,
  portalNdaEditionTexts,
  portalNdaList,
  type NdaAdminScope,
  type PortalNdaDraft,
  type PortalNdaEdition,
} from "@imbc/contracts";
import {meKey} from "@/lib/session";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { api, ApiError } from "@/lib/api";
import { useLiveRefresh, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { DataTable } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Field, inputClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { RowMenu } from "@/portal/ui/row-menu";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { type z } from "zod";

const path = "/v1/admin/nda/documents",
  langs = ["kk", "ru", "en"] as const,
  code = { kk: "ҚАЗ", ru: "РУС", en: "ENG" };
type Lang = (typeof langs)[number];
type Row = z.infer<typeof portalNdaList>["items"][number];
type Mode = "new" | "view" | "edit" | "copy" | "remove";
/** `legacy`: a copy based on a version published before the editions (P2-19, ADM-10) — its text, not an edition. */
type Target = { id: string; mode: Mode; key: string; legacy?: number };
type Seed = Pick<PortalNdaDraft, "texts" | "notes" | "requireReacceptance"> & {
  /** B-01: languages the archived version has no own text for — the administrator types them by hand. */
  manual?: readonly Lang[];
  /** B-01: an archived text that is not split by language is placed on this tab only. */
  source?: Lang;
};

/**
 * B-01 (дизайнер, 06.12.2026): a version published before the editions keeps one `body`. The stand's temporary text
 * holds a Kazakh, a Russian and an English paragraph; each language gets its own paragraph. A text that is not split
 * (a real legal text in one language) goes to the RU tab only, and the other languages are marked for manual entry,
 * instead of copying one source into the three fields. The archived record itself is never changed.
 */
function legacyNdaTexts(body: string): { texts: Record<Lang, string>; manual: Lang[]; split: boolean } {
  const texts = { kk: "", ru: "", en: "" };
  for (const l of langs) texts[l] = legalTextForLocale(body, l);
  if (langs.every((l) => texts[l] === body)) return { texts: { kk: "", ru: body, en: "" }, manual: ["kk", "en"], split: false };
  const manual = langs.filter((l) => texts[l] === body);
  for (const l of manual) texts[l] = "";
  return { texts, manual, split: true };
}

/** B-01: the archived NDA text of one language, with language tabs when the text holds several; the reader's opens first. */
export function LegacyNdaText({ body }: { body: string }) {
  const t = useTranslations("portalNda"),
    locale = useLocale(),
    ids = useId(),
    { texts, split } = legacyNdaTexts(body),
    [lang, L] = useState<Lang>(langs.find((l) => l === locale) ?? "ru");
  if (!split) return <p className="whitespace-pre-wrap break-words text-sm">{body}</p>;
  return (
    <div className="pub-form" data-nda-legacy-text="">
      <div className="pub-languages" role="tablist" aria-label={t("text")}>
        {langs.map((l, i) => (
          <button
            key={l}
            type="button"
            role="tab"
            id={ids + l}
            aria-selected={lang === l}
            aria-controls={ids + "copy"}
            tabIndex={lang === l ? 0 : -1}
            data-filled={!!texts[l]}
            onClick={() => L(l)}
            onKeyDown={(e) => {
              const n =
                e.key === "ArrowRight" ? (i + 1) % 3 : e.key === "ArrowLeft" ? (i + 2) % 3 : e.key === "Home" ? 0 : e.key === "End" ? 2 : -1;
              if (n !== -1) {
                e.preventDefault();
                L(langs[n]!);
                document.getElementById(ids + langs[n])?.focus();
              }
            }}
          >
            {code[l]}
          </button>
        ))}
      </div>
      <article id={ids + "copy"} role="tabpanel" aria-labelledby={ids + lang} className="pub-legal-copy" lang={lang}>
        {texts[lang] || "—"}
      </article>
    </div>
  );
}
const headers = (s: NdaAdminScope) => ({
  [ndaAdminScopeHeaders.account]: s.accountId,
  [ndaAdminScopeHeaders.organization]: s.organizationId,
});
const blank = (v: number | null): PortalNdaDraft => ({
  revision: 0,
  label: String((v ?? 0) + 1),
  texts: { ru: "", kk: "", en: "" },
  notes: "",
  requireReacceptance: false,
  validFrom: null,
  validUntil: null,
});

// QA-20: older publications can have the same marked trilingual placeholder in
// all three fields. Only separate it for the reader and when starting a copy.
function editionTexts(v: PortalNdaEdition): PortalNdaDraft["texts"] {
  const original = v.texts;
  if (v.state !== "draft" && original.kk === original.ru && original.en === original.ru) {
    const { texts, split, manual } = legacyNdaTexts(original.ru);
    if (split && manual.length === 0) return texts;
  }
  return original;
}
const fields = (v: PortalNdaEdition): PortalNdaDraft => ({
  revision: v.revision,
  label: v.label,
  texts: editionTexts(v),
  notes: v.notes,
  requireReacceptance: v.requireReacceptance,
  validFrom: v.validFrom,
  validUntil: v.validUntil,
});
/** Метка версии как в прототипе: номер «2.1» показывается «v2.1»; метка-текст не меняется. */
const versionLabel = (label: string) => (/^\d/.test(label) ? "v" + label : label);
type Legacy = {
  version: number;
  publishedAt: string;
  current: boolean;
  /** P2-19: who published it — the account's name, or `null` with `publisher: null` for the platform's seed version. */
  author?: string | null;
  publisher?: string | null;
};
type Line = { kind: "edition"; row: Row } | { kind: "legacy"; row: Legacy; until: string | null };

export function NdaEditions({
  scope,
  verify,
  legacyCurrent,
  legacy = [],
  openLegacy,
}: {
  scope: NdaAdminScope;
  verify: () => Promise<boolean>;
  legacyCurrent?: { version: number; date: string; open: () => void };
  /** Версии, опубликованные до редакций (ADM-10): строки той же таблицы, только просмотр текста. */
  legacy?: readonly Legacy[];
  openLegacy?: (version: number) => void;
}) {
  const t = useTranslations("portalNda"),
    common = useTranslations("common"),
    fmt = usePortalFormat(),
    small = useSmallScreen();
  const qc=useQueryClient();
  const [offset, at] = useState(0),
    [target, go] = useState<Target | null>(null),
    [notice, note] = useState("");
  const [wasSmall, resize] = useState(small);
  if (small !== wasSmall) {
    resize(small);
    if (small && target?.mode !== "view") go(null);
  }
  const q = useQuery({
    queryKey: ["portal-nda", scope.accountId, scope.organizationId, offset],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) =>
      portalNdaList.parse(await api(path + "?offset=" + offset, { signal, headers: headers(scope) })),
  });
  useLiveRefresh(!target, WORKFLOW_REFRESH_MS, async () => {
    await q.refetch({ cancelRefetch: false, throwOnError: true });
  });
  const open = (mode: Mode, id: string) => {
    note("");
    go({ mode, id, key: crypto.randomUUID() });
  };
  const badge = (r: Row) => (
    <Badge
      key="state"
      tone={r.state === "active" ? "success" : r.state === "draft" ? "warning" : "neutral"}
      label={t(r.state)}
    />
  );
  // P2-19: an open interval reads «с 13.11.2026», not «13.11.2026 —».
  const span = (from: string | null, until: string | null) =>
    from && until
      ? fmt.date(from) + " – " + fmt.date(until)
      : from
        ? t("since", { date: fmt.date(from) })
        : until
          ? t("until", { date: fmt.date(until) })
          : "—";
  const period = (r: Row) => span(r.validFrom, r.validUntil);
  if (q.isError) return <ErrorState onRetry={() => void q.refetch()} />;
  if (!q.data) return <p role="status">{common("loading")}</p>;
  const data = q.data,
    active = data.active,
    draft = data.items.find((d) => d.state === "draft"),
    activeLabel = active ? versionLabel(active.label) : legacyCurrent ? versionLabel(String(legacyCurrent.version)) : null,
    // Историческая версия, совпавшая по номеру с редакцией, — та же публикация: строка одна.
    published = new Set(data.items.flatMap((r) => (r.versionNumber === null ? [] : [r.versionNumber]))),
    older = offset === 0 ? [...legacy].filter((v) => !published.has(v.version)).sort((a, b) => b.version - a.version) : [],
    lines: Line[] = [
      ...data.items.map((row): Line => ({ kind: "edition", row })),
      ...older.map((row, i): Line => ({ kind: "legacy", row, until: i === 0 ? null : older[i - 1]!.publishedAt })),
    ],
    pager = (
      <Pagination
        scope="nda"
        page={1 + Math.floor(offset / 25)}
        pageSize={25}
        total={data.total}
        onPage={(page) => at((page - 1) * 25)}
      />
    );
  const menu = (row: Row) => (
    <RowMenu
      name={row.label}
      fa="pub-nda-menu"
      fv={row.id}
      items={(small
        ? (["view"] as const)
        : (["view", ...(row.state === "draft" ? (["edit", "remove"] as const) : []), "copy"] as const)
      ).map((m) => ({
        id: "pub-nda-" + m,
        label: t(m === "edit" ? "editDraft" : m),
        icon: m === "view" ? "eye" : m === "edit" ? "pencil-simple" : m === "copy" ? "copy" : "trash",
        danger: m === "remove",
        onSelect: () => open(m, row.id),
      }))}
    />
  );
  const legacyActive = (v: Legacy) => v.current && !active;
  const lineKey = (l: Line) => (l.kind === "edition" ? l.row.id : "legacy-" + l.row.version);
  const lineLabel = (l: Line) => (l.kind === "edition" ? versionLabel(l.row.label) : versionLabel(String(l.row.version)));
  const lineBadge = (l: Line) =>
    l.kind === "edition" ? badge(l.row) : <Badge key="state" tone={legacyActive(l.row) ? "success" : "neutral"} label={t(legacyActive(l.row) ? "active" : "archived")} />;
  const linePeriod = (l: Line) => (l.kind === "edition" ? period(l.row) : span(l.row.publishedAt, l.until));
  const lineSigned = (l: Line) =>
    l.kind === "edition" ? fmt.number(l.row.signed) : legacyActive(l.row) ? fmt.number(data.activeCounts.signed) : "—";
  // P2-19: the author's name; the platform's own first version is «Платформа IMBC»; an account without a name — «Не указан».
  const lineAuthor = (l: Line) => {
    const name = l.row.author;
    if (name?.trim()) return <span translate="no">{name}</span>;
    return t(l.kind === "legacy" && l.row.publisher === null ? "authorPlatform" : "authorUnrecorded");
  };
  const copyLegacy = (version: number) => {
    note("");
    go({ mode: "copy", id: crypto.randomUUID(), key: crypto.randomUUID(), legacy: version });
  };
  const openLine = (l: Line) => (l.kind === "edition" ? open("view", l.row.id) : openLegacy?.(l.row.version));
  const lineMenu = (l: Line) =>
    l.kind === "edition" ? (
      menu(l.row)
    ) : (
      <RowMenu
        name={lineLabel(l)}
        fa="pub-nda-menu"
        fv={"legacy-" + l.row.version}
        items={[
          { id: "pub-nda-view", label: t("view"), icon: "eye", onSelect: () => openLine(l) },
          ...(small ? [] : [{ id: "pub-nda-copy", label: t("copy"), icon: "copy", onSelect: () => copyLegacy(l.row.version) }]),
        ]}
      />
    );
  return (
    <div className="space-y-4" data-publication="nda">
      <PortalPageTitle
        title={t("nda")}
        subtitle={t("intro")}
        actions={
          small ? undefined : (
            <Button
              primary
              icon={draft ? "pencil-simple" : "plus"}
              label={t(draft ? "editDraft" : "newNda")}
              onClick={() => (draft ? open("edit", draft.id) : open("new", crypto.randomUUID()))}
            />
          )
        }
      />
      {notice && <p role="status">{notice}</p>}
      {activeLabel && (
        <section className="imbc-card pub-active">
          <div className="pub-active-main">
            <div className="pub-document-icon">
              <Icon name="file-text" />
            </div>
            <div>
              <h2 className="section-title">{t("activeNda")}</h2>
              <div className="pub-version">
                {activeLabel} <Badge tone="success" label={t("active")} />
              </div>
              <div className="pub-meta">
                <span>
                  {t("date")} {fmt.date(active?.validFrom || legacyCurrent?.date || "")}
                </span>
                {active?.author && <span translate="no">{active.author}</span>}
              </div>
            </div>
          </div>
          <div className="pub-sign">
            <strong>
              {t("signedCount", {
                count: fmt.number(data.activeCounts.signed),
                total: fmt.number(data.activeCounts.eligible),
              })}
            </strong>
            {data.activeCounts.eligible > 0 && (
              <progress aria-label={t("signed")} max={data.activeCounts.eligible} value={data.activeCounts.signed} />
            )}
            {/* A-21 (M-09.4): the denominator is the audience of this version — the server counts the same cohort. */}
            {active && (
              <small className="block text-xs text-slate-500">
                {t(active.requireReacceptance ? "audienceAll" : "audienceManufacturers")}
              </small>
            )}
          </div>
          <div className="admin-toolbar">
            <Button
              label={t("read")}
              icon="eye"
              onClick={() => (active ? open("view", active.id) : legacyCurrent?.open())}
            />
            {/* P2-19: also for a current version published before the editions — the copy is a new draft. */}
            {!small && (active || legacyCurrent) && (
              <Button
                label={t("basedOn", { version: activeLabel })}
                icon="copy"
                onClick={() => (active ? open("copy", active.id) : copyLegacy(legacyCurrent!.version))}
              />
            )}
          </div>
        </section>
      )}
      <section className="imbc-card pub-section">
        <h2 className="section-title">{t("ndaTable")}</h2>
        {small ? (
          <>
            <div className="pub-mobile-list" role="list" aria-label={t("ndaTable")}>
              {lines.length ? (
                lines.map((r) => (
                  <article key={lineKey(r)} role="listitem" className="mobile-row-card card">
                    <header className="mobile-card-header">
                      <h3 className="mobile-card-heading">
                        <button onClick={() => openLine(r)}>{lineLabel(r)}</button>
                      </h3>
                      {lineMenu(r)}
                    </header>
                    <dl className="mobile-card-fields">
                      {[
                        { label: t("status"), value: lineBadge(r) },
                        { label: t("period"), value: linePeriod(r) },
                        { label: t("signed"), value: lineSigned(r) },
                        { label: t("author"), value: lineAuthor(r) },
                      ].map((v) => (
                        <div key={v.label} className="mobile-card-field">
                          <dt className="mobile-card-label">{v.label}</dt>
                          <dd className="mobile-card-value">{v.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </article>
                ))
              ) : (
                <EmptyState icon="file-text" title={t("empty")} />
              )}
            </div>
            {data.total > 25 && pager}
          </>
        ) : (
          lines.length === 0 ? (
            <EmptyState icon="file-text" title={t("empty")} />
          ) : (
          <DataTable
            rows={lines}
            rowKey={lineKey}
            columns={[
              {
                id: "version",
                header: t("version"),
                cell: (r) => (
                  <button className="admin-detail-link" onClick={() => openLine(r)}>
                    {lineLabel(r)}
                  </button>
                ),
              },
              { id: "status", header: t("status"), cell: lineBadge },
              { id: "period", header: t("period"), cell: linePeriod },
              { id: "signed", header: t("signed"), cell: lineSigned },
              { id: "author", header: t("author"), cell: lineAuthor },
            ]}
            rowActions={lineMenu}
            empty={t("empty")}
            footer={data.total > 25 ? pager : undefined}
          />
          )
        )}
      </section>
      {target && (!small || target.mode === "view") && (
        <DocumentWindow
          key={target.key}
          target={target}
          basis={data.currentVersionNumber}
          scope={scope}
          verify={verify}
          close={() => go(null)}
          done={async (notice,requiresConsent) => {
            go(null);
            note(notice);
            if(requiresConsent){await qc.invalidateQueries({queryKey:meKey});return;}
            await Promise.all([q.refetch(),qc.invalidateQueries({queryKey:["nda-versions"]})]);
          }}
        />
      )}
    </div>
  );
}
function DocumentWindow({
  target,
  basis,
  scope,
  verify,
  close,
  done,
}: {
  target: Target;
  basis: number | null;
  scope: NdaAdminScope;
  verify: () => Promise<boolean>;
  close: () => void;
  done: (message: string, requiresConsent?:boolean) => Promise<void>;
}) {
  const t = useTranslations("portalNda"),
    common = useTranslations("common");
  const legacy = useQuery({
    queryKey: ["portal-nda", scope.accountId, scope.organizationId, "legacy", target.legacy],
    enabled: target.legacy !== undefined,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<Seed> => {
      const value = ndaVersionDetailSchema.parse(
        await api("/v1/admin/nda/versions/" + target.legacy, { signal, headers: headers(scope) }),
      );
      if (value.versionNumber !== target.legacy) throw Error("NDA version mismatch");
      // B-01 (replaces the P2-19 copy of one text into three fields): each language gets its own part of the archived
      // text; a language without one stays empty and is marked for manual entry (`legacyNdaTexts`).
      const { texts, manual, split } = legacyNdaTexts(value.body);
      return { texts, manual, source: split ? undefined : "ru", notes: "", requireReacceptance: false };
    },
  });
  const q = useQuery({
    queryKey: ["portal-nda", scope.accountId, scope.organizationId, "document", target.id],
    enabled: target.mode !== "new" && target.legacy === undefined,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const value = portalNdaEdition.parse(await api(path + "/" + target.id, { signal, headers: headers(scope) }));
      if (value.id !== target.id) throw Error("NDA edition mismatch");
      return value;
    },
  });
  const source = target.legacy !== undefined ? legacy : q;
  if (target.mode !== "new" && (!source.data || source.isError))
    return (
      <Panel open title={t("nda")} onClose={close} icon="file-text">
        {source.isError ? <ErrorState onRetry={() => void source.refetch()} /> : <p role="status">{common("loading")}</p>}
      </Panel>
    );
  return (
    <Editor
      target={target}
      initial={q.data}
      seed={legacy.data}
      basis={basis}
      scope={scope}
      verify={verify}
      close={close}
      done={done}
    />
  );
}
function Editor({
  target,
  initial,
  seed,
  basis,
  scope,
  verify,
  close,
  done,
}: {
  target: Target;
  initial?: PortalNdaEdition;
  /** A copy of a version published before the editions (P2-19). */
  seed?: Seed;
  basis: number | null;
  scope: NdaAdminScope;
  verify: () => Promise<boolean>;
  close: () => void;
  done: (message: string, requiresConsent?:boolean) => Promise<void>;
}) {
  const t = useTranslations("portalNda"),
    locale = useLocale(),
    ids = useId(),
    [lang, L] = useState<Lang>(langs.find((l) => l === locale) ?? "ru");
  const [doc, D] = useState<PortalNdaDraft>(() => {
    if (seed && target.mode === "copy")
      return { ...blank(basis), notes: seed.notes, requireReacceptance: seed.requireReacceptance, texts: { ...seed.texts } };
    if (!initial) return blank(basis);
    return target.mode === "copy"
      ? {
          ...blank(basis),
          notes: initial.notes,
          texts: editionTexts(initial),
          requireReacceptance: initial.requireReacceptance,
        }
      : fields(initial);
  });
  const [id] = useState(() => (target.mode === "copy" ? crypto.randomUUID() : target.id)),
    [op] = useState(() => crypto.randomUUID());
  const [discard, askDiscard] = useState(false);
  // `dirty` — черновик не сохранён на сервере (новая редакция и копия — сразу); `touched` — правка пользователя.
  // Защита от ухода — только после правки, как `F.markPanelDirty` прототипа: Esc в нетронутой копии закрывает окно.
  const [dirty, mark] = useState(target.mode === "new" || target.mode === "copy"),
    [touched, touch] = useState(false),
    [conf, C] = useState(false),
    [busy, B] = useState(false),
    [err, E] = useState(""),
    [conflict, stale] = useState(false);
  const lock = useRef(false),
    view = target.mode === "view",
    remove = target.mode === "remove";
  const set = <K extends keyof PortalNdaDraft>(k: K, v: PortalNdaDraft[K]) => {
    D((x) => ({ ...x, [k]: v }));
    mark(true);
    touch(true);
    E("");
  };
  const send = async (opType: "draft" | "confirm" | "delete") => {
    if (view || window.matchMedia(SMALL_SCREEN_QUERY).matches || lock.current || conflict) return;
    if (!remove && !portalNdaDraftInput.safeParse(doc).success) {
      E(t("numberError"));
      return;
    }
    if (opType === "confirm" && !portalNdaEditionTexts.safeParse(doc.texts).success) {
      const miss = langs.find((l) => !doc.texts[l].trim());
      if (miss) L(miss);
      C(false);
      E(t("contentError"));
      return;
    }
    lock.current = true;
    B(true);
    E("");
    try {
      if (!(await verify()) || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("scope");
      const h = headers(scope),
        url = path + "/" + id;
      if (remove) {
        await api(url, { headers: h, method: "DELETE", json: { revision: doc.revision } });
        await done(t("saved"));
        return;
      }
      let revision = doc.revision;
      if (dirty || !revision) {
        const saved = portalNdaEdition.parse(await api(url, { method: "PUT", headers: h, json: doc }));
        if (saved.id !== id || saved.revision !== revision + 1 || saved.state !== "draft") throw Error("stale");
        revision = saved.revision;
        D(fields(saved));
        mark(false);
      }
      if (opType === "confirm") {
        if (window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("desktop");
        const published = portalNdaEdition.parse(
          await api(url + "/publish", {
            method: "POST",
            headers: h,
            json: { revision, previousVersionNumber: basis, operationKey: op },
          }),
        );
        if (published.id !== id || published.state !== "active" || published.revision !== revision + 1)
          throw Error("unexpected");
      }
      await done(t(opType === "confirm" ? "published" : "saved"),opType==="confirm"&&doc.requireReacceptance);
    } catch (e) {
      const staleError = e instanceof ApiError && [403, 409].includes(e.status);
      stale(staleError);
      E(t(staleError ? "conflict" : "error"));
    } finally {
      lock.current = false;
      B(false);
    }
  };
  const requestPublish = () => {
    if (!portalNdaDraftInput.safeParse(doc).success) {
      E(t("numberError"));
      return;
    }
    if (!portalNdaEditionTexts.safeParse(doc.texts).success) {
      L(langs.find((l) => !doc.texts[l].trim()) ?? lang);
      E(t("contentError"));
      return;
    }
    E("");
    C(true);
  };
  if (discard)
    return (
      <Panel
        open
        alert
        icon="file-text"
        title={t("discard")}
        onClose={() => askDiscard(false)}
        dirty={false}
        footer={
          <>
            <Button label={t("cancel")} onClick={() => askDiscard(false)} />
            <Button danger label={t("discard")} onClick={close} />
          </>
        }
      >
        {null}
      </Panel>
    );
  if (conf || remove)
    return (
      <Panel
        open
        alert
        kind="nda-publication"
        icon="file-text"
        title={t(remove ? "remove" : "publish")}
        dirty={false}
        onClose={() => {
          if (!busy) {
            if (remove) close();
            else C(false);
          }
        }}
        footer={
          <>
            <Button label={t("cancel")} disabled={busy} onClick={() => (remove ? close() : C(false))} />
            <Button
              danger
              label={t(remove ? "remove" : "confirm")}
              disabled={busy || conflict}
              onClick={() => void send(remove ? "delete" : "confirm")}
            />
          </>
        }
      >
        <p>
          {remove
            ? t("removeHint")
            : t("publishHint", { version: doc.label, old: basis === null ? "—" : String(basis) })}
        </p>
        {!remove && doc.requireReacceptance && <p>{t("requiresConsent")}</p>}
        {err && <p role="alert">{err}</p>}
      </Panel>
    );
  return (
    <Panel
      open
      kind="nda-editor"
      icon="file-text"
      eyebrow={view ? undefined : versionLabel(doc.label)}
      title={view ? t("nda") + " / " + doc.label : t("editDraft")}
      dirty={!view && dirty && touched}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button
            disabled={busy}
            label={t(view ? "close" : "cancel")}
            onClick={() => (!view && dirty && touched ? askDiscard(true) : close())}
          />
          {!view && (
            <>
              <Button disabled={busy || conflict} label={t("saveDraft")} onClick={() => void send("draft")} />
              <Button primary disabled={busy || conflict} label={t("publish")} onClick={requestPublish} />
            </>
          )}
        </>
      }
    >
      <div className="pub-form">
        {view ? (
          <>{doc.notes && <p>{doc.notes}</p>}</>
        ) : (
          <>
            <Field label={t("number")} id={ids + "number"}>
              <input
                id={ids + "number"}
                aria-required="true"
                className={inputClass}
                maxLength={32}
                value={doc.label}
                onChange={(e) => set("label", e.target.value)}
              />
            </Field>
            <Field label={t("changeNotes")} id={ids + "notes"}>
              <textarea
                id={ids + "notes"}
                rows={2}
                className={inputClass}
                maxLength={2000}
                value={doc.notes}
                onChange={(e) => set("notes", e.target.value)}
              />
            </Field>
            <label className="admin-check">
              <input
                type="checkbox"
                checked={doc.requireReacceptance}
                onChange={(e) => set("requireReacceptance", e.target.checked)}
              />
              {t("requireAccept")}
            </label>
          </>
        )}
        {!view && seed?.manual?.length ? (
          <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note" data-nda-manual={seed.manual.join(" ")}>
            <Icon name="info" />
            <span>
              {seed.source ? t("legacySource", { tab: code[seed.source] }) + " " : ""}
              {t("legacyManual", { languages: seed.manual.map((l) => code[l]).join(", ") })}
            </span>
          </p>
        ) : null}
        <div className="pub-languages" role="tablist" aria-label={t("text")}>
          {langs.map((l, i) => (
            <button
              key={l}
              type="button"
              role="tab"
              id={ids + l}
              aria-selected={lang === l}
              aria-controls={ids + "copy"}
              tabIndex={lang === l ? 0 : -1}
              data-filled={!!doc.texts[l].trim()}
              onClick={() => L(l)}
              onKeyDown={(e) => {
                const n =
                  e.key === "ArrowRight"
                    ? (i + 1) % 3
                    : e.key === "ArrowLeft"
                      ? (i + 2) % 3
                      : e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? 2
                          : -1;
                if (n !== -1) {
                  e.preventDefault();
                  L(langs[n]!);
                  document.getElementById(ids + langs[n])?.focus();
                }
              }}
            >
              {code[l]}
              <Icon name={doc.texts[l].trim() ? "check-circle" : "circle"} />
            </button>
          ))}
        </div>
        {view ? (
          <article
            id={ids + "copy"}
            role="tabpanel"
            aria-labelledby={ids + lang}
            className="pub-legal-copy"
            lang={lang}
          >
            {doc.texts[lang] || "—"}
          </article>
        ) : (
          <div id={ids + "copy"} role="tabpanel" aria-labelledby={ids + lang}>
            <Field label={t("text")} id={ids + "body"}>
              <textarea
                id={ids + "body"}
                lang={lang}
                rows={7}
                className={inputClass}
                maxLength={50000}
                value={doc.texts[lang]}
                onChange={(e) => set("texts", { ...doc.texts, [lang]: e.target.value })}
              />
            </Field>
          </div>
        )}
        {err && <p role="alert">{err}</p>}
      </div>
    </Panel>
  );
}
