import { forecastWorkspaceValuesSchema, manufacturerForecastOptionsSchema } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { api, ApiError } from "@/lib/api";
import { FacetPanel } from "@/portal/ui/facet-panel";
import { Button } from "@/portal/ui/button";

import { literal, type Choices, type Dimension, type ForecastChoice } from "./facet-params";

export function ForecastFacet({
  dimension,
  label,
  anchor,
  choices,
  editionId,
  expected,
  forecastPath,
  locale,
  role,
  close,
  save,
  reject,
}: {
  dimension: Dimension;
  label: string;
  anchor: HTMLElement | null;
  choices: Choices;
  editionId: string;
  expected: { expectedAccountId: string; expectedOrganizationId: string };
  forecastPath: string;
  locale: string;
  role: string;
  close: () => void;
  save: (v: ForecastChoice[]) => void;
  reject: (error: unknown) => void;
}) {
  const t = useTranslations("manufacturerForecast");
  const [picked, setPicked] = useState<ForecastChoice[]>(choices[dimension] ?? []);
  const [search, setSearch] = useState(""),
    [pages, setPages] = useState<(string | null)[]>([null]);
  const isLiteral = literal(dimension) || (dimension === "commodity" && !!choices.source?.length),
    index = pages.length - 1,
    size = 30;
  const params = new URLSearchParams({ ...expected, editionId, locale, dimension, size: String(size) });
  if (dimension === "commodity" || dimension === "subcommodity") {
    choices.source?.forEach(item => params.append("sourceGroups", item.id));
    if (dimension === "subcommodity" && choices.commodity?.length) params.set("commodityIds", choices.commodity.map(item => item.id).join(","));
  }
  if (search.trim()) params.set("q", search.trim());
  if (isLiteral) params.set("offset", String(index * size));
  else {
    const cursor = pages[index];
    if (cursor) params.set("cursor", cursor);
    if (dimension === "type" && choices.group?.length === 1) params.set("groupId", choices.group[0]!.id);
  }
  const url = forecastPath + (isLiteral ? "/workspace-values?" : "/options?") + params;
  const query = useQuery({
    queryKey: ["forecast-facet", role, expected.expectedAccountId, expected.expectedOrganizationId, url],
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    queryFn: async ({ signal }) => {
      const raw = await api<unknown>(url, { signal });
      if (isLiteral) {
        const p = forecastWorkspaceValuesSchema.parse(raw);
        return {
          items: p.items.map(value => typeof value === "string" ? { id: value, name: value } : value),
          next: p.offset + p.limit < p.total ? String(p.offset + p.limit) : null,
        };
      }
      const p = manufacturerForecastOptionsSchema.parse(raw);
      return { items: p.items, next: p.nextCursor };
    },
  });
  const restricted =
    query.error instanceof ApiError &&
    ([401, 403].includes(query.error.status) ||
      ["forecast_account_changed", "forecast_page_changed", "forecast_filter_parent_invalid"].includes(
        query.error.code ?? "",
      ));
  useEffect(() => {
    if (restricted) reject(query.error);
  }, [restricted, query.error, reject]);
  const items = query.isError || query.isFetching ? [] : (query.data?.items ?? []);
  const paging = (
    <div className="flex items-center justify-between px-2">
      {index > 0 && <Button small label={t("previousChoices")} onClick={() => setPages((v) => v.slice(0, -1))} />}
      {query.data?.next && !query.isFetching && (
        <Button small label={t("nextChoices")} onClick={() => setPages((v) => [...v, query.data?.next ?? null])} />
      )}
      {query.isError && !restricted && <Button small label={t("retry")} onClick={() => void query.refetch()} />}
    </div>
  );
  return (
    <FacetPanel
      id={"forecast-" + dimension}
      label={label}
      anchor={anchor}
      onClose={close}
      onDone={() => save(picked)}
      query={{
        value: search,
        onChange: (v) => {
          setSearch(v.slice(0, 160));
          setPages([null]);
        },
      }}
      options={items.map((v) => ({ label: v.name, value: v.id }))}
      value={picked.map((v) => v.id)}
      labels={picked.map((v) => v.name)}
      paging={paging}
      status={query.isFetching ? t("loading") : query.isError ? t("optionsUnavailable") : undefined}
      onChange={(values) => {
        if (values.length <= 50) {
          const known = new Map([...picked, ...items].map((v) => [v.id, v]));
          setPicked(values.map((v) => known.get(String(v))!).filter(Boolean));
        }
      }}
    />
  );
}
