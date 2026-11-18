import {
  can, catalogDownloadContext, catalogInternalCompanySchema,
  catalogObserverCompanySchema, catalogPublicCompanySchema, companyPageSchema, PROFILE_STATUSES,
  type CatalogInternalCompany, type CatalogPublicCompany, type CompanyPage as Company,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { OperatorTier3Products } from "@/features/agar-cdp/public";
import { CatalogDownloadAction } from "@/features/catalog-downloads/actions";
import { CatalogCompanySections } from "@/features/catalog-downloads/company-sections";
import { readCatalog, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { SurveyCompanyReport } from "@/features/site-survey/company-report";
import { ApiError } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";

/**
 * Страница компании из каталога, только для чтения (OPR-09, OPR-10, OPR-11). Данные — строка проекции
 * видимых профилей; права решает сервер, интерфейс только прячет focal point без `focal_point.read`
 * (GEN-08, GEN-13). «Назад к каталогу» возвращает фильтры, с которыми открыли страницу.
 */
export function CompanyPage() {
  const t = useTranslations("company");
  const nav = useTranslations("nav");
  const common = useTranslations("common");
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

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <PageTitle title={company ? names(company, locale)[0] : internal ? internalName(internal) ?? t("title") : t("title")} />
      <div className="flex flex-wrap items-start gap-2">
        <Link className={cn(buttonVariants({ variant: "ghost", size: "sm" }))} to={back}>
          <ArrowLeftIcon />
          {t("back")}
        </Link>
        {company && !internal && (
          <CatalogDownloadAction kind="company" me={session} target={profileId} ready
            onCardUnavailable={() => void client.resetQueries({ queryKey: cardKey, exact: true })} />
        )}
      </div>

      {company ? (
        <CompanyView company={company} />
      ) : internal ? (
        <InternalCompanyOverview company={internal} />
      ) : notFound ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyDescription>{t("notFound")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Link className={cn(buttonVariants({ variant: "outline" }))} to="/catalog">
              {nav("catalog")}
            </Link>
          </EmptyContent>
        </Empty>
      ) : halted || result.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{t("loadError")}</AlertDescription>
          <div className="mt-2">
            <Button size="sm" variant="outline" onClick={() => void (halted ? me.refetch() : result.refetch())}>
              {common("retry")}
            </Button>
          </div>
        </Alert>
      ) : (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-9 w-2/3" />
          <div className="grid gap-4 md:grid-cols-2">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-48" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Название на языке интерфейса и второе: en — nameEn, kk и ru — nameRu. */
function names(company: Company, locale: string): [string, string] {
  return locale === "en" ? [company.nameEn, company.nameRu] : [company.nameRu, company.nameEn];
}

function internalName(company: CatalogInternalCompany) {
  return company.selectedSections.find(section => section.kind === "main_information")?.data?.legalInformation.legalName;
}

function InternalCompanyOverview({ company }: { company: CatalogInternalCompany }) {
  const t = useTranslations("company");
  const profile = useTranslations("profile");
  const records = useTranslations("imbcRecords");
  const catalog = useTranslations("catalogCompany");
  const format = useFormat();
  const status = PROFILE_STATUSES.find(value => value === company.profileStatus);
  return <div className="space-y-3">
    <h1 className="text-2xl font-semibold">{internalName(company) ?? t("title")}</h1>
    <p className="text-sm text-muted-foreground">{catalog("noPublishedCard")}</p>
    <dl className="grid gap-3 text-sm">
      <Field label={t("bin")}>{company.bin}</Field>
      <Field label={profile("status")}>{status ? profile(`statusValue.${status}`) : "—"}</Field>
      <Field label={profile("registeredAt")}>{format.date(company.profileRegisteredAt)}</Field>
      <Field label={t("verifiedAt")}>{format.date(company.verifiedAt)}</Field>
    </dl>
    <Link className={cn(buttonVariants({ variant: "outline" }))}
      to={`/imbc/profiles/${company.profileId}/records`} state={{ from: `/companies/${company.profileId}` }}>
      {records("open")}
    </Link>
  </div>;
}

function CompanyView({ company }: { company: Company | CatalogPublicCompany }) {
  const t = useTranslations("company");
  const [name, otherName] = names(company, useLocale());
  const catalog = useTranslations("catalog");
  const common = useTranslations("common");
  const format = useFormat();
  const role = useMe().data?.user.role;
  const verified = "verifiedSections" in company ? company : null;
  const profile = useTranslations("profile");
  const card = useTranslations("catalogCompany");
  const diligence = useTranslations("diligence");
  const survey = useTranslations("siteSurvey");
  const records = useTranslations("imbcRecords");
  const operatorNotes = useTranslations("operatorNotes");
  const operatorVisits = useTranslations("operatorVisits"), operatorCooperation = useTranslations("operatorCooperation"), requests = useTranslations("operatorRequests");
  const notesOrigin = useLocation();
  const agar = useTranslations("agarCdp");
  const showDiligence = role !== undefined && ["expert", "director"].includes(role) && can(role, "imbc_records.read") !== null;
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
      {role !== undefined && ["operator", "expert", "director"].includes(role) && can(role, "operator_notes.read") !== null && (
        <Link className={cn(buttonVariants({ variant: "outline" }), "w-fit")} to={`/companies/${company.profileId}/operator-notes`} state={{from: `/companies/${company.profileId}`, companyFrom: notesOrigin.state?.from}}>
          {operatorNotes("title")}
        </Link>
      )}
      {role === "operator" && can(role,"operator_request.send") !== null && <Link className={cn(buttonVariants({variant:"outline"}),"w-fit")} to={`/operator/requests/manufacturer?profile=${company.profileId}`} state={{from:`/companies/${company.profileId}`}}>{requests("titleManufacturer")}</Link>}
      {role === "operator" && can(role,"imbc_request.send") !== null && <Link className={cn(buttonVariants({variant:"outline"}),"w-fit")} to={`/operator/requests?profile=${company.profileId}`} state={{from:`/companies/${company.profileId}`}}>{requests("titleImbc")}</Link>}
      {role === "operator" && can(role, "operator_marks.write") !== null && <Link className={cn(buttonVariants({variant:"outline"}),"w-fit")} to={`/companies/${company.profileId}/operator-cooperation`} state={{from:`/companies/${company.profileId}`}}>{operatorCooperation("title")}</Link>}
      {showDiligence && can(role, "works_with.read_who") !== null && <Link className={cn(buttonVariants({variant:"outline"}),"w-fit")} to={`/imbc/profiles/${company.profileId}/operator-cooperation`} state={{from:`/companies/${company.profileId}`}}>{operatorCooperation("title")}</Link>}
      {role === "operator" && can(role, "operator_marks.write") !== null && <Link className={cn(buttonVariants({variant:"outline"}),"w-fit")} to={`/companies/${company.profileId}/operator-visits`} state={{from:`/companies/${company.profileId}`}}>{operatorVisits("title")}</Link>}
      {showDiligence && <Link className={cn(buttonVariants({variant:"outline"}),"w-fit")} to={`/imbc/profiles/${company.profileId}/operator-visits`} state={{from:`/companies/${company.profileId}`}}>{operatorVisits("title")}</Link>}
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{name}</h1>
        <p className="text-sm text-muted-foreground">{otherName}</p>
        <div className="flex flex-wrap items-center gap-2">
          {/* Тир виден и наблюдателю (IMBC-22). */}
          <Badge variant="secondary">{catalog(`tierValue.${company.tier}`)}</Badge>
          <Badge variant={company.updateStatus === "active" ? "default" : "outline"}>
            {catalog(`status.${company.updateStatus}`)}
          </Badge>
          {/* Показаны последние проверенные значения (OPR-11). */}
          {company.pendingChanges && <Badge variant="outline">{t("pending")}</Badge>}
        </div>
        {showDiligence && <div><Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          to={`/imbc/profiles/${company.profileId}/due-diligence`} state={{ from: `/companies/${company.profileId}` }}>{diligence("open")}</Link></div>}
        {showDiligence && <div><Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          to={`/imbc/profiles/${company.profileId}/site-surveys`} state={{ from: `/companies/${company.profileId}` }}>{survey("openSurveys")}</Link></div>}
        {showDiligence && <div><Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          to={`/imbc/profiles/${company.profileId}/records`} state={{ from: `/companies/${company.profileId}` }}>{records("open")}</Link></div>}
      </div>

      {showDiligence && <Link className={cn(buttonVariants({variant:"outline",size:"sm"}),"w-fit")} to={`/imbc/profiles/${company.profileId}/agar-cdp`} state={{from:`/companies/${company.profileId}`}}>{agar("open")}</Link>}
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
