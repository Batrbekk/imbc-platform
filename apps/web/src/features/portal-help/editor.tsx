import {AdminContentFrame} from '@/features/admin-portal/content-frame';
import { useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";
import {
  catalogDownloadContext,
  helpEditorList,
  helpStates,
  helpTopics,
  helpWrite,
  ROLES,
  type HelpArticle,
  type HelpFields,
} from "@imbc/contracts";
import { Pagination } from "@/portal/ui/pagination";
import { useLiveRefresh,WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { api,ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { Badge } from "@/portal/ui/badge";
import { Panel } from "@/portal/ui/panel";
import { Field, inputClass } from "@/portal/ui/field";
import { Filter } from "@/portal/ui/filter";
import { SearchInput } from "@/portal/ui/search-input";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { Choice } from "@/portal/ui/choice";
import { DataTable } from "@/portal/ui/data-table";
import { RowMenu } from "@/portal/ui/row-menu";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { EmptyState } from "@/portal/ui/empty-state";
const langs = ["ru", "kk", "en"] as const;
type Lang = (typeof langs)[number];
type Modal =
  | { kind: "view" | "edit" | "delete" | "visibility"; item: HelpArticle }
  | { kind: "new" }
  | { kind: "contact"; v: number; email: string | null };
const empty: HelpFields = {
  category: "profile",
  state: "draft",
  roles: [],
  title: { ru: "", kk: "", en: "" },
  content: { ru: "", kk: "", en: "" },
};
const cols = ["article", "roles", "languages", "status", "updated"] as const;
/** A-33: the error map without one field (cleared as soon as that field changes). */
const without = (errors: Record<string, string>, key: string) => {
  const next = { ...errors };
  delete next[key];
  return next;
};
export function HelpEditor() {
  const me = useMe({ revalidateSensitiveView: true }),
    t = useTranslations("portalHelp");
  if (!me.data || me.isError || me.data.user.role !== "administrator")
    return <p role="status">{t(me.isPending ? "loading" : "error")}</p>;
  const context = catalogDownloadContext(me.data.user);
  return <AdminContentFrame current="help"><Manager key={context} context={context} /></AdminContentFrame>;
}
function Manager({ context }: { context: string }) {
  const t = useTranslations("portalHelp"),
    roleNames = useTranslations("portal.roles"),
    lang = useLocale() as Lang,
    fmt = usePortalFormat(),
    phone = useSmallScreen();
  const [q, Q] = useState(""),
    [categories, C] = useState<string[]>([]),
    [page, P] = useState(1), [size,Z]=useState(10),
    [states, S] = useState<string[]>([]),
    [roles, R] = useState<string[]>([]),
    [modal, M] = useState<Modal | null>(null);
  const snapshot = useRef<{ categories: string[]; roles: string[]; states: string[] } | null>(null);
  const query = useQuery({
    queryKey: ["help", "manager", context],
    queryFn: async ({ signal }) =>
      helpEditorList.parse(
        await api("/v1/admin/help", { signal, passive: true, headers: { "x-imbc-help-context": context } }),
      ),
    retry: false,
    refetchOnWindowFocus:false,
    gcTime: 0,
  });
  useLiveRefresh(!modal && !(query.error instanceof ApiError && [401,403,409].includes(query.error.status)),WORKFLOW_REFRESH_MS,()=>query.refetch({cancelRefetch:false,throwOnError:true}));
  const data = query.data;
  const filtered =
    data?.items.filter(
      (a) =>
        (!categories.length || categories.includes(a.category)) &&
        (!states.length || states.includes(a.state)) &&
        (!roles.length || a.roles.some((r) => roles.includes(r))) &&
        [...Object.values(a.title), a.content[lang], t("topic." + a.category)]
          .join(" ")
          .toLocaleLowerCase(lang)
          .includes(q.trim().toLocaleLowerCase(lang)),
    ) ?? [];
  const activePage=Math.min(page,Math.max(1,Math.ceil(filtered.length/size))), visible=filtered.slice((activePage-1)*size,activePage*size), pager=<Pagination scope="editorialHelp" page={activePage} pageSize={size} total={filtered.length} onPage={P} onPageSize={(n)=>{Z(n);P(1);}}/>;
  const title = (a: HelpArticle) => a.title[lang] || Object.values(a.title).find(Boolean) || t("draft");
  const cells = (a: HelpArticle) => [
    <div key="title">
      <button
        type="button"
        className="font-medium text-primary hover:underline text-left editorial-title"
        onClick={() => M({ kind: "view", item: a })}
      >
        {title(a)}
      </button>
      <div className="admin-secondary">{t("topic." + a.category)}</div>
    </div>,
    a.roles.map((r) => roleNames(r)).join(", "),
    langs
      .filter((l) => a.title[l] && a.content[l])
      .map((l) => l.toUpperCase())
      .join(" / "),
    <Badge key="badge" label={t(a.state)} tone={a.state === "published" ? "success" : "neutral"} />,
    fmt.date(a.updatedAt),
  ];
  const menu = (a: HelpArticle) => (
    <RowMenu
      name={title(a)}
      fa="ed-article-menu"
      fv={a.id}
      items={(["view", "edit", "visibility", "delete"] as const).map((k) => ({
        id: "ed-article-" + k,
        label: t(k === "visibility" ? (a.state === "published" ? "hide" : "publish") : k),
        danger: k === "delete",
        onSelect: () => M({ kind: k, item: a }),
      }))}
    />
  );
  const reset = () => {
    P(1); Q("");
    C([]);
    S([]);
    R([]);
  };
  if (query.isError || !data)
    return (
      <div role="status">
        {t(query.isError ? "error" : "loading")}
        {query.isError && <Button label={t("retry")} onClick={() => void query.refetch()} />}
      </div>
    );
  return (
    <section className="space-y-4" data-editorial="help" data-cabinet-result="admin-help">
      <header className="editorial-heading">
        <div>
          <h1 className="section-title">{t("centre")}</h1>
          <p className="section-subtitle">{t("centreHint")}</p>
        </div>
        {!phone&&<Button primary icon="plus" label={t("add")} onClick={() => M({ kind: "new" })} />}
      </header>
      {/* 01.12.2026: на телефоне поиск и кнопка «Фильтры» над шторкой, как в прототипе (`ui.filterPanel`). */}
      <MobileFilterDrawer
        scope="editorialHelp"
        count={categories.length + roles.length + states.length}
        search={<SearchInput value={q} onChange={v=>{P(1);Q(v)}} placeholder={t("search")} />}
        onOpen={() => { snapshot.current = { categories, roles, states }; }}
        onApply={() => { snapshot.current = null; }}
        onCancel={() => { if (snapshot.current) { C(snapshot.current.categories); R(snapshot.current.roles); S(snapshot.current.states); } snapshot.current = null; }}
        onReset={() => { P(1); C([]); R([]); S([]); }}
      >
        {(searchControl) => (
          <div className="admin-toolbar">
            {searchControl}
            <Filter
              id="ed-help-category"
              label={t("category")}
              value={categories}
              options={helpTopics.map((c) => ({ value: c, label: t("topic." + c) }))}
              onChange={(v) => {P(1);C(v.map(String))}}
            />
            <Filter
              id="ed-help-role"
              label={t("role")}
              value={roles}
              options={ROLES.map((r) => ({ value: r, label: roleNames(r) }))}
              onChange={(v) => {P(1);R(v.map(String))}}
            />
            <Filter
              id="ed-help-status"
              label={t("status")}
              value={states}
              options={helpStates.map((s) => ({ value: s, label: t(s) }))}
              onChange={(v) => {P(1);S(v.map(String))}}
            />
            {!phone && !!(q || roles.length || states.length || categories.length) && <Button small icon="x" label={t("reset")} onClick={reset} />}
          </div>
        )}
      </MobileFilterDrawer>
      {!filtered.length ? (
        <EmptyState icon="question" title={t("empty")} action={<Button label={t("reset")} onClick={reset} />} />
      ) : phone ? (
        <>
          <MobileCardList label={t("centre")}>
            {visible.map((a) => (
              <MobileRowCard
                key={a.id}
                title={title(a)}
                open={{ fa: "ed-article-view", fv: a.id, onClick: () => M({ kind: "view", item: a }) }}
                menu={undefined}
                badges={[cells(a)[3]]}
                fields={[
                  { label: t("roles"), value: cells(a)[1] },
                  { label: t("languages"), value: cells(a)[2] },
                  { label: t("updated"), value: cells(a)[4] },
                ]}
              />
            ))}
          </MobileCardList>{pager}
        </>
      ) : (
        <DataTable<HelpArticle>
          rows={visible} footer={pager}
          rowKey={(a) => a.id}
          columns={cols.map((c, i) => ({ id: c, header: t(c), cell: (a) => cells(a)[i] }))}
          rowActions={menu}
          empty={null}
          columnWidths={[34, 19, 13, 13, 13, 8]}
        />
      )}
      {/* Публичный адрес поддержки (раздел 8.2) — в прототипе его нет; карточка в стиле портала. */}
      <div className="imbc-card admin-section help-side-card flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="section-title">{t("supportEmail")}</h2>
          <p className="admin-secondary">{data.supportEmail ?? t("unconfigured")}</p>
        </div>
        {!phone&&<Button
          label={t("edit")}
          onClick={() => M({ kind: "contact", v: data.contactVersion, email: data.supportEmail })}
        />}
      </div>
      {modal && (!phone||modal.kind==="view") && (
        <Edit
          key={modal.kind + ("item" in modal ? modal.item.id : "")}
          context={context}
          modal={modal}
          close={() => M(null)}
        />
      )}
    </section>
  );
}
function Edit({ context, modal, close }: { context: string; modal: Modal; close: () => void }) {
  const t = useTranslations("portalHelp"),
    r = useTranslations("portal.roles"),
    cache = useQueryClient(),
    initial = "item" in modal ? modal.item : null;
  const [id] = useState(() => initial?.id ?? crypto.randomUUID()),
    [a, set] = useState<HelpFields>(() =>
      initial
        ? {
            category: initial.category,
            state: initial.state,
            roles: initial.roles,
            title: initial.title,
            content: initial.content,
          }
        : empty,
    ),
    [tab, T] = useState(useLocale() as Lang),
    [email, E] = useState(modal.kind === "contact" ? (modal.email ?? "") : ""),
    [failure, F] = useState(""),
    busyRef = useRef(false),
    [busy, B] = useState(false),
    // A-33: errors under the exact fields (`roles`, `title-ru`, `content-kk`…); valid input is never cleared.
    [errors, setErrors] = useState<Record<string, string>>({});
  const kind = modal.kind,
    editing = kind === "edit" || kind === "new",
    visibility = initial?.state === "published" ? "hidden" : "published",
    verb =
      kind === "contact"
        ? "supportEmail"
        : kind === "new"
          ? "add"
          : kind === "edit"
            ? "editArticle"
            : kind === "delete"
              ? "deleteArticle"
              : kind === "visibility"
                ? visibility === "hidden"
                  ? "hide"
                  : "publish"
                : "view";
  async function save() {
    if (busyRef.current || window.matchMedia("(max-width: 768px)").matches) return;
    const art = kind === "visibility" ? { ...a, state: visibility } : a;
    const checked = editing || kind === "visibility" ? helpWrite.safeParse(art) : null;
    if (checked && !checked.success) {
      const noText = langs.every(l => !art.title[l].trim() && !art.content[l].trim());
      if (editing && noText) {
        setErrors({}); F(art.roles.length ? "textRequired" : "emptyArticle");
        document.getElementById("ed-title-" + tab)?.focus();
        return;
      }
      const next: Record<string, string> = {};
      for (const issue of checked.error.issues) {
        const [field, lang] = issue.path.map(String);
        if (field === "roles") next.roles = t("rolesRequired");
        else if ((field === "title" || field === "content") && lang)
          next[field + "-" + lang] = t(field === "title" ? "titleRequired" : "bodyRequired");
        else if (field === "title") {
          for (const l of langs) {
            if (art.title[l].trim() && !art.content[l].trim()) next["content-" + l] = t("bodyRequired");
            if (art.content[l].trim() && !art.title[l].trim()) next["title-" + l] = t("titleRequired");
          }
        }
      }
      setErrors(next);
      F(art.state === "published" ? "translations" : editing && Object.keys(next).length ? "" : "textRequired");
      if (editing) {
        const first = Object.keys(next)[0],
          lang = first?.split("-")[1] as Lang | undefined;
        if (lang) T(lang);
        setTimeout(() => {
          const target =
            first === "roles"
              ? document.querySelector<HTMLElement>('#editorial-form input[name="roles"]')
              : document.getElementById("ed-" + (first?.startsWith("content") ? "body" : "title") + "-" + lang);
          target?.focus();
        });
      }
      return;
    }
    setErrors({});
    busyRef.current = true;
    B(true);
    F("");
    try {
      const headers = { "x-imbc-help-context": context },
        root = "/v1/admin/help/";
      if (modal.kind === "contact")
        await api(root + "support", {
          method: "PUT",
          headers,
          json: { expectedVersion: modal.v, email: email.trim() || null },
        });
      else
        await api(root + "articles/" + id, {
          method: kind === "delete" ? "DELETE" : "PUT",
          headers,
          json:
            kind === "delete"
              ? { expectedVersion: initial!.version }
              : { expectedVersion: initial?.version ?? 0, article: art },
        });
      await cache.invalidateQueries({ queryKey: ["help"] });
      close();
    } catch {
      F("failed");
    } finally {
      B(false);
      busyRef.current = false;
    }
  }
  return (
    <Panel
      open
      icon={kind === "delete" ? "trash" : kind === "contact" ? "envelope-simple" : "article"}
      title={t(verb)}
      onClose={() => {
        if (!busyRef.current) close();
      }}
      footer={
        <>
          {/* P2-11 (ux-patterns «Модальное окно»): у формы и подтверждения — «Отмена», «Закрыть» — только у просмотра. */}
          <Button data-fa="close-panel" label={t(kind === "view" ? "close" : "cancel")} disabled={busy} />
          {kind !== "view" && (
            <Button
              primary={kind !== "delete"}
              danger={kind === "delete"}
              disabled={busy}
              onClick={() => void save()}
              label={t(
                kind === "delete"
                  ? "delete"
                  : kind === "visibility"
                    ? visibility === "published"
                      ? "publish"
                      : "hide"
                    : "save",
              )}
            />
          )}
        </>
      }
    >
      {kind === "contact" ? (
        <Field label={t("supportEmail")} id="public-help-email">
          <input
            className={inputClass}
            id="public-help-email"
            type="email"
            maxLength={254}
            value={email}
            onChange={(e) => E(e.target.value)}
          />
        </Field>
      ) : kind === "delete" ? (
        <p>{t("confirmArticle", { name: a.title[tab] || t("draft") })}</p>
      ) : kind === "visibility" ? (
        <p>{a.title[tab] || t("draft")}</p>
      ) : (
        // 01.12.2026: форма статьи по `editorial-form` прототипа — категория выбором портала, роли и статус чипами,
        // языки вкладками портала, поля — классами `F.input`, без нативных select и чекбоксов shadcn.
        <form
          id="editorial-form"
          className="editorial-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {editing ? (
            <>
              <Field label={t("category") + " *"} id="ed-help-topic">
                <Choice
                  id="ed-help-topic"
                  name="category"
                  ariaLabel={t("category")}
                  value={a.category}
                  options={helpTopics.map((c) => ({ value: c, label: t("topic." + c) }))}
                  onChange={(v) => {
                    const next = helpTopics.find((c) => c === v);
                    if (next) set({ ...a, category: next });
                  }}
                />
              </Field>
              <fieldset className="editorial-field" aria-invalid={!!errors.roles || undefined} aria-describedby={errors.roles ? "ed-help-roles-error" : undefined}>
                <legend>{t("roles")} *</legend>
                <div className="editorial-chips">
                  {ROLES.map((role) => (
                    <label key={role} className="editorial-check">
                      <input
                        type="checkbox"
                        name="roles"
                        value={role}
                        checked={a.roles.includes(role)}
                        onChange={(e) => {
                          set({ ...a, roles: e.target.checked ? [...a.roles, role] : a.roles.filter((x) => x !== role) });
                          setErrors((current) => without(current, "roles"));
                        }}
                      />
                      {r(role)}
                    </label>
                  ))}
                </div>
                {errors.roles && <p id="ed-help-roles-error" className="admin-error">{errors.roles}</p>}
              </fieldset>
              <fieldset className="editorial-field">
                <legend>{t("status")} *</legend>
                <div className="editorial-chips">
                  {helpStates.map((state) => (
                    <label key={state} className="editorial-check">
                      <input
                        type="radio"
                        name="status"
                        value={state}
                        checked={a.state === state}
                        onChange={() => set({ ...a, state })}
                      />
                      {t(state)}
                    </label>
                  ))}
                </div>
                <p className="admin-secondary">{t("draftRule")}</p>
              </fieldset>
            </>
          ) : null}
          <div role="tablist" aria-label={t("languages")} className="final-tabs editorial-languages">
            {langs.map((l, i) => (
              <button
                type="button"
                key={l}
                id={"ed-help-tab-" + l}
                role="tab"
                aria-controls={"ed-help-fields-" + l}
                aria-selected={tab === l}
                tabIndex={tab === l ? 0 : -1}
                data-ed-language={l}
                onClick={() => T(l)}
                onKeyDown={(e) => {
                  const n = e.key === "ArrowRight" ? (i + 1) % 3 : e.key === "ArrowLeft" ? (i + 2) % 3 : e.key === "Home" ? 0 : e.key === "End" ? 2 : -1;
                  if (n >= 0) {
                    e.preventDefault();
                    T(langs[n]!);
                    document.getElementById("ed-help-tab-" + langs[n])?.focus();
                  }
                }}
              >
                {{ ru: "РУС", kk: "ҚАЗ", en: "ENG" }[l]}
                {editing && (
                  <i className="ph ph-check-circle" data-ed-complete="" hidden={!a.title[l].trim() || !a.content[l].trim()} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          {langs.map((l) => (
            <section key={l} role="tabpanel" aria-labelledby={"ed-help-tab-" + l} id={"ed-help-fields-" + l} className="editorial-fields" hidden={tab !== l}>
              {editing ? (
                <>
                  {/* A-33: «*» у полей языка — только для публикации; правило черновика — подсказка у статуса. */}
                  <Field id={"ed-title-" + l} label={t("title") + (a.state === "published" ? " *" : "")}>
                    <input
                      id={"ed-title-" + l}
                      className={inputClass}
                      lang={l}
                      value={a.title[l]}
                      maxLength={240}
                      aria-invalid={!!errors["title-" + l] || undefined}
                      aria-describedby={errors["title-" + l] ? "ed-title-" + l + "-error" : undefined}
                      onChange={(e) => {
                        set({ ...a, title: { ...a.title, [l]: e.target.value } });
                        setErrors((current) => without(current, "title-" + l));
                      }}
                    />
                    {errors["title-" + l] && <p id={"ed-title-" + l + "-error"} className="admin-error">{errors["title-" + l]}</p>}
                  </Field>
                  <Field id={"ed-body-" + l} label={t("body") + (a.state === "published" ? " *" : "")}>
                    <textarea
                      id={"ed-body-" + l}
                      className={inputClass + " admin-textarea"}
                      lang={l}
                      rows={7}
                      value={a.content[l]}
                      maxLength={12000}
                      aria-invalid={!!errors["content-" + l] || undefined}
                      aria-describedby={errors["content-" + l] ? "ed-body-" + l + "-error" : undefined}
                      onChange={(e) => {
                        set({ ...a, content: { ...a.content, [l]: e.target.value } });
                        setErrors((current) => without(current, "content-" + l));
                      }}
                    />
                    {errors["content-" + l] && <p id={"ed-body-" + l + "-error"} className="admin-error">{errors["content-" + l]}</p>}
                  </Field>
                </>
              ) : (
                <div className="editorial-preview">
                  <h3 className="section-title">{a.title[l] || t("draft")}</h3>
                  <p>{a.content[l]}</p>
                </div>
              )}
            </section>
          ))}
        </form>
      )}
      {failure && <p className="admin-error" role="alert">{t(failure)}</p>}
    </Panel>
  );
}
