import { portalDiligencePublicationSchema, type PortalDiligencePublication } from "@imbc/contracts";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { Field, inputClass } from "@/portal/ui/field";
import { Panel } from "@/portal/ui/panel";
import type { Client } from "./client";
import { useWrite } from "./write";

type DraftYear = { key: string; year: string; tax: string; payroll: string; total: string };
export function PublishPanel({
  client,
  profile,
  version,
  close,
  saved,
}: {
  client: Client;
  profile: string;
  version: string;
  close: () => void;
  saved: () => void;
}) {
  const t = useTranslations("portalDiligence"),
    [regime, setRegime] = useState(""),
    [years, setYears] = useState<DraftYear[]>([]),
    [count, setCount] = useState(""),
    [total, setTotal] = useState(""),
    [invalid, setInvalid] = useState(false);
  const write = useWrite((data: PortalDiligencePublication, key) => client.publish(profile, data, key), saved),
    locked = write.saving || write.locked;
  function submit() {
    const candidate = {
      taxRegime: regime.trim() || undefined,
      taxPayments: years.length
        ? years.map(({ year, tax, payroll, total }) => ({
            year: Number(year),
            tax: tax.trim() || undefined,
            payroll: payroll.trim() || undefined,
            total: total.trim() || undefined,
          }))
        : undefined,
      contracts:
        count.trim() || total.trim()
          ? { count: count.trim() || undefined, total: total.trim() || undefined }
          : undefined,
    };
    const parsed = portalDiligencePublicationSchema.safeParse({
      expectedSourceVersion: version,
      ...(Object.values(candidate).some((x) => x !== undefined) ? { manual: candidate } : {}),
    });
    setInvalid(!parsed.success);
    if (parsed.success) void write.submit(parsed.data);
  }
  const input = (
    id: string,
    label: string,
    value: string,
    set: (v: string) => void,
    mode?: "numeric" | "decimal",
    max = 56,
  ) => (
    <Field id={id} label={label}>
      <input
        id={id}
        className={inputClass}
        value={value}
        inputMode={mode}
        maxLength={max}
        disabled={locked}
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );
  return (
    <Panel
      open
      profile
      kind="diligence-publication"
      title={t("publish")}
      icon="file-text"
      onClose={close}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" />
          <Button label={t("publish")} primary type="submit" form="dd-publish" disabled={write.saving} />
        </>
      }
    >
      <form
        id="dd-publish"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="adata-note">{t("publishHelp")}</p>
        {input("dd-regime", t("report.taxRegime"), regime, setRegime, undefined, 240)}
        <fieldset className="space-y-3">
          <legend>{t("report.tabTaxes")}</legend>
          {years.map((row, i) => (
            <div key={row.key} className="space-y-2">
              {(["year", "tax", "payroll", "total"] as const).map((k) => (
                <div key={k}>
                  {input(
                    "dd-" + i + k,
                    t("report." + (k === "tax" ? "taxes" : k)),
                    row[k],
                    (v) => setYears((old) => old.map((x) => (x.key === row.key ? { ...x, [k]: v } : x))),
                    k === "year" ? "numeric" : "decimal",
                    k === "year" ? 4 : 56,
                  )}
                </div>
              ))}
              <Button
                small
                label={t("removeYear")}
                disabled={locked}
                onClick={() => setYears((old) => old.filter((x) => x.key !== row.key))}
              />
            </div>
          ))}
          <Button
            small
            icon="plus"
            label={t("addYear")}
            disabled={locked || years.length >= 100}
            onClick={() =>
              setYears((old) => [...old, { key: crypto.randomUUID(), year: "", tax: "", payroll: "", total: "" }])
            }
          />
        </fieldset>
        <fieldset className="space-y-2">
          <legend>{t("report.tabContracts")}</legend>
          {input("dd-contract-count", t("report.count"), count, setCount, "numeric")}
          {input("dd-contract-total", t("report.allStatusesTotal"), total, setTotal, "decimal")}
        </fieldset>
        {invalid || write.error ? <p role="alert">{t(invalid ? "invalid" : write.error!)}</p> : null}
      </form>
    </Panel>
  );
}
