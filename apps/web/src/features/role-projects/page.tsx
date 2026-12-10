import { projectScopeName } from "../lps/scope-name";
import {useLinkedRecord} from "@/lib/use-linked-record";
import {ProjectAttachmentLink} from "@/features/lps/project-attachment";
import {
  can,
  catalogDownloadContext,
  lpsObserverProjectSchema,
  lpsObserverProjectQuerySchema,
  lpsObserverProjectListSchema,
  lpsObserverProjectOverviewSchema,
  lpsProjectSchema,
  lpsProjectListSchema,
  lpsProjectOverviewSchema,
  type LpsEntryRead,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { useRef, useState, type ReactNode } from "react";
import { Navigate, Link, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import {
  readCatalog,
  useCatalogSessionInvalidated,
  type CatalogAuthority,
} from "@/features/catalog-downloads/session-proof";
import { lpsApi } from "@/features/lps/api";
import { LpsStaffBoundary } from "@/features/lps/authority-boundary";
import { useLpsAuthority, type LpsAuthority } from "@/features/lps/authority";
import { LpsLeaveGuard } from "@/features/lps/feedback";
import { LpsDeleteDialog } from "@/features/lps/delete-dialog";
import { LpsEntryEditor } from "@/features/lps/entry-editor";
import { readOperatorLpsParams, operatorLpsRequest, changeOperatorLpsParams } from "@/features/lps-operator/params";
import { LocalizationProjects, ProjectDetails, type ProjectDisplay } from "@/features/lps-operator/projects";
import { busyRetryDelay, retryBusyRead } from "@/features/sme-tasks/busy-retry";
import { ApiError } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";
import { Button, buttonClass } from "@/portal/ui/button";
import { ErrorState } from "@/portal/ui/error-state";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { LpsPage } from "@/routes/app/lps";
import { DirectorFields } from "./director-fields";

const denied = (e: unknown) => e instanceof ApiError && [401, 403, 404, 409].includes(e.status);
type Role = "observer" | "director" | "administrator" | "expert";
export function RoleProjectsPage() {
  const me = useMe({ revalidateSensitiveView: true }),
    client = useQueryClient(),
    invalid = useCatalogSessionInvalidated(client),
    [search] = useSearchParams(),
    t = useTranslations("lpsOperator");
  // The director's and the administrator's register keeps its form during a same-session check (`verifying`).
  if (!me.data || me.isError || invalid || (me.isFetching && me.data.user.role !== "director" && me.data.user.role !== "administrator"))
    return <SessionStatus error={me.isError || invalid} retry={() => void me.refetch()} />;
  const { user, gates } = me.data;
  // Замечание IMBC 03.12.2026: у Администратора «Локализация» — пункт меню с тем же реестром проектов, что у ГД и SME;
  // архив реестра (`?archive=1`) — как у них.
  if (user.role === "administrator") return search.get("archive") === "1" ? <LpsPage /> : <Navigate replace to={"/admin/catalog/localization" + (search.size ? "?" + search : "")} />;
  // SME «Проекты по локализации» (prototype `localization`): the expert works in the same register as the director.
  if (user.role !== "director" && user.role !== "observer" && user.role !== "expert") return <LpsPage />;
  const staffRole = user.role === "observer" ? null : user.role;
  if (
    !gates.mfa ||
    !gates.responsibility ||
    gates.initialNdaRequired ||
    user.organizationType !== (staffRole ? "imbc" : "observer")
  )
    return <p role="alert">{t("forbidden")}</p>;
  if (staffRole && search.get("archive") === "1") return <LpsPage />;
  const a = { identity: catalogDownloadContext(user), proof: client.getQueryState(meKey)?.dataUpdateCount ?? 0 };
  return staffRole ? (
    <LpsStaffBoundary>
      <DirectorWorkspace key={a.identity} role={staffRole} authority={a} verifying={me.isFetching} />
    </LpsStaffBoundary>
  ) : (
    <Workspace key={a.identity + ":" + a.proof} role="observer" authority={a} />
  );
}
function DirectorWorkspace({ role, authority, verifying }: { role: "director" | "expert"; authority: CatalogAuthority; verifying: boolean }) {
  const staff = useLpsAuthority();
  return <Workspace role={role} authority={authority} staff={staff} verifying={verifying} />;
}

/**
 * ADM-03, «Локализация» администратора (пункт меню по замечанию IMBC 03.12.2026, прежде вкладка «Каталога»): тот же
 * реестр проектов прототипа, что у директора (`workspace.renderLps`); добавление, правка и удаление — редактор записи LPS.
 * Сервер разрешает их по lps.edit администратора (policy.ts), маршрут чтения — /v1/lps/administrator/projects.
 */
export function AdministratorProjects({ navigation }: { navigation?: ReactNode }) {
  const me = useMe({ revalidateSensitiveView: true }),
    client = useQueryClient(),
    invalid = useCatalogSessionInvalidated(client),
    t = useTranslations("lpsOperator");
  if (!me.data || me.isError || invalid) return <SessionStatus error={me.isError || invalid} retry={() => void me.refetch()} />;
  const { user, gates } = me.data;
  if (user.role !== "administrator" || user.organizationType !== "imbc" || !gates.mfa || !gates.responsibility || gates.initialNdaRequired)
    return <p role="alert">{t("forbidden")}</p>;
  const a = { identity: catalogDownloadContext(user), proof: client.getQueryState(meKey)?.dataUpdateCount ?? 0 };
  return (
    <LpsStaffBoundary>
      <AdministratorWorkspace key={a.identity} authority={a} verifying={me.isFetching} navigation={navigation} />
    </LpsStaffBoundary>
  );
}
function AdministratorWorkspace({ authority, verifying, navigation }: { authority: CatalogAuthority; verifying: boolean; navigation?: ReactNode }) {
  const staff = useLpsAuthority();
  return <Workspace role="administrator" authority={authority} staff={staff} verifying={verifying} navigation={navigation} />;
}

function Workspace({ role, authority, staff, verifying = false, navigation }: {
  role: Role; authority: CatalogAuthority; staff?: LpsAuthority; verifying?: boolean; navigation?: ReactNode;
}) {
  const locale = useLocale(),
    t = useTranslations("lpsOperator"),
    p = useTranslations("lpsProjects"),
    f = useTranslations("lpsProjects.form"),
    l = useTranslations("lps"),
    client = useQueryClient();
  const [search, setSearch] = useSearchParams(),
    mobile = useSmallScreen(),
    trigger = useRef<HTMLElement | null>(null);
  const [selected, select] = useLinkedRecord("project"),
    [editor, edit] = useState<LpsEntryRead | null | undefined>(),
    [remove, del] = useState<LpsEntryRead | null>(null);
  // sme.js / admin.js `projectMenuItems`: «Редактировать проект» (and «Удалить проект») from the row menu open the staff
  // record first; the project card itself has only «Закрыть» and «Открыть профиль компании», as in the prototype.
  const [intent, setIntent] = useState<"edit" | "delete" | null>(null);
  const [dirty, setDirty] = useState(false),
    [pending, setPending] = useState(false),
    [notice, setNotice] = useState(""),
    [epoch, next] = useState(0);
  const observer = role === "observer",
    parsed = readOperatorLpsParams(search, locale, true, mobile);
  // The observer URL is itself a strict public query: no filter, ordering or date on a hidden value.
  const raw: Record<string, unknown> = { locale, ...(mobile && !search.has("offset") ? { limit: 10 } : {}) };
  for (const key of new Set(search.keys())) {
    if (key === "view") continue;
    const values = search.getAll(key);
    raw[key] = values.length === 1 ? values[0] : values;
  }
  const query =
    parsed.success && (!observer || lpsObserverProjectQuerySchema.safeParse(raw).success) ? parsed.data : null;
  const allowed = observer ? !!can("observer", "lps.read_open_projects", "g_lps") : !!staff?.visible;
  const url = "/v1/lps/" + role + "/projects",
    scope = ["portal-projects", role, authority.identity, authority.proof, epoch];
  const read = (path: string, signal: AbortSignal) => readCatalog(client, authority, path, signal);
  const listParams = query ? operatorLpsRequest(query) : "",
    overviewParams = query ? operatorLpsRequest(query, true) : "",
    facetParams = new URLSearchParams({ locale }).toString();
  const list = useQuery({
    queryKey: [...scope, "list", listParams],
    enabled: !verifying && allowed && !!query,
    gcTime: 0,
    // Owner's remarks 03.12.2026: filters, sort and pages keep the shown rows until the answer (same proof and epoch).
    placeholderData: keepPreviousWithin([...scope, "list"]),
    // ADM-02: `503 busy` is a bounded lock wait — repeated quietly twice before the error is shown.
    retry: retryBusyRead,
    retryDelay: busyRetryDelay,
    queryFn: async ({ signal }) => {
      const value = await read(url + "?" + listParams, signal);
      if (!observer) return lpsProjectListSchema.parse(value);
      const data = lpsObserverProjectListSchema.parse(value);
      return {
        ...data,
        items: data.items.map(({ companyName, ...other }) => ({ ...other, company: { name: companyName } })),
      };
    },
  });
  const figures = (params: string) => ({
    queryKey: [...scope, "graph", params],
    enabled: !verifying && allowed && !!query,
    gcTime: 0,
    placeholderData: keepPreviousWithin([...scope, "graph"]),
    retry: retryBusyRead,
    retryDelay: busyRetryDelay,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const value = await read(url + "/overview?" + params, signal);
      return (observer ? lpsObserverProjectOverviewSchema : lpsProjectOverviewSchema).parse(value);
    },
  });
  const graph = useQuery(figures(overviewParams)),
    facets = useQuery(figures(facetParams));
  const details = useQuery({
    queryKey: [...scope, "project", selected, locale],
    enabled: !verifying && allowed && !!query && !!selected,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<ProjectDisplay> => {
      const value = await read(url + "/" + encodeURIComponent(selected!) + "?" + facetParams, signal);
      if (!observer) return lpsProjectSchema.parse(value);
      const { companyName, ...data } = lpsObserverProjectSchema.parse(value);
      return { ...data, company: { name: companyName } };
    },
  });
  const inner = useQuery({
    queryKey: [...scope, "staff", selected, locale],
    enabled: !verifying && !!staff?.visible && !!query && !!selected && details.isSuccess,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => staff!.read(signal, () => lpsApi.entry(selected!, locale, signal)),
  });
  if (intent && inner.data && inner.data.id === selected) {
    const target = inner.data;
    setIntent(null);
    if (intent === "edit") edit(target);
    else del(target);
  }
  const retry = () => {
    setIntent(null);
    select(null);
    setNotice("");
    if (staff && !staff.visible)
      void staff.recover(async (signal) => {
        await read(url + "/overview?" + facetParams, signal);
      });
    else next((n) => n + 1);
  };
  const error = [list, graph, facets, details, inner].find((q) => q.isError)?.error;
  const err = (e: unknown) => <ErrorState title={t(denied(e) ? "forbidden" : "unexpected")} onRetry={retry} />;
  // ADM-02: a failed summary (overview or facets) stays in its own block with its own retry; the table, the search and
  // the filters keep working on the list answer. A refusal (401/403/404/409) still closes the whole page above.
  const summaryError = graph.error ?? facets.error;
  const summaryFailure = summaryError ? (
    <ErrorState
      title={p("summaryError")}
      action="lps-summary-retry"
      onRetry={() => {
        if (graph.isError) void graph.refetch();
        if (facets.isError) void facets.refetch();
      }}
    />
  ) : null;
  const close = () => {
    select(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const complete = (message: string) => {
    edit(undefined);
    del(null);
    setPending(false);
    setDirty(false);
    select(null);
    setNotice(message);
    void client.invalidateQueries({ queryKey: ["portal-projects", role, authority.identity] });
  };
  const editing = !!staff?.visible && !staff.readOnlyViewport && role !== "observer" && can(role, "lps.edit", "g_lps") === "all";
  const row = inner.data,
    title = <PageTitle title={p("title")} />;
  if (!allowed || (!verifying && denied(error)))
    return (
      <>
        {title}
        {err(error ?? staff?.error)}
      </>
    );
  if (!query)
    return (
      <>
        {title}
        <h1 className="page-title">{p("title")}</h1>
        <div role="alert" className="error-retry">
          {t("invalidFilters")} <Button label={t("clear")} onClick={() => setSearch({})} />
        </div>
      </>
    );
  return (
    <>
      {title}
      {staff && <LpsLeaveGuard dirty={dirty} pending={pending} />}
      {notice && <p role="status">{notice}</p>}
      {verifying ? <SessionStatus /> : <LocalizationProjects
        query={query}
        items={list.data?.items ?? []}
        total={list.data?.total}
        overview={graph.data ?? null}
        facets={facets.data ?? null}
        pending={list.isPending || graph.isPending || facets.isPending}
        busy={list.isPlaceholderData || graph.isPlaceholderData}
        cards={search.get("view") === "cards"}
        hideBusinessDate={observer}
        navigation={navigation}
        change={(patch, reset = true) => setSearch(changeOperatorLpsParams(search, patch, reset))}
        clear={() => setSearch({})}
        open={(id, el) => {
          trigger.current = el;
          select(id);
        }}
        rowActions={
          editing
            ? (id) => [
                { id: "project-edit", label: f("edit"), icon: "pencil-simple", onSelect: () => { setNotice(""); setIntent("edit"); select(id); } },
                // «Удалить проект» есть в меню SME прототипа; у Администратора его нет — право сохранено по решению IMBC 03.12 (ADM-03/LPS-03).
                { id: "project-delete", label: f("deleteTitle"), icon: "trash", danger: true, onSelect: () => { setNotice(""); setIntent("delete"); select(id); } },
              ]
            : undefined
        }
        error={list.error ? err(list.error) : null}
        // Ошибка выдачи уже закрывает реестр своим блоком: второй блок ошибки сводки под ним не показывается.
        overviewError={list.error ? null : summaryFailure}
        headerActions={
          editing ? (
            <div className="flex flex-wrap items-center gap-2">
              <Link className={buttonClass()} to="/lps/companies">
                {l("companies")}
              </Link>
              <Button
                primary
                icon="plus"
                label={p("addProject")}
                onClick={() => {
                  setNotice("");
                  edit(null);
                }}
              />
            </div>
          ) : null
        }
      />}
      {!verifying && selected && !remove && editor === undefined && !intent && (
        <ProjectDetails
          row={details.data ?? null}
          close={close}
          audience={role === "administrator" || role === "expert" ? "director" : role}
          status={details.isError ? err(details.error) : null}
          attachment={!observer && row?.attachment ? <ProjectAttachmentLink value={row.attachment}/> : undefined}
          internal={
            !observer &&
            (inner.isError ? (
              err(inner.error)
            ) : row ? (
              <DirectorFields row={row} />
            ) : (
              <p role="status">{l("loading")}</p>
            ))
          }
        />
      )}
      {/* Same-session revalidation refreshes the register, but must never replace the active form. */}
      {editing && editor !== undefined && (
        <LpsEntryEditor
          retry={retry}
          initial={editor}
          onDirtyChange={setDirty}
          onPendingChange={setPending}
          onClose={() => {
            // P1 (прототип): Escape и «Отмена» возвращают к реестру — карточка проекта под формой не открывается.
            edit(undefined);
            select(null);
            setDirty(false);
            setPending(false);
          }}
          onSaved={() => complete(l("saved"))}
        />
      )}
      {editing && remove && (
        <LpsDeleteDialog
          retry={retry}
          kind="entry"
          id={remove.id}
          name={remove.company.name + " — " + projectScopeName(remove,locale)}
          onPendingChange={setPending}
          onClose={() => {
            del(null);
            select(null);
            setPending(false);
          }}
          onDeleted={() => complete(l("deleted"))}
        />
      )}
    </>
  );
}
