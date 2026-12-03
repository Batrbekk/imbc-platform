import { ProfileFieldRemark } from "./review-notes";
import { personnelCitizenShare, type PersonnelRead, type PersonnelWrite } from "@imbc/contracts";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useTranslations } from "use-intl";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { FormGrid, NumberInput } from "@/portal/ui/form-grid";
import { Textarea } from "@/components/ui/textarea";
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
    mobile = useSmallScreen();
  const counts = [value.managersCount, value.engineersCount, value.productionWorkersCount];
  const total = counts.every((count) => count !== null)
    ? counts.reduce<number>((sum, count) => sum + (count ?? 0), 0)
    : null;
  const citizenShare = personnelCitizenShare(total, value.citizenCount);
  const countField = (
    path: "managersCount" | "engineersCount" | "productionWorkersCount" | "nonresidentCount" | "citizenCount",
  ) => (
    <CountField
      key={path}
      path={path}
      value={value[path] ?? null}
      label={t(path)}
      hint={path === "nonresidentCount" ? t("subsetHint") : undefined}
      disabled={disabled}
      errors={errors}
      onChange={(count) => update((current) => ({ ...current, [path]: count }))}
    />
  );
  return (
    <div className="mfr-main mfr-staff-sections">
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{w("headcount")}</h3>
        </header>
        <div className="profile-card-body">
          {/* Компоновка форм (QA 02.12): три категории штата — в один ряд; ниже итог и число нерезидентов (MAN-18),
              затем граждане РК и их доля. На телефоне ряды складываются в одну колонку. P2-10: подпись поля
              нерезидентов не заменена на «не-граждане РК» — поле хранит резидентство, гражданство — citizenCount
              (docs/handoff/2026-11-29-personnel-citizenship.md); «Количество не-граждан РК» в режиме чтения
              считается как итог минус граждане. */}
          <FormGrid cols={3} className="form-grid--bottom">
            {(["productionWorkersCount", "engineersCount", "managersCount"] as const).map(countField)}
          </FormGrid>
          <FormGrid cols={3} className="form-grid--bottom">
            <div className="mfr-staff-metric">
              <label htmlFor={fieldId("totalHeadcount")}>{t("totalHeadcount")}</label>
              {mobile ? (
                <output id={fieldId("totalHeadcount")}>{total === null ? "—" : format.number(total)}</output>
              ) : (
                <Input
                  id={fieldId("totalHeadcount")}
                  readOnly
                  value={total === null ? "—" : format.number(total)}
                />
              )}
              <p className="text-xs text-muted-foreground">{t("totalHint")}</p>
            </div>
            {countField("nonresidentCount")}
          </FormGrid>
          <section className="mfr-staff-citizenship">
            <h4>{t("citizenship")}</h4>
            <FormGrid cols={3} className="form-grid--bottom">
              {countField("citizenCount")}
              <div className="mfr-staff-metric">
                <label htmlFor={fieldId("citizenSharePct")}>{t("citizenSharePct")}</label>
                <output id={fieldId("citizenSharePct")} aria-live="polite">
                  {citizenShare === null
                    ? "—"
                    : w("citizenCountSummary", {
                        percent: format.number(citizenShare),
                        count: format.number(value.citizenCount!),
                        total: format.number(total!),
                      })}
                </output>
              </div>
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
  onChange,
}: {
  path: string;
  label: string;
  hint?: string;
  value: number | null;
  disabled: boolean;
  errors: SectionFieldErrors;
  onChange: (value: number | null) => void;
}) {
  const fieldId = useProfileFieldId();
  const format = useFormat();
  const error = useFieldMessage(errors[path]),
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
      <FieldLabel htmlFor={fieldId(path)}>{label}</FieldLabel>
      {disabled ? (
        <Textarea id={fieldId(path)} rows={1} readOnly value={value === null ? "—" : format.number(value)} />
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
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${fieldId(path)}-error` : undefined}
        />
      )}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <ProfileFieldRemark path={path}/>{error && <FieldError id={`${fieldId(path)}-error`}>{error}</FieldError>}
    </Field>
  );
}
