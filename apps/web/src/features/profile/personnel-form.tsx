import { RequiredMark } from "@/portal/ui/field";
import { ProfileFieldRemark } from "./review-notes";
import { personnelCitizenShare, type PersonnelRead, type PersonnelWrite } from "@imbc/contracts";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { FormGrid, FormGridFieldFoot, NumberInput } from "@/portal/ui/form-grid";
import { useFormat } from "@/i18n/format";
import { ProfileAttachments } from "./attachments";
import { ProfileOrgChartSample } from "./org-chart-sample";
import { useProfileFieldId, useFieldMessage } from "./form-data";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

export function PersonnelForm({
  value,
  source,
  onChange,
  disabled,
  errors,
}: {
  value: PersonnelWrite;
  source: PersonnelRead;
  onChange: (value: PersonnelWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
}) {
  const update = useProfileChange(value, onChange);
  const fieldId = useProfileFieldId();
  const t = useTranslations("profilePersonnel");
  const format = useFormat();
  const w = useTranslations("manufacturerProfileWorkspace"),
    v = useTranslations("profileView");
  const counts = [value.managersCount, value.engineersCount, value.productionWorkersCount];
  const total = counts.every((count) => count !== null)
    ? counts.reduce<number>((sum, count) => sum + (count ?? 0), 0)
    : null;
  const citizenShare = personnelCitizenShare(total, value.citizenCount);
  // MFR-01 / P2-10 (wave 2, 04.12.2026): как в эталоне (`manufacturer-profile.js` staffFields: три категории и
  // `nonResidents` с подписью «Количество не-граждан РК»), производитель вводит число не-граждан РК. В базе по-прежнему
  // хранится число граждан (`citizen_count`, 0086): форма показывает итог − граждане и пишет граждане = итог − не-граждане.
  // Пока одна из категорий не заполнена, введённое число держится в форме и записывается, как только итог известен.
  // P1-№6 (пакет №1 дизайнера, 06.12.2026): поле «Из них нерезиденты» убрано — одно поле не-граждан (MAN-18). Число
  // нерезидентов форма не отправляет, сервер хранит прежнее значение (`preserveOmitted`).
  const [typedNonCitizens, setTypedNonCitizens] = useState<number | null>(null);
  const nonCitizens =
    total !== null ? (value.citizenCount == null ? null : total - value.citizenCount) : typedNonCitizens;
  const nonCitizensOver = nonCitizens !== null && total !== null && nonCitizens > total;
  const countOf = (next: PersonnelWrite) => {
    const parts = [next.managersCount, next.engineersCount, next.productionWorkersCount];
    return parts.every((count) => count !== null) ? parts.reduce<number>((sum, count) => sum + (count ?? 0), 0) : null;
  };
  const setCategory = (path: "managersCount" | "engineersCount" | "productionWorkersCount", count: number | null) => {
    const kept = nonCitizens;
    update((current) => {
      const next = { ...current, [path]: count };
      const nextTotal = countOf(next);
      // Число не-граждан — введённый факт: при смене категорий пересчитывается число граждан.
      if (nextTotal !== null && kept !== null) next.citizenCount = nextTotal - kept;
      return next;
    });
    if (countOf({ ...value, [path]: count }) === null) setTypedNonCitizens(kept);
  };
  const setNonCitizens = (count: number | null) => {
    setTypedNonCitizens(count);
    // Не-граждан больше итога — граждане уходят ниже нуля: форма показывает ошибку под полем, сервер отклоняет запись
    // кодом `noncitizen_exceeds_total`. Равенство допустимо (граждан 0).
    if (total !== null || count === null) update((current) => ({ ...current, citizenCount: count === null ? null : total! - count }));
  };
  const countField = (path: "managersCount" | "engineersCount" | "productionWorkersCount") => (
    <CountField
      key={path}
      path={path}
      value={value[path] ?? null}
      label={t(path)}
      disabled={disabled}
      errors={errors}
      required
      onChange={(count) => setCategory(path, count)}
    />
  );
  // PP:479 `staffBody`: итог и доля граждан — плашки `.mfr-staff-metric` (крупное число), не поля ввода.
  const metric = (id: string, label: string, text: string) => (
    <div className="mfr-staff-metric">
      <span>{label}</span>
      <output id={fieldId(id)} aria-label={label} aria-live="polite">
        {text}
      </output>
    </div>
  );
  return (
    <div className="mfr-main mfr-staff-sections">
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{w("headcount")}</h3>
        </header>
        <div className="profile-card-body">
          {/* PP:479 (живая сверка 07.12.2026, п. 5): сетка в две колонки, как у прототипа и нашего просмотра раздела —
              производственный, ИТР, административно-управленческий персонал и плашка «Всего сотрудников»; ниже
              блок «Иностранные специалисты (не граждане РК)»: поле не-граждан и плашка «Доля граждан РК». Поля ряда
              выровнены по нижнему краю (`.mfr-staff-grid { align-items: end }`). */}
          <FormGrid cols={2} className="form-grid--bottom">
            {(["productionWorkersCount", "engineersCount", "managersCount"] as const).map(countField)}
            {metric("totalHeadcount", t("totalHeadcount"), total === null ? "—" : format.number(total))}
          </FormGrid>
          <section className="mfr-staff-citizenship">
            <h4>{v("foreignStaff")}</h4>
            <FormGrid cols={2} className="form-grid--bottom">
              <CountField
                path="citizenCount"
                value={nonCitizens}
                label={t("nonCitizenCount")}
                disabled={disabled}
                errors={errors}
                message={nonCitizensOver ? "noncitizen_exceeds_total" : undefined}
                onChange={setNonCitizens}
              />
              {metric(
                "citizenSharePct",
                t("citizenSharePct"),
                citizenShare === null || nonCitizensOver
                  ? "—"
                  : w("citizenCountSummary", {
                      percent: format.number(citizenShare),
                      count: format.number(value.citizenCount!),
                      total: format.number(total!),
                    }),
              )}
            </FormGrid>
          </section>
        </div>
      </section>
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{w("staffDocs")}</h3>
        </header>
        <div className="profile-card-body mfr-staff-docs">
          <ProfileOrgChartSample />
          <ProfileAttachments
            target={{ kind: "personnel", purpose: "organisation_chart" }}
            staff
            // PP:497: одна оргструктура — «Заменить» в её строке, «Загрузить оргструктуру» только пока её нет.
            maxFiles={1}
            uploadLabel={t("addChart")}
            path="organisationChartIds"
            label={t("organisationCharts")}
            ids={value.organisationChartIds}
            files={source.organisationCharts}
            disabled={disabled}
            errors={errors}
            onChange={(organisationChartIds) => update((current) => ({ ...current, organisationChartIds }))}
          />
          <ProfileAttachments
            target={{ kind: "personnel", purpose: "cv" }}
            staff
            uploadLabel={t("addCv")}
            path="cvFileIds"
            label={t("cvs")}
            ids={value.cvFileIds}
            files={source.cvs}
            disabled={disabled}
            errors={errors}
            onChange={(cvFileIds) => update((current) => ({ ...current, cvFileIds }))}
          />
        </div>
      </section>
    </div>
  );
}
function CountField({
  path,
  label,
  hint,
  value,
  disabled,
  errors,
  message,
  onChange,
  required = false,
}: {
  /** SYS-06: три категории численности обязательны (`staffFields`, PP:61). */
  required?: boolean;
  path: string;
  label: string;
  hint?: string;
  /** A client-side check (MFR-01: non-citizens over the total) shown before the server's own field error. */
  message?: string;
  value: number | null;
  disabled: boolean;
  errors: SectionFieldErrors;
  onChange: (value: number | null) => void;
}) {
  const fieldId = useProfileFieldId();
  const format = useFormat();
  const error = useFieldMessage(message ?? errors[path]),
    mobile = useSmallScreen();
  if (mobile && disabled)
    return (
      <div className="mfr-read-value">
        <label htmlFor={fieldId(path)}>{label}</label>
        <output id={fieldId(path)} className="block">
          {value === null ? "—" : format.number(value)}
        </output>
        <ProfileFieldRemark path={path}/>{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    );
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={fieldId(path)}>
        {label}
        {required && !disabled && <RequiredMark />}
      </FieldLabel>
      {disabled ? (
        // MFR-01: a read-only count keeps the geometry of the editable number fields in the same row.
        <Input id={fieldId(path)} readOnly className="tabular-nums" value={value === null ? "—" : format.number(value)} />
      ) : (
        <NumberInput
          id={fieldId(path)}
          type="number"
          min={0}
          max={2_147_483_647}
          step={1}
          inputMode="numeric"
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))}
          aria-required={required || undefined}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${fieldId(path)}-error` : undefined}
        />
      )}
      <FormGridFieldFoot>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        <ProfileFieldRemark path={path}/>{error && <FieldError id={`${fieldId(path)}-error`}>{error}</FieldError>}
      </FormGridFieldFoot>
    </Field>
  );
}
