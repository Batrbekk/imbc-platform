// Only geographic paths and marker positions are copied from the approved design — no companies or counts.
import { useState, type KeyboardEvent, type FocusEvent, type PointerEvent } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Icon } from "@/portal/ui/icon";

import geometry from "./kazakhstan-boundaries.json";

import { REGIONS } from "./region-codes";

const density = (count: number) => count > 100 ? 5 : count >= 76 ? 4 : count >= 51 ? 3 : count >= 26 ? 2 : 1;
export type RegionCount = { code: string; label: string; count: number };

type MapProps = { rows: RegionCount[]; selected: string[]; toggle: (code: string) => void; mobile: boolean;
  /** Hover or focus: prefetch the selection this click would make (owner's remarks 03.12.2026). */
  preview?: (code: string) => void };

export function MapStage({ rows, selected, toggle, mobile, total, preview }: MapProps & { total: number }) {
  const t = useTranslations("portal.overview");
  const format = useFormat();
  const [hint,setHint]=useState<{id:string;name:string;count:number;x:number;y:number}|null>(null);
  const show=(event:FocusEvent<SVGElement>|PointerEvent<SVGElement>,id:string,name:string,count:number)=>{
    const container=event.currentTarget.ownerSVGElement?.parentElement; if(!container)return;
    const bounds=container.getBoundingClientRect(),tooltip=container.querySelector<HTMLElement>("#map-tooltip");
    const target=event.currentTarget.getBoundingClientRect();
    const x=("clientX" in event?event.clientX:target.x+target.width/2)-bounds.x;
    const y=("clientY" in event?event.clientY:target.y+target.height/2)-bounds.y;
    setHint({id,name,count,x:Math.max(0,Math.min(x+12,bounds.width-(tooltip?.offsetWidth||240))),y:Math.max(0,Math.min(y+10,bounds.height-(tooltip?.offsetHeight||82)))});
  };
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
    // Название — из справочника `region` (строка `rows`), как в списке регионов и каталоге.
    const name = options.map((value) => byCode.get(value)?.label).find(Boolean) ?? "";
    const activate = () => { if (code) toggle(code); };
    const keyboard = (event: KeyboardEvent<SVGElement>) => {
      if(event.key==="Escape"){setHint(null);return;}
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    };
    return {
      count, active, name,
      props: mobile ? {} : { role: "button", tabIndex: 0, "aria-pressed": active,
        "aria-label": `${name}: ${format.number(count)}`, onClick: activate, onKeyDown: keyboard,
        "aria-describedby":hint?.id===id?"map-tooltip":undefined,
        onPointerMove:(e:PointerEvent<SVGElement>)=>show(e,id,name,count),onPointerEnter:(e:PointerEvent<SVGElement>)=>{show(e,id,name,count);if(code)preview?.(code);},onPointerLeave:()=>setHint(null),
        onFocus:(e:FocusEvent<SVGElement>)=>{show(e,id,name,count);if(code)preview?.(code);},onBlur:()=>setHint(null) },
      opacity: selected.length && !active ? 0.5 : 1,
    };
  };
  return (
    <div inert={mobile} id="kz-map-container" className={`relative w-full flex-1 flex items-center justify-center my-1 min-h-[295px]${mobile ? " mobile-region-map" : ""}`}>
      <svg id="kz-svg-map" viewBox="0 0 680 370" className="w-full h-auto max-h-[330px] select-none overflow-visible"
        role={mobile ? "presentation" : "group"} aria-hidden={mobile||undefined} aria-label={mobile?undefined:t("map")}>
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
            return <path key={id} d={d} data-map-id={id} fillRule="evenodd" {...props}
              fill={active ? "var(--map-selected)" : `var(--map-density-${density(count)})`}
              fillOpacity={opacity} stroke="var(--card)" strokeWidth={active ? 2.5 : 1.8} strokeLinejoin="round"
              className={`kz-region${active ? " is-selected" : ""}`}>
              {mobile && <title>{name}: {format.number(count)}</title>}
            </path>;
          })}
        </g>
        <g id="kz-cities-layer">
          {geometry.cities.map(({ id, cx, cy, r }) => {
            const { count, active, name, opacity, props } = shape(id);
            return <g key={id} data-map-id={id} {...props} opacity={opacity} className={`kz-city-marker${active ? " is-selected" : ""}`}>
              {mobile && <title>{name}: {format.number(count)}</title>}
              {active && <circle cx={cx} cy={cy} r={r + 4.5} fill="none" stroke="var(--map-selected)" strokeWidth={2} strokeOpacity={0.7} />}
              <circle cx={cx} cy={cy} r={r} fill={active ? "var(--map-selected)" : "var(--foreground)"} stroke="var(--card)" strokeWidth={active ? 2.5 : 2} />
              <text x={cx} y={cy + 4} textAnchor="middle" fill="var(--card)" fontFamily="Roboto, Inter, sans-serif" fontSize={11} fontWeight={700}>{format.number(count)}</text>
              <text x={cx} y={cy-r-6} textAnchor="middle" fill="var(--foreground)" fontFamily="Inter, sans-serif" fontSize={11} fontWeight={600} stroke="var(--card)" strokeWidth={3.5} paintOrder="stroke">{name}</text>
            </g>;
          })}
        </g>
      </svg>
      {!mobile&&<div id="map-tooltip" role="tooltip" hidden={!hint} className={(hint?"":"hidden ")+"pointer-events-none absolute z-30 px-3 py-2 rounded-[8px] bg-slate-900/95 text-white text-xs shadow-popover whitespace-nowrap"} style={{left:hint?.x,top:hint?.y}}>
        {hint&&<><div id="map-tooltip-name" className="font-semibold text-[12.5px]">{hint.name}</div><div id="map-tooltip-stats" className="text-blue-200 tabular-nums mt-0.5 font-medium">{t("mapStats",{count:hint.count,total:format.number(hint.count),share:t("percent",{value:format.number(total?Math.round(1000*hint.count/total)/10:0)})})}</div><div className="text-[10.5px] text-slate-400 mt-1">{t("mapToggleHint")}</div></>}
      </div>}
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
      {/* Подсказка прототипа справа от легенды; источники карты — обязательная атрибуция лицензий (ODbL, CC BY-IGO), строкой ниже. */}
      <span className="text-slate-400">{t("mapCompareHint")}</span>
      <small className="basis-full text-[10px] text-slate-400">{t("mapSourceLabel")}: <a className="underline map-source-link" href="https://data.humdata.org/dataset/cod-ab-kaz">UNHCR / HDX (CC BY-IGO)</a> · <a className="underline map-source-link" href="https://www.openstreetmap.org/copyright">© {t("mapOsm")} (ODbL)</a> · <a className="underline map-source-link" href="https://www.naturalearthdata.com/about/terms-of-use/">Natural Earth ({t("publicDomain")})</a></small>
    </div>
  );
}

export function RegionsList({ rows, selected, toggle, preview, collapsed = false }: Omit<MapProps, "mobile"> & {collapsed?:boolean}) {
  const format = useFormat();
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div id="region-bars-list" className="flex-1 space-y-1 overflow-y-auto max-h-[388px] pr-1 thin-scroll">
      {rows.map(({ code, label, count }, index) => {
        const active = selected.includes(code);
        return (
          <button key={code} type="button" hidden={collapsed && index>=5 && !active} data-bar-region={code} aria-pressed={active}
            className={`region-bar-row w-full text-left px-2 py-1.5 rounded-[7px] transition-all cursor-pointer flex items-center gap-2 ${active ? "bg-primary-soft ring-1 ring-primary-border" : "hover:bg-slate-50"}${selected.length && !active ? " opacity-45 hover:opacity-95" : ""}`}
            onClick={() => toggle(code)} onPointerEnter={() => preview?.(code)} onFocus={() => preview?.(code)}>
            <span className={`w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center shrink-0 transition-colors ${active ? "bg-primary border-primary text-white" : "border-slate-300 bg-white"}`}>
              {active && <Icon name="check" className="text-[10px]" />}
            </span>
            <span className={`region-bar-label w-[126px] text-xs truncate shrink-0 ${active ? "font-semibold text-primary" : "text-slate-700 font-medium"}`} title={label}>{label}</span>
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
