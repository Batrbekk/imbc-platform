// Only geographic paths and marker positions are copied from the approved design — no companies or counts.
import type { KeyboardEvent, ReactElement } from "react";
import { useTranslations } from "use-intl";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/i18n/format";
import { Icon } from "@/portal/ui/icon";

import geometry from "./kazakhstan-boundaries.json";

import { REGIONS } from "./region-codes";

const density = (count: number) => count > 100 ? 5 : count >= 76 ? 4 : count >= 51 ? 3 : count >= 26 ? 2 : 1;
export type RegionCount = { code: string; label: string; count: number };

type MapProps = { rows: RegionCount[]; selected: string[]; toggle: (code: string) => void; mobile: boolean };

export function MapStage({ rows, selected, toggle, mobile, total }: MapProps & { total: number }) {
  const t = useTranslations("portal.overview");
  const format = useFormat();
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const shape = (id: string) => {
    const aliases = REGIONS[id] ?? [];
    const available = aliases.filter((code) => byCode.has(code));
    const options = available.length ? available : aliases.slice(0, 1);
    const active = options.some((code) => selected.includes(code));
    const row = options.length === 1 ? byCode.get(options[0]!) : undefined;
    // Count an alias only once: the production dictionary should have one active code per place.
    const count = row?.count ?? Math.max(0, ...options.map((code) => byCode.get(code)?.count ?? 0));
    const code = options.find((value) => selected.includes(value)) ?? options[0];
    const name = t(`regions.${id}`);
    const activate = () => { if (code) toggle(code); };
    const keyboard = (event: KeyboardEvent<SVGElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    };
    return {
      count, active, name,
      props: mobile ? {} : { role: "button", tabIndex: 0, "aria-pressed": active,
        "aria-label": `${name}: ${format.number(count)}`, onClick: activate, onKeyDown: keyboard },
      opacity: selected.length && !active ? 0.5 : 1,
    };
  };
  const regionHint = (key: string, marker: ReactElement, name: string, count: number) => mobile ? marker : (
    <Tooltip key={key}>
      <TooltipTrigger render={marker} />
      <TooltipContent role="tooltip" className="flex flex-col items-start gap-0 text-left">
        <strong>{name}</strong>
        <span className="text-blue-200 tabular-nums">
          {t("mapStats", { count, total: format.number(count), share: t("percent", {
            value: format.number(total ? Math.round(1000 * count / total) / 10 : 0),
          }) })}
        </span>
      </TooltipContent>
    </Tooltip>
  );
  return (
    <div id="kz-map-container" className={`relative w-full flex-1 flex items-center justify-center my-1 min-h-[295px]${mobile ? " mobile-region-map" : ""}`}>
      <svg id="kz-svg-map" viewBox="0 0 680 370" className="w-full h-auto max-h-[330px] select-none overflow-visible"
        role={mobile ? "img" : "group"} aria-label={t("map")}>
        <defs>
          <filter id="kzCountryShadow" x="-5%" y="-5%" width="110%" height="115%">
            <feDropShadow dx="0" dy="2" stdDeviation="2" floodColor="var(--foreground)" floodOpacity="0.22" />
          </filter>
        </defs>
        <g id="kz-water-layer" fill="var(--muted)" stroke="var(--border)" strokeWidth={0.5} pointerEvents="none">
          {geometry.water.map((d) => <path key={d} d={d} fillRule="evenodd" />)}
        </g>
        <g id="kz-regions-layer" filter="url(#kzCountryShadow)">
          {geometry.regions.map(({ id, d }) => {
            const { count, active, name, opacity, props } = shape(id);
            return regionHint(id, <path key={id} d={d} data-map-id={id} fillRule="evenodd" {...props}
              fill={active ? "var(--map-selected)" : `var(--map-density-${density(count)})`}
              fillOpacity={opacity} stroke="var(--card)" strokeWidth={active ? 2.5 : 1.8} strokeLinejoin="round"
              className={`kz-region${active ? " is-selected" : ""}`}>
              {mobile && <title>{name}: {format.number(count)}</title>}
            </path>, name, count);
          })}
        </g>
        <g id="kz-cities-layer">
          {geometry.cities.map(({ id, cx, cy, r }) => {
            const { count, active, name, opacity, props } = shape(id);
            return regionHint(id, <g key={id} data-map-id={id} {...props} opacity={opacity} className={`kz-city${active ? " is-selected" : ""}`}>
              {mobile && <title>{name}: {format.number(count)}</title>}
              {active && <circle cx={cx} cy={cy} r={r + 4.5} fill="none" stroke="var(--map-selected)" strokeWidth={2} strokeOpacity={0.7} />}
              <circle cx={cx} cy={cy} r={r} fill={active ? "var(--map-selected)" : "var(--foreground)"} stroke="var(--card)" strokeWidth={active ? 2.5 : 2} />
              <text x={cx} y={cy + 4} textAnchor="middle" fill="var(--card)" fontFamily="Roboto, Inter, sans-serif" fontSize={10} fontWeight={700}>{format.number(count)}</text>
            </g>, name, count);
          })}
        </g>
      </svg>
    </div>
  );
}

export function MapLegend({ mobile }: { mobile: boolean }) {
  const t = useTranslations("portal.overview");
  return (
    <div className={`pt-3 mt-1 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500${mobile ? " mobile-region-legend" : ""}`}>
      <div className="flex flex-wrap items-center gap-2.5">
        {["0–25", "26–50", "51–75", "76–100", "100+"].map((range, index) => (
          <span key={range} className="inline-flex items-center gap-1">
            <span className={`w-3.5 h-2.5 rounded-[2px] map-swatch-density-${index + 1}`} />
            <span className="tabular-nums">{range}</span>
          </span>
        ))}
        <span className="inline-flex items-center gap-1"><span className="w-3.5 h-2.5 rounded-[2px] map-swatch-selected" />{t("selected")}</span>
      </div>
      <small className="text-slate-400">{t("mapSource")}</small>
    </div>
  );
}

export function RegionsList({ rows, selected, toggle }: Omit<MapProps, "mobile">) {
  const format = useFormat();
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div id="region-bars-list" className="flex-1 space-y-1 overflow-y-auto max-h-[388px] pr-1 thin-scroll">
      {rows.map(({ code, label, count }) => {
        const active = selected.includes(code);
        return (
          <button key={code} type="button" data-bar-region={code} aria-pressed={active}
            className={`region-bar-row w-full text-left px-2 py-1.5 rounded-[7px] transition-all cursor-pointer flex items-center gap-2 ${active ? "bg-primary-soft ring-1 ring-primary-border" : "hover:bg-slate-50"}${selected.length && !active ? " opacity-45 hover:opacity-95" : ""}`}
            onClick={() => toggle(code)}>
            <span className={`w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center shrink-0 transition-colors ${active ? "bg-primary border-primary text-white" : "border-slate-300 bg-white"}`}>
              {active && <Icon name="check" className="text-[10px]" />}
            </span>
            <span className={`w-[126px] text-xs truncate shrink-0 ${active ? "font-semibold text-primary" : "text-slate-700 font-medium"}`} title={label}>{label}</span>
            <span className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
              <span className="block h-full rounded-full transition-all duration-200"
                style={{ width: `${count ? Math.max(6, count / max * 100) : 0}%`, background: active ? "var(--primary)" : "var(--chart-blue)" }} />
            </span>
            <span className="w-7 text-right text-xs tabular-nums shrink-0 font-semibold">{format.number(count)}</span>
          </button>
        );
      })}
    </div>
  );
}
