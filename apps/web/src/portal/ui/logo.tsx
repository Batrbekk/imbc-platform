import { useState } from "react";

import { initials } from "./format";

/** `F.logo`: логотип компании; поверх инициалов — картинка, если она есть и загрузилась. */
export function CompanyLogo({ name, logoPath, large = false }: { name?: string | null; logoPath?: string | null; large?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const label = name || "";
  const path = logoPath || "";
  return (
    <span
      className={`relative ${large ? "w-16 h-16 text-lg" : "w-8 h-8 text-[11px]"} rounded-[8px] border border-slate-200 bg-white text-slate-700 font-semibold flex items-center justify-center shrink-0 overflow-hidden`}
      aria-label={label}
    >
      <span aria-hidden="true">{initials(label) || "—"}</span>
      {path && failed !== path ? (
        <img
          className="absolute inset-0 w-full h-full object-contain bg-white"
          src={path}
          alt={label}
          onError={() => setFailed(path)}
        />
      ) : null}
    </span>
  );
}
