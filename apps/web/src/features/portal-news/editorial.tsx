import {AdminContentFrame} from '@/features/admin-portal/content-frame';
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  catalogDownloadContext,
  portalNewsEditorialList,
  portalNewsWrite,
  type PortalNewsEditorialEntry,
  type PortalNewsWrite,
  PORTAL_NEWS_CATEGORIES,
  PORTAL_NEWS_TARGETS,
} from "@imbc/contracts";
import { api } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";
import { useFormat } from "@/i18n/format";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { DataTable } from "@/portal/ui/data-table";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { RowMenu } from "@/portal/ui/row-menu";
import { Panel } from "@/portal/ui/panel";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { ErrorState } from "@/portal/ui/error-state";
import { SearchInput } from "@/portal/ui/search-input";
import { Filter } from "@/portal/ui/filter";
import { FilterChips } from "@/portal/ui/filter-chips";
import { EmptyFiltered } from "@/portal/ui/empty-state";
import { Pagination } from "@/portal/ui/pagination";
import { Choice } from "@/portal/ui/choice";
import { Field, inputClass } from "@/portal/ui/field";
const langs = ["ru", "kk", "en"] as const;
type Lang = (typeof langs)[number];
type Modal = { kind: "edit" | "preview" | "delete" | "visibility"; item: PortalNewsEditorialEntry } | { kind: "new" };
const blank: PortalNewsWrite = {
  title: { kk: "", ru: "", en: "" },
  body: { kk: "", ru: "", en: "" },
  state: "published",
  category: "company",
  profileId: null,
  target: null,
};
export function NewsEditorialPage() {
  const me = useMe({ revalidateSensitiveView: true }),
    t = useTranslations("portalNews");
  if (!me.data || me.isError) return <p role="status">{t(me.isError ? "denied" : "loading")}</p>;
  if (me.data.user.role !== "administrator") return <p role="alert">{t("denied")}</p>;
  return <AdminContentFrame current="news"><Manager key={me.data.user.id + me.data.user.organizationId} user={me.data.user} /></AdminContentFrame>;
}
function Manager({ user }: { user: Me["user"] }) {
  const t = useTranslations("portalNews"),
    day = usePortalFormat(),
    lang = useLocale() as Lang,
    phone = useSmallScreen(),
    [q, S] = useState(""),
    [page, P] = useState(1),
    [size, Z] = useState(10),
    // B-24 (дизайнер, 06.12.2026): «Источник» and «Видимость» facets with the search; AND between, OR inside.
    [sources, setSources] = useState<string[]>([]),
    [states, setStates] = useState<string[]>([]),
    [modal, M] = useState<Modal | null>(null);
  const params = new URLSearchParams({ language: lang, q, offset: String((page - 1) * size), limit: String(size) });
  for (const v of sources) params.append("source", v);
  for (const v of states) params.append("state", v);
  const sourceOptions = (["manual", "auto"] as const).map((value) => ({ value, label: t(value) })),
    stateOptions = (["published", "hidden"] as const).map((value) => ({ value, label: t(value) }));
  const reset = () => {
    S("");
    setSources([]);
    setStates([]);
    P(1);
  };
  const data = useQuery({
    queryKey: ["portal-news", "admin", user.id, lang, q, sources, states, page, size],
    queryFn: async ({ signal }) => portalNewsEditorialList.parse(await api("/v1/admin/news?" + params, { signal })),
    retry: false,
    refetchInterval: 30000,
  });
  const d = data.data;
  const cols = ["headline", "source", "visibility", "date"] as const;
  const cells = (n: PortalNewsEditorialEntry) => [
    <button
      type="button"
      className="font-medium text-primary hover:underline text-left editorial-title"
      key="title"
      onClick={() => M({ kind: "preview", item: n })}
    >
      {n.title[lang]}
    </button>,
    <div key="source">
      <Badge label={t(n.source)} tone={n.source === "manual" ? "neutral" : "info"} />
      {n.source !== "manual" && <div className="admin-secondary">{t("triggers." + n.trigger)}</div>}
    </div>,
    <Badge key="state" label={t(n.state)} tone={n.state === "published" ? "success" : "neutral"} />,
    <time key="date" dateTime={n.updatedAt}>
      {day.date(n.publishedAt ?? n.updatedAt)}
    </time>,
  ];
  const actions = (n: PortalNewsEditorialEntry) => (
    <RowMenu
      name={n.title[lang]}
      fa="ed-news-menu"
      fv={n.id}
      items={(phone?(["preview"] as const):(["preview", "edit", "visibility", "delete"] as const)).map((k) => ({
        id: "ed-news-" + k,
        label: t(k === "visibility" ? (n.state === "published" ? "hide" : "publish") : k),
        danger: k === "delete",
        onSelect: () => M({ kind: k, item: n }),
      }))}
    />
  );
  const pager = d && (
    <Pagination
      scope="editorialNews"
      page={page}
      total={d.total}
      pageSize={size}
      onPage={P}
      onPageSize={(n) => {
        Z(n);
        P(1);
      }}
    />
  );
  return (
    <section className="space-y-4" data-editorial="news">
      <div className="editorial-heading">
        <div>
          <h1 className="section-title">{t("manager")}</h1>
        </div>
        {!phone&&<Button primary icon="plus" label={t("add")} onClick={() => M({ kind: "new" })} />}
      </div>

      <div className="editorial-info">
        <Icon name="info" />
        <p>{t("intro")}</p>
      </div>
      <div className="filter-panel admin-toolbar">
        <SearchInput
          value={q}
          onChange={(v) => {
            S(v);
            P(1);
          }}
          placeholder={t("editorSearch")}
        />
        <Filter
          id="ed-news-source"
          label={t("source")}
          options={sourceOptions}
          value={sources}
          onChange={(values) => {
            setSources(values.map(String));
            P(1);
          }}
        />
        <Filter
          id="ed-news-visibility"
          label={t("visibility")}
          options={stateOptions}
          value={states}
          onChange={(values) => {
            setStates(values.map(String));
            P(1);
          }}
        />
        {q && !sources.length && !states.length && (
          <button type="button" className="final-link" onClick={reset}>
            {t("reset")}
          </button>
        )}
      </div>
      <FilterChips
        scope="editorialNews"
        state={{ filters: { source: sources, state: states } }}
        facets={{ source: sourceOptions, state: stateOptions }}
        onRemove={(key, value) => {
          if (key === "source") setSources((v) => v.filter((x) => x !== value));
          else setStates((v) => v.filter((x) => x !== value));
          P(1);
        }}
        onClearPeriod={() => undefined}
        onReset={reset}
      />
      {data.isError ? (
        <ErrorState title={t("error")} onRetry={() => void data.refetch()} />
      ) : !d ? (
        <p role="status">{t("loading")}</p>
      ) : (
        <div data-cabinet-result="admin-news">
          {!d.items.length ? (
            <div className="imbc-card">
              <EmptyFiltered
                scope="editorialNews"
                title={t("editorEmpty")}
                subtitle={t("emptyHint")}
                onReset={reset}
              />
            </div>
          ) : phone ? (
            <div className="imbc-card overflow-hidden">
              <MobileCardList label={t("manager")}>
                {d.items.map((n) => (
                  <MobileRowCard
                    key={n.id}
                    title={n.title[lang]}
                    open={{ fa: "ed-news-view", fv: n.id, onClick: () => M({ kind: "preview", item: n }) }}
                    menu={actions(n)}
                    badges={[cells(n)[2]]}
                    fields={[
                      { label: t("source"), value: cells(n)[1] },
                      { label: t("date"), value: cells(n)[3] },
                    ]}
                  />
                ))}
              </MobileCardList>
              {pager}
            </div>
          ) : (
            <DataTable<PortalNewsEditorialEntry>
              columns={cols.map((c, i) => ({ id: c, header: t(c), cell: (n) => cells(n)[i] }))}
              rows={d.items}
              rowKey={(n) => n.id}
              rowActions={actions}
              empty={null}
              columnWidths={[37, 24, 16, 15, 8]}
              footer={pager}
            />
          )}
        </div>
      )}
      {modal && (!phone||modal.kind==="preview") && (
        <NewsEditor
          key={modal.kind + ("item" in modal ? modal.item.id : "+")}
          user={user}
          initial={modal}
          close={() => M(null)}
        />
      )}
    </section>
  );
}
function NewsEditor({ user, initial, close }: { user: Me["user"]; initial: Modal; close: () => void }) {
  const t = useTranslations("portalNews"),
    fmt = useFormat(),
    lang = useLocale() as Lang,
    old = "item" in initial ? initial.item : null,
    client = useQueryClient();
  const [p, set] = useState<PortalNewsWrite>(
    old
      ? {
          title: old.title,
          body: old.body,
          category: old.category,
          state: old.state,
          profileId: old.profileId,
          target: old.target,
        }
      : blank,
  );
  const [l, L] = useState<Lang>(lang),
    [err, E] = useState(""),
    [busy, B] = useState(false),
    [dirty, D] = useState(false),
    [cq, Q] = useState("");
  const inFlight = useRef(false),
    // A-27: one idempotency key per form and payload. A repeated press or a retry after a lost answer replays the
    // stored receipt on the server (portal_news_command) instead of creating a second item.
    intent = useRef<{ key: string; payload: string } | null>(null);
  const editing = initial.kind === "new" || initial.kind === "edit";
  const choices = useQuery({
    queryKey: ["portal-news", "company-options", user.id, cq],
    queryFn: ({ signal }) =>
      api<{ id: string; name: string }[]>("/v1/admin/news/companies?q=" + encodeURIComponent(cq), { signal }),
    enabled: editing && old?.source !== "auto",
    retry: false,
  });
  function change<X extends keyof PortalNewsWrite>(field: X, v: PortalNewsWrite[X]) {
    D(true);
    set((old) => ({ ...old, [field]: v }));
  }
  async function save() {
    if (window.matchMedia(SMALL_SCREEN_QUERY).matches || inFlight.current) return;
    if (editing && !portalNewsWrite.safeParse(p).success) {
      E(t("missing"));
      L(langs.find((loc) => !p.title[loc].trim() || !p.body[loc].trim()) ?? l);
      return;
    }
    inFlight.current = true;
    B(true);
    E("");
    const id = old?.id,
      kind = initial.kind,
      m = kind === "new" ? "POST" : kind === "edit" ? "PATCH" : kind === "delete" ? "DELETE" : "POST",
      json =
        kind === "new"
          ? p
          : kind === "edit"
            ? { version: old!.version, item: p }
            : kind === "delete"
              ? { version: old!.version }
              : { version: old!.version, state: old!.state === "published" ? "hidden" : "published" },
      payload = JSON.stringify([kind, id ?? null, json]);
    if (intent.current?.payload !== payload) intent.current = { key: crypto.randomUUID(), payload };
    try {
      await api("/v1/admin/news" + (id ? "/" + id : "") + (kind === "visibility" ? "/visibility" : ""), {
        method: m,
        headers: { "idempotency-key": intent.current.key, "x-imbc-news-context": catalogDownloadContext(user) },
        json,
      });
      await client.invalidateQueries({ queryKey: ["portal-news"] });
      close();
    } catch {
      E(t("saveError"));
      await client.invalidateQueries({ queryKey: ["portal-news", "admin"] });
    } finally {
      inFlight.current = false;
      B(false);
    }
  }
  return (
    <Panel
      open
      title={
        initial.kind === "preview"
          ? old!.title[lang]
          : t(
              initial.kind === "new"
                ? "add"
                : initial.kind === "delete"
                  ? "removeTitle"
                  : initial.kind === "edit"
                    ? "edit"
                    : old!.state === "published"
                      ? "hide"
                      : "publish",
            )
      }
      onClose={() => {
        if (!busy) close();
      }}
      kind={initial.kind === "preview" ? "news-preview" : "ed-news"}
      icon={initial.kind === "delete" ? "trash" : "newspaper"}
      dirty={dirty}
      footer={
        <>
          {/* P2-11 (ux-patterns «Модальное окно»): у формы и подтверждения — «Отмена», «Закрыть» — только у просмотра. */}
          <Button label={t(initial.kind === "preview" ? "close" : "cancel")} data-fa="close-panel" disabled={busy} />
          {initial.kind !== "preview" && (
            <Button
              primary={initial.kind !== "delete"}
              danger={initial.kind === "delete"}
              label={busy ? t("saving") : t(
                editing
                  ? initial.kind === "new" && p.state === "published"
                    ? "publish"
                    : "save"
                  : initial.kind === "delete"
                    ? "delete"
                    : old!.state === "published"
                      ? "hide"
                      : "publish",
              )}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => void save()}
            />
          )}
        </>
      }
    >
      {err && (
        <p className="admin-error" role="alert">
          {err}
        </p>
      )}
      {initial.kind === "preview" ? (
        <div className="space-y-4 editorial-preview">
          <Badge tone="info" label={t("triggers." + old!.trigger)} />
          <div className="admin-secondary">
            {old!.companyName ?? "IMBC"}, {fmt.date(old!.publishedAt ?? old!.updatedAt)}
          </div>
          <p>{old!.body[lang]}</p>
        </div>
      ) : !editing ? (
        <p>{initial.kind === "delete" ? t("removeHint") : old!.title[lang]}</p>
      ) : (
        <form
          id="editorial-form"
          className="editorial-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset className="editorial-field">
            <legend>{t("visibility")} *</legend>
            <div className="editorial-chips">
              {(["published", "hidden"] as const).map((v) => (
                <label className="editorial-check" key={v}>
                  <input
                    name="status"
                    type="radio"
                    value={v}
                    checked={p.state === v}
                    onChange={() => change("state", v)}
                  />
                  {t(v)}
                </label>
              ))}
            </div>
          </fieldset>
          <div role="tablist" aria-label={t("langs")} className="final-tabs editorial-languages">
            {langs.map((v, i) => (
              <button
                type="button"
                key={v}
                id={"ed-news-tab-" + v}
                role="tab"
                aria-controls={"ed-news-fields-" + v}
                aria-selected={l === v}
                tabIndex={l === v ? 0 : -1}
                data-ed-language={v}
                onClick={() => L(v)}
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
                  if (n >= 0) {
                    e.preventDefault();
                    L(langs[n]!);
                    document.getElementById("ed-news-tab-" + langs[n])?.focus();
                  }
                }}
              >
                {{ ru: "РУС", kk: "ҚАЗ", en: "ENG" }[v]}
                <i
                  className="ph ph-check-circle"
                  data-ed-complete=""
                  hidden={!p.title[v].trim() || !p.body[v].trim()}
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
          {langs.map((v) => (
            <section
              key={v}
              role="tabpanel"
              aria-labelledby={"ed-news-tab-" + v}
              id={"ed-news-fields-" + v}
              className="editorial-fields"
              hidden={l !== v}
            >
              <Field id={"ed-news-title-" + v} label={t("headline") + " *"}>
                <input
                  id={"ed-news-title-" + v}
                  className={inputClass}
                  lang={v}
                  value={p.title[v]}
                  maxLength={240}
                  onChange={(e) => change("title", { ...p.title, [v]: e.target.value })}
                />
              </Field>
              <Field id={"ed-news-body-" + v} label={t("body") + " *"}>
                <textarea
                  id={"ed-news-body-" + v}
                  rows={5}
                  className={inputClass + " admin-textarea"}
                  lang={v}
                  value={p.body[v]}
                  maxLength={10000}
                  onChange={(e) => change("body", { ...p.body, [v]: e.target.value })}
                />
              </Field>
            </section>
          ))}
          {old?.source !== "auto" && (
            <>
              {/* 01.12.2026: выбор категории, компании и раздела профиля — `Choice` портала шириной с поле, не нативный select. */}
              <Field id="ed-news-category" label={t("category")}>
                <Choice
                  id="ed-news-category"
                  name="category"
                  ariaLabel={t("category")}
                  fieldPopover
                  value={p.category}
                  options={PORTAL_NEWS_CATEGORIES.map((v) => ({ value: v, label: t("categories." + v) }))}
                  onChange={(v) => {
                    const next = PORTAL_NEWS_CATEGORIES.find((c) => c === v);
                    if (next) change("category", next);
                  }}
                />
              </Field>
              <Field id="ed-news-company" label={t("company")}>
                <SearchInput value={cq} onChange={Q} placeholder={t("findCompany")} />
                <Choice
                  id="ed-news-company"
                  name="profileId"
                  ariaLabel={t("company")}
                  fieldPopover
                  // B-34: «Без привязки» — сброс связи, не совпадение; пустой поиск называет себя.
                  notFound={cq.trim() && choices.isSuccess && !choices.data.length ? t("noCompanies") : undefined}
                  value={p.profileId ?? ""}
                  options={[
                    { value: "", label: t("notSelected") },
                    ...(old?.profileId && !choices.data?.some((c) => c.id === old.profileId)
                      ? [{ value: old.profileId, label: old.companyName ?? "IMBC" }]
                      : []),
                    ...(choices.data ?? []).map((c) => ({ value: c.id, label: c.name })),
                  ]}
                  onChange={(id) => {
                    set((v) => ({ ...v, profileId: id || null, target: id ? "about" : null }));
                    D(true);
                  }}
                />
              </Field>
              {choices.isError && <ErrorState title={t("error")} onRetry={() => void choices.refetch()} />}
              {p.profileId && (
                <Field id="ed-news-target" label={t("openProfile")}>
                  <Choice
                    id="ed-news-target"
                    name="target"
                    ariaLabel={t("openProfile")}
                    fieldPopover
                    value={p.target ?? "about"}
                    options={PORTAL_NEWS_TARGETS.map((v) => ({ value: v, label: t("targets." + v) }))}
                    onChange={(v) => {
                      const next = PORTAL_NEWS_TARGETS.find((x) => x === v);
                      if (next) change("target", next);
                    }}
                  />
                </Field>
              )}
            </>
          )}
        </form>
      )}
    </Panel>
  );
}
