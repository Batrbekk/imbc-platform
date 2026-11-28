import {
  can, catalogDownloadContext, catalogInternalCompanySchema,
  catalogObserverCompanySchema, catalogPublicCompanySchema, companyPageSchema,
  type CatalogPublicCompany, type CompanyPage as Company,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLocation, useParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { OperatorTier3Products } from "@/features/agar-cdp/public";
import { CatalogCompanySections } from "@/features/catalog-downloads/company-sections";
import { readCatalog, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { companyNames, internalProfileName } from "@/features/company-profile/profile-data";
import { ProfileError, ProfileLoading, ProfileNotFound, ProfilePage } from "@/features/company-profile/profile-page";
import { SurveyCompanyReport } from "@/features/site-survey/company-report";
import { ApiError } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";

/**
 * Страница компании из каталога, только для чтения (OPR-09, OPR-10, OPR-11). Данные — строка проекции
 * видимых профилей; права решает сервер, интерфейс только прячет focal point без `focal_point.read`
 * (GEN-08, GEN-13). Ссылка «Производители» в крошках возвращает фильтры, с которыми открыли страницу. Вывод — рамка профиля
 * (`features/company-profile`, OP-03); чтение и права остаются здесь.
 */
export function CompanyPage() {
  const t = useTranslations("company");
  const locale = useLocale();
  const { profileId = "" } = useParams();
  const client = useQueryClient();
  const me = useMe({ revalidateSensitiveView: true });
  const invalidated = useCatalogSessionInvalidated(client);
  const halted = invalidated && me.isSuccess && me.fetchStatus === "idle";
  const session = me.isSuccess && me.fetchStatus === "idle" && !invalidated ? me.data : undefined;
  const role = session?.user.role;
  const identity = session?.gates.mfa && session.gates.responsibility && !session.gates.initialNdaRequired &&
    role && can(role, "catalog.search") &&
    session.user.organizationType === (role === "operator" || role === "observer" ? role : "imbc")
    ? catalogDownloadContext(session.user) : null;
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  const { state } = useLocation();
  const from: unknown = (state as { from?: unknown } | null)?.from;
  const back = `/catalog${typeof from === "string" && from.startsWith("?") ? from : ""}`;

  const cardKey = ["company", profileId, identity, proof] as const;
  const result = useQuery({
    queryKey: cardKey,
    enabled: identity !== null,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (identity === null) throw new DOMException("Catalog session is not current", "AbortError");
      const data = await readCatalog<unknown>(client, { identity, proof }, `/v1/catalog/companies/${encodeURIComponent(profileId)}`, signal);
      const card = !data || typeof data !== "object" || !("contractVersion" in data)
        ? companyPageSchema.parse(data)
        : role === "observer" ? catalogObserverCompanySchema.parse(data)
        : role === "operator" ? catalogPublicCompanySchema.parse(data)
        : catalogInternalCompanySchema.parse(data);
      const expected = profileId.toLowerCase();
      if (card.profileId.toLowerCase() !== expected ||
          ("published" in card && card.published && card.published.profileId.toLowerCase() !== expected))
        throw new ApiError(404, "not_found", "Company does not match the requested profile");
      return card;
    },
  });
  const read = identity !== null && result.isSuccess && result.fetchStatus === "idle" ? result.data : undefined;
  const internal = read && "view" in read && read.view === "internal" ? read : undefined;
  const company = read && "view" in read && read.view === "internal" ? read.published : read;
  // 400 — id в адресе не uuid: для пользователя это тоже «не найдено», повтор не поможет.
  const notFound = (session !== undefined && identity === null) ||
    (result.error instanceof ApiError && (result.error.status === 404 || result.error.status === 400));

  const onCardUnavailable = () => void client.resetQueries({ queryKey: cardKey, exact: true });
  // Без обёртки: `section[data-screen="OP-03"]` — прямой потомок `#view-final`, как в прототипе (во всю ширину содержимого).
  return (
    <>
      <PageTitle title={company ? companyNames(company, locale)[0] : internal ? internalProfileName(internal) ?? t("title") : t("title")} />
      {company || internal ? (
        <ProfilePage company={company ?? undefined} internal={internal} session={session} back={back} onCardUnavailable={onCardUnavailable}>
          {company ? <CompanyView company={company} /> : null}
        </ProfilePage>
      ) : notFound ? (
        <ProfileNotFound />
      ) : halted || result.isError ? (
        <ProfileError onRetry={() => void (halted ? me.refetch() : result.refetch())} />
      ) : (
        <ProfileLoading />
      )}
    </>
  );
}

/**
 * Временно, до задачи 8: прежний вывод карточки внутри раздела «Сведения» — все факты остаются на экране.
 * Название, плашки, ссылки на страницы и PDF перенесены в рамку профиля.
 */
function CompanyView({ company }: { company: Company | CatalogPublicCompany }) {
  const t = useTranslations("company");
  const otherName = companyNames(company, useLocale())[1];
  const catalog = useTranslations("catalog");
  const common = useTranslations("common");
  const format = useFormat();
  const role = useMe().data?.user.role;
  const verified = "verifiedSections" in company ? company : null;
  const profile = useTranslations("profile");
  const card = useTranslations("catalogCompany");
  const yesNo = (value: boolean) => (value ? common("yes") : common("no"));
  const orNone = (value: string | null) => value ?? t("notProvided");
  // Основной код ТН ВЭД — первым.
  const tnved = company.mainTnved
    ? [company.mainTnved, ...company.tnvedCodes.filter((code) => code !== company.mainTnved)]
    : company.tnvedCodes;
  // Наблюдатель не получает ключа focalPoint (GEN-13); строку прячет и матрица прав.
  const showFocalPoint = role !== undefined && can(role, "focal_point.read") !== null && "focalPoint" in company;

  return (
    <>
      <p className="text-sm text-muted-foreground">{otherName}</p>
      <OperatorTier3Products value={role && can(role, "tier.read_products", "a_register") ? company.tier3Products : undefined}/>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("details")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm">
              <Field label={t("bin")}>
                <span className="font-mono">{company.bin}</span>
              </Field>
              <Field label={t("region")}>{company.region}</Field>
              <Field label={t("headcount")}>
                {company.headcountTotal === null ? t("notProvided") : format.number(company.headcountTotal)}
              </Field>
              <Field label={t("groups")}>
                <span className="flex flex-wrap gap-1">
                  {company.commodityGroups.map((group) => (
                    <Badge key={group} variant="secondary">
                      {catalog("groupValue", { group })}
                    </Badge>
                  ))}
                </span>
              </Field>
              <Field label={t("tnved")}>{tnved.join(", ") || t("notProvided")}</Field>
              <Field label={t("unifiedRegister")}>{yesNo(company.unifiedRegister)}</Field>
              <Field label={t("verifiedAt")}>{format.date(company.verifiedAt)}</Field>
              {verified && <Field label={profile("registeredAt")}>{format.date(verified.profileRegisteredAt)}</Field>}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("certificates")}</CardTitle>
          </CardHeader>
          <CardContent>
            {company.certificates.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noCertificates")}</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("certType")}</TableHead>
                    <TableHead>{t("validUntil")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {company.certificates.map((certificate) => (
                    <TableRow key={certificate.type}>
                      <TableCell>{certificate.type}</TableCell>
                      <TableCell>{format.date(certificate.validUntil)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("imbc")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm">
              <Field label={t("siteSurveyed")}>{yesNo(company.siteSurveyed)}</Field>
              {/* Сколько из трёх крупных операторов, без названий (OPR-10, OPR-12). */}
              <Field label={t("worksWith")}>
                {t("worksWithValue", { count: format.number(company.worksWithCount) })}
              </Field>
              {company.diligence && <>
                <Field label={card("lastDiligence")}>{format.date(company.diligence.checkedOn)}</Field>
                <Field label={card("enhancedDiligence")}>{yesNo(company.diligence.enhancedDone)}</Field>
              </>}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("contacts")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm">
              <Field label={t("companyPhone")}>{orNone(company.companyPhone)}</Field>
              <Field label={t("companyEmail")}>{orNone(company.companyEmail)}</Field>
              {showFocalPoint && (
                <Field label={t("focalPoint")}>
                  {company.focalPoint ? (
                    <span className="flex flex-col">
                      <span className="font-medium">{company.focalPoint.fullName}</span>
                      <span className="text-muted-foreground">{company.focalPoint.position}</span>
                      <span>{company.focalPoint.email}</span>
                      <span>{company.focalPoint.phone}</span>
                    </span>
                  ) : (
                    t("notProvided")
                  )}
                </Field>
              )}
            </dl>
          </CardContent>
        </Card>
      </div>
      {role !== undefined && can(role, "catalog.search") !== null && <SurveyCompanyReport current={company.siteSurvey ?? null} />}
      {verified && <CatalogCompanySections sections={verified.verifiedSections} />}
    </>
  );
}

/** Строка «подпись — значение» карточки. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
