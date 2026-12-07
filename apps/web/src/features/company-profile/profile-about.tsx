// «Сведения» (`profileOverview`): четыре карточки по verifiedSections и карточке компании (OPR-09, OPR-10, OPR-12, IMBC-22).
import type { CatalogPublicCompany, CompanyPage, Locale } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { DiligenceCard } from "@/features/portal-diligence/card";
import { FreshnessStatusBadge } from "@/features/catalogue/freshness-badge";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { GhostButton } from "@/portal/ui/button";
import { CopyValue, useCopyValue } from "@/portal/ui/copy-value";
import { Icon } from "@/portal/ui/icon";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import { ContactLink, Kv, KvNote, ProfileCard } from "./profile-card";
import { ClarifySection } from "./profile-header";
import { ProfileFile } from "./profile-documents";
import { usePrivateWork } from "./private-work-context";
import { useFileSize } from "./use-file-size";
import { fileUrl, joinParts, refLabel, type ProfileView } from "./profile-data";

/** Значение источника (`sourceText`): пустое — `null`, чтобы строка показала «—». */
const source = (value: string | null | undefined) => (value ? <span translate="no">{value}</span> : null);

export function ProfileAbout({ company, view, work, cooperation = true, assessment }: {
  work?: ReactNode;
  /** «Оценка IMBC» (B12): строка для сотрудников IMBC после обследования; у остальных ролей не передаётся. */
  assessment?: ReactNode;
  company: CompanyPage | CatalogPublicCompany;
  view: ProfileView;
  /** `false` — предпросмотр производителя: счётчика «N из 3» в его данных нет (вопрос в отчёте MFR-PREVIEW). */
  cooperation?: boolean;
}) {
  const t = useTranslations("portal.company");
  const catalogue = useTranslations("portal.catalogue");
  const old = useTranslations("company");
  const profile = useTranslations("profile");
  const ownWork = usePrivateWork()?.data;
  const brand=useTranslations("manufacturerProfileWorkspace");
  const survey = useTranslations("siteSurvey");
  const personnelText = useTranslations("profilePersonnel");
  const editor = useTranslations("profileEditor");
  const attachments = useTranslations("profileAttachments");
  const size = useFileSize();
  const locale = useLocale() as Locale;
  const format = useFormat();
  const portal = usePortalFormat();
  const copy = useCopyValue();
  const verified = view.verified;
  const main = verified?.main_information ?? null;
  const legal = main?.legalInformation ?? null;
  const count = (value: number | null | undefined) => (value === null || value === undefined ? "—" : format.number(value));

  const phone = main?.companyPhone ?? company.companyPhone;
  const email = main?.contactEmail ?? company.companyEmail;
  const personnel = verified?.personnel ?? null;
  const total = personnel?.totalHeadcount ?? company.headcountTotal;
  const registered = main ? main.registry.registered : company.unifiedRegister;
  const oked = legal ? joinParts(legal.oked.map((item) => joinParts([item.code, item.name], " ")), " · ") : null;
  const sites = main?.sites ?? [];
  const surveyReport = company.siteSurvey ?? null;
  const hasLegal = legal ? Boolean(legal.legalForm || oked || legal.directorFullName) : false;

  const breakdown = personnel
    ? [personnel.engineersCount, personnel.productionWorkersCount, personnel.managersCount, personnel.nonresidentCount,personnel.citizenCount].some(
        (value) => value != null,
      )
    : false;
  const staffNote = breakdown && personnel
    ? [
        <KvNote key="engineers">
          {t("staffBreakdown", { engineers: count(personnel.engineersCount), staff: count(personnel.productionWorkersCount) })}
        </KvNote>,
        personnel.managersCount !== null || personnel.nonresidentCount !== null || personnel.citizenCount!=null ? (
          <KvNote key="others">
            {[
              personnel.managersCount !== null ? `${personnelText("managersCount")}: ${count(personnel.managersCount)}` : null,
              personnel.citizenCount!=null ? `${personnelText("citizenCount")}: ${count(personnel.citizenCount)}` : null,
              personnel.citizenSharePct!=null ? `${personnelText("citizenSharePct")}: ${count(personnel.citizenSharePct)} %` : null,
              personnel.nonresidentCount !== null ? `${personnelText("nonresidentCount")}: ${count(personnel.nonresidentCount)}` : null,
            ]
              .filter(Boolean)
              .join(", ")}
          </KvNote>
        ) : null,
      ]
    : null;
  const staffShown = (total !== null && total !== undefined) || breakdown;
  // Коды ТН ВЭД компании, основной первым (Release 2: `company.tnved`).
  const tnved = company.mainTnved
    ? [company.mainTnved, ...company.tnvedCodes.filter((code) => code !== company.mainTnved)]
    : company.tnvedCodes;

  const companyBody: ReactNode = (
    <>
      {main?.logo&&fileUrl(main.logo)&&["image/png","image/jpeg"].includes(main.logo.mediaType??"")&&<Kv label={brand("logo")}><img className="mfr-logo" alt={brand("logo")} src={fileUrl(main.logo)!}/></Kv>}
      {main?.description&&<Kv label={brand("description")}><span translate="no" className="whitespace-pre-wrap break-words">{main.description}</span></Kv>}
      <Kv label={t("kv.legalName")}>
        {source(legal?.legalName ?? ("legalName" in company ? company.legalName : null) ?? company.nameRu)}
      </Kv>
      <Kv label={t("kv.englishName")}>
        {source(legal?.alternativeName ?? ("suppliedNameEn" in company ? company.suppliedNameEn : null) ?? company.nameEn)}
      </Kv>
      <Kv label={t("kv.bin")}>
        <CopyValue value={company.bin} copyLabel={catalogue("copyBin")} />
      </Kv>
      {!view.unpublished && "profileRegisteredAt" in company ? <Kv label={profile("registeredAt")}>{portal.date(company.profileRegisteredAt)}</Kv> : null}
      {legal ? (
        <>
          <Kv label={t("kv.leader")}>
            {source(legal.directorFullName)}
          </Kv>
          <Kv label={t("kv.registeredOn")}>{legal.stateRegisteredOn ? portal.date(legal.stateRegisteredOn) : null}</Kv>
          <Kv label={t("kv.activity")}>{oked}</Kv>
          <Kv label={t("kv.legalAddress")}>
            {source(legal.legalAddress)}
          </Kv>
          <Kv label={t("kv.productionSite")}>
            {sites.length
              ? sites.map((site) => (
                  <span key={site.identityId} className="block">
                    {joinParts(
                      [
                        refLabel(main?.regions.find((region) => region.id === site.regionId), locale) ?? site.regionCode,
                        site.city,
                        site.address,
                      ],
                      ", ",
                    )}
                  </span>
                ))
              : null}
          </Kv>
        </>
      ) : null}
      {main ? <Kv label={t("kv.website")}>{main.website ? <ContactLink value={main.website} kind="website" /> : null}</Kv> : null}
      <Kv label={t("kv.companyPhone")}>
        {phone ? (
          <span className="inline-flex items-center gap-1 tabular-nums">
            {phone}
            <GhostButton icon="copy" data-fa="copy" data-fv={phone} label={t("copyPhone")} onClick={() => void copy(phone)} />
          </span>
        ) : null}
      </Kv>
      <Kv label={t("kv.contactEmail")}>{email ? <ContactLink value={email} kind="email" /> : null}</Kv>
      {staffShown ? (
        <Kv label={t("kv.employees")}>
          {total === null || total === undefined ? null : personnel ? t("staffTotal", { count: format.number(total) }) : format.number(total)}
          {staffNote}
        </Kv>
      ) : null}
      <Kv label={t("kv.productGroups")}>
        {company.commodityGroups.length ? (
          <span className="inline-flex flex-wrap gap-1">
            {company.commodityGroups.map((group) => (
              <Badge key={group} label={catalogue("groupValue", { group })} tone="info" />
            ))}
          </span>
        ) : null}
      </Kv>
      {/* «Собственные площадки, шт.» прототипа — число производственных площадок основного раздела. */}
      {main ? <Kv label={t("kv.ownSites")}>{format.number(sites.length)}</Kv> : null}
      {verified ? <Kv label={old("tnved")}>{tnved.length ? tnved.join(", ") : null}</Kv> : null}
    </>
  );

  // Неопубликованный профиль (ответ Абая 13.11 №26): статус анкеты и даты; признаков публикации нет.
  const categoryBody: ReactNode = view.unpublished ? (
    <>
      <Kv label={profile("status")}>
        <Badge label={profile(`statusValue.${view.unpublished}`)} tone={view.unpublished === "returned" ? "warning" : "neutral"} />
        <KvNote>{old("notPublished")}</KvNote>
      </Kv>
      {"profileRegisteredAt" in company ? (
        <Kv label={profile("registeredAt")}>{portal.date(company.profileRegisteredAt)}</Kv>
      ) : null}
    </>
  ) : (
    <>
      <Kv label={t("kv.verified")}>
        <Badge label={t("verifiedImbc")} tone="success" />
        <KvNote>{portal.date(company.verifiedAt)}</KvNote>
      </Kv>
      <Kv label={t("kv.tier")}>
        <Badge label={catalogue(`tier.${company.tier}`)} tone="info" />
      </Kv>
      <Kv label={t("kv.survey")}>
        {surveyReport ? (
          <>
            <Badge label={catalogue("surveyed")} tone="success" />
            <KvNote>{survey("visitStartedOn")}: {portal.date(surveyReport.visitStartedOn)}</KvNote>
            <KvNote>
              {survey("visitEndedOn")}: {surveyReport.visitEndedOn === null ? survey("notProvided") : portal.date(surveyReport.visitEndedOn)}
            </KvNote>
            <KvNote>
              {survey("expiresOn")}: {surveyReport.expiresOn === null ? survey("noExpiry") : portal.date(surveyReport.expiresOn)}
            </KvNote>
          </>
        ) : company.siteSurveyed ? (
          t("kv.surveyDone")
        ) : (
          <span className="profile-unconfirmed">{t(company.siteSurveyRecorded === false ? "surveyNever" : "surveyUnconfirmed")}</span>
        )}
      </Kv>
      {assessment}
      {cooperation ? <Kv label={t("kv.largeOperators")}>{old("worksWithValue", { count: format.number(company.worksWithCount) })}</Kv> : null}
      {ownWork && <Kv label={catalogue("cooperation")}>{ownWork.cooperation === null ? null : t(ownWork.cooperation ? "kv.ownCooperation" : "kv.noOwnCooperation")}</Kv>}
      <Kv label={t("kv.profileUpdates")}>
        <FreshnessStatusBadge status={company.updateStatus} />
        <KvNote>{catalogue("updated", { date: portal.date(company.verifiedAt) })}</KvNote>
      </Kv>
    </>
  );

  const legalBody: ReactNode = legal ? (
    <>
      <Kv label={t("kv.legalForm")}>{legal.legalForm}</Kv>
      <Kv label={t("kv.oked")}>{oked}</Kv>
      <Kv label={t("kv.leader")}>{legal.directorFullName}</Kv>
      {legal.founders.length ? <Kv label={editor("founders")}>{legal.founders.join(" · ")}</Kv> : null}
      {hasLegal ? <p className="profile-card-footnote">{t("legalProfileSource")}</p> : null}
    </>
  ) : null;

  // Строки `registryBody` прототипа по позициям подтверждённой «Продукции» из e-Ondiris или с номером записи реестра: номера записей и коды без повторов.
  const registryLines = (verified?.products.lines ?? []).filter((line) => line.source === "e_ondiris" || !!line.unifiedRegisterRegistrationNumber);
  const distinct = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => !!value))];
  const recordNumbers = distinct(registryLines.map((line) => line.unifiedRegisterRegistrationNumber));
  const registryTnved = distinct(registryLines.map((line) => line.tnVedCode));
  const registryKpved = distinct(registryLines.flatMap((line) => line.kpved.map((item) => item.code)));
  const registryBody: ReactNode = (
    <>
      {registered ? <Kv label={t("kv.registrySource")}>{t("kv.registrySourceValue")}</Kv> : null}
      {recordNumbers.length ? <Kv label={t("kv.recordNumber")}><span translate="no">{recordNumbers.join(", ")}</span></Kv> : null}
      {main ? <Kv label={t("kv.includedOn")}>{main.registry.firstInclusionOn ? portal.date(main.registry.firstInclusionOn) : null}</Kv> : null}
      <Kv label={t("kv.recordStatus")}>
        {registered === null ? null : (
          <Badge label={registered ? catalogue("unifiedIn") : catalogue("unifiedNo")} tone={registered ? "success" : "neutral"} />
        )}
      </Kv>
      {registryTnved.length || registryKpved.length ? (
        <Kv label={t("kv.codes")}>
          {registryTnved.length ? <span className="block">{t("kv.tnvedLine", { code: registryTnved.join(", ") })}</span> : null}
          {registryKpved.length ? <KvNote>{t("kv.kpvedLine", { code: registryKpved.join(", ") })}</KvNote> : null}
        </Kv>
      ) : null}
      {registered ? (
        <Kv label={t("kv.binStatus")}>
          <CopyValue value={company.bin} copyLabel={catalogue("copyBin")} />
          <KvNote>{t("kv.recordConfirmed")}</KvNote>
        </Kv>
      ) : null}
      {verified?.products.extract ? (
        <div className="profile-doc-row">
          <span className="inline-flex items-center gap-2 min-w-0">
            <Icon name="file-pdf" />
            <span>
              {verified.products.extract.originalName ?? attachments("unnamed")}
              <KvNote>{size(verified.products.extract)}</KvNote>
            </span>
          </span>
          <ProfileFile file={verified.products.extract} name={t("registryExtract")} />
        </div>
      ) : null}
    </>
  );

  return (
    <div className="profile-info-grid">
      <ProfileCard title={t("card.company")} action={<ClarifySection profileId={company.profileId} section="about" />}>
        {companyBody}
      </ProfileCard>
      <div className="profile-column">
        <ProfileCard title={t("card.category")}>{categoryBody}</ProfileCard>
        <DiligenceCard profileId={company.profileId} companyName={view.name} bin={company.bin} />
        <ProfileCard title={t("card.eondiris")}>{registryBody}</ProfileCard>
      </div>
      {work || legalBody ? (
        <div className="profile-column">{work}{legalBody ? <ProfileCard title={t("card.legal")}>{legalBody}</ProfileCard> : null}</div>
      ) : null}
    </div>
  );
}
