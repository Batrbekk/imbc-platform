import { catalogCompanyNames, knownLegalForm, legalFormFields } from './catalog-company-name.js';
import {
  CATALOG_REGION_UNSPECIFIED, ST_KZ_CODES, isStKzCertificate, directorSummarySchema, type CatalogFilter, type CatalogProductMatch, type CatalogProfileStatus,
  type CatalogPage,
  type CompanyCardData,
  type CompanyPage,
  companyCardDataSchema,
  type Dashboard,
  type CatalogOverview,
  type CatalogCommodityTypes,
  catalogCommodityTypesSchema,
  type Locale,
  catalogOverviewSchema,
  dashboardSchema,
  normalizeCompanyName,
  type Role,
  type Scope,
  type InternalCatalogPage, type CatalogInternalCompany, type CatalogPublicCompany,
  catalogInternalCompanySchema, catalogPublicCompanySchema, catalogObserverCompanySchema, SECTION_KINDS, type SectionKind,
  internalCatalogPageSchema,catalogPublicPageSchema,catalogProductSummarySchema,type CatalogProductSummary,catalogProductsSchema,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, arrayOverlaps, asc, desc, eq, gte, inArray, lte, type SQL, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { ProblemException } from '../../common/problem.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { DB, type Database } from '../../database/database.module.js';
import { catalogVisible } from '../../database/schema/index.js';
import { VALKEY } from '../../infra/infra.module.js';
import { siteSurveyedPredicate } from '../site-survey/survey-state.js';
import { effectiveTier, effectiveTierSql, selectedTierSql } from '../profiles/profile-tier.js';
import { ContactsHandler } from '../profiles/contacts.handler.js';
import { loadCurrentCompanySurvey } from '../site-survey/site-survey-company.js';
import { readCurrentCatalogTier3Products } from '../agar-cdp/agar-cdp-tier3.js';
import { privateWorkSelection, privateWorkTenant } from './catalog-private-work.js';
import { catalogSnapshot } from './catalog-reader.js';
import { catalogInternalCte } from './catalog-internal-query.js';
import { projectionGuard } from './projection-guard.js';
import { catalogLegalFormAvailable, catalogV2Available, readCatalogSection, readCatalogVerifiedSections } from './catalog-company-projector.js';
import { profileCandidateRevisions } from '../profiles/profile-candidate.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { AuthContext } from '../auth/auth.types.js';
import { lineFacts, lineSummary, tier3LineSql, tier3LinesAvailable, tier3LinesOf, visibleCardGroups, visibleCardTypes, visibleCardLines, withoutLines } from './catalog-tier3-lines.js';
import { lacksPublishedRegion, assertOverviewFiltersAllowed, hasAssessmentBand, hasCurrentTier3, overviewFacts, requestedAgarRoster } from './catalog-overview.js';

const t = catalogVisible;
const DASHBOARD_TTL_S = 60;
/** v2: счётчики по статусу актуальности v1.3 (UPD-06). Кеш прежней формы (dashboard:v1) не читается. */
const DASHBOARD_CACHE_KEY = 'dashboard:v2';

/** card прежней формы (например, `{ demo: true }`) — контактов нет. */
const NO_CONTACTS: CompanyCardData = { companyPhone: null, companyEmail: null, focalPoint: null };
const isoDate = z.iso.date();

/** Дата сертификата из certificates_valid_until (тип → дата); нет записи или не дата — null. */
function validUntil(dates: unknown, type: string): string | null {
  if (dates === null || typeof dates !== 'object' || Array.isArray(dates)) return null;
  const value: unknown = (dates as Record<string, unknown>)[type];
  return isoDate.safeParse(value).success ? (value as string) : null;
}

/** Запись кеша дашборда, если она разбирается и проходит dashboardSchema; иначе null — считаем заново. */
function cachedDashboard(raw: string | null): Dashboard | null {
  if (!raw) return null;
  try {
    const parsed = dashboardSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Порядок выдачи: unresponsive ниже active и outdated при любой сортировке (UPD-04, OPR-01, OPR-33),
 * затем ключи выбранной сортировки. Между active и outdated порядка нет. Последний ключ — первичный
 * ключ проекции profile_id: смысла не несёт, только делает страницы устойчивыми при равных ключах.
 */
const publicSurvey = () => siteSurveyedPredicate(sql`${t.profileId}`,sql`${t.organizationId}`,sql`(current_timestamp at time zone 'Asia/Almaty')::date`);
/** Уровень компании: выбор эксперта, обследование определяет уровень только до первого ручного выбора (решение владельца 30.11.2026). */
const publicTier = (manualTier = true) => effectiveTierSql(sql`${t.profileId}`, publicSurvey(), manualTier);
const currentUpdate = () => sql`(select coalesce(p.update_status,'active') from manufacturer_profile p where p.id=${t.profileId} and p.organization_id=${t.organizationId})`;
const currentPending = () => sql`(select p.has_pending_changes from manufacturer_profile p where p.id=${t.profileId} and p.organization_id=${t.organizationId})`;
/** REV-04: значения «Статуса профиля» прототипа (`moderation`) поверх статуса анкеты и признака ожидающих правок. */
const profileStatusMatch = (values: readonly CatalogProfileStatus[], status: SQL, pending: SQL) => sql`(${sql.join(values.map((value) => ({
  under_review: sql`${status} in ('submitted','under_review')`,
  pending_changes: sql`(${status}='verified' and ${pending})`,
  returned: sql`${status}='returned'`,
  verified: sql`(${status}='verified' and not ${pending})`,
  draft: sql`${status}='draft'`,
})[value]), sql` or `)})`;
export type CatalogOrderMode = 'legacy' | 'public' | 'internal';
export type CatalogOrderOptions = {
  dir?: CatalogFilter['dir'];
  /** Как в `buildConditions`: уровень компании — выбор эксперта (решение владельца 30.11.2026). */
  manualTier?: boolean;
  /** A-01: читатель без `tier.read_products` — «Продукция» сортируется по первой видимой ему позиции. */
  hideTier3Lines?: boolean;
};
/** Русская подпись записи справочника (порядок прототипа — `localeCompare('ru')`), без записи — сам код. */
const dictionaryLabel = (dictionaryCode: string, code: SQL) => sql`coalesce((select tr.name from dictionary_entry e
  join dictionary d on d.id=e.dictionary_id and d.code=${dictionaryCode}
  join dictionary_entry_translation tr on tr.dictionary_entry_id=e.id and tr.language='ru'
  where e.code=${code} limit 1),nullif(${code},''))`;
const tierRank = (tier: SQL) => sql`(case ${tier}::text when 'tier_3' then 3 when 'tier_2' then 2 when 'tier_1' then 1 end)`;
const freshRank = (status: SQL) => sql`(case ${status}::text when 'active' then 0 when 'outdated' then 1 when 'unresponsive' then 2 end)`;
/** Пустое значение — в конце при любом направлении (прототип `catalogueRows`, OPR-41). */
const by = (value: SQL, descending: boolean) => sql`${value} ${descending ? sql`desc` : sql`asc`} nulls last`;

/**
 * Порядок выдачи (OP-02, сортировки прототипа `catalogueSortValue`): unresponsive ниже active и outdated при любой
 * сортировке и направлении (UPD-04, OPR-01, OPR-33), затем ключи выбранной сортировки, при равенстве — название.
 * Последний ключ — первичный ключ проекции profile_id: смысла не несёт, только делает страницы устойчивыми.
 *
 * «Рекомендуемые»: в прототипе это демо-поля `completenessRank` и `demoPriority`, формулы нет. Правило по спецификации:
 * выше уровень (Tier 3 → 1, IMBC-19…26), затем актуальность (active выше outdated, UPD-04), затем свежая проверка
 * (`verified_at`), затем название. Это порядок, а не рейтинг: число или место компании нигде не показывается (IMBC-06).
 */
export function catalogOrder(sort: CatalogFilter['sort'],mode:CatalogOrderMode='legacy',name:SQL=sql`${t.nameRu}`,options:CatalogOrderOptions={}): SQL[] {
  // Delta v1.4: the internal selection passes its short-name key (companySortNameSql) instead of the full legal name.
  const update = mode==='public' ? currentUpdate() : sql`${t.updateStatus}`;
  const reverse = options.dir === 'desc';
  const tier = mode==='public' ? publicTier(options.manualTier ?? true) : sql`${t.tier}`;
  // Первый регион строки — тот, что показывает каталог (`regions[0]`, коды по возрастанию).
  const region = mode==='public'
    ? sql`(select f.code from catalog_profile_facet f where f.profile_id=${t.profileId} and f.facet='region' order by f.code limit 1)`
    : sql`${t.region}`;
  const certificates = sql`nullif(array_to_string(array(select ${dictionaryLabel('certificate_type', sql`u.code`)}
    from unnest(${t.certificateTypes}) with ordinality u(code,n) order by u.n),', '),'')`;
  const product = (): SQL => {
    if (mode === 'internal')
      return sql`(select nullif(btrim(concat_ws(' ',(select tr.name from dictionary_entry_translation tr where tr.dictionary_entry_id=line.commodity_type_id and tr.language='ru'),line.name_ru)),'')
        from products line where line.profile_id=${t.profileId} order by line.position_in_list,line.identity_id limit 1)`;
    const line = options.hideTier3Lines ? sql`(${visibleCardLines(t.profileId, t.card)} -> 0)` : sql`(${t.card} #> '{verifiedSections,products,lines,0}')`;
    return sql`nullif(btrim(concat_ws(' ',(select ct->'names'->>'ru' from jsonb_array_elements(case when jsonb_typeof(${t.card} #> '{verifiedSections,products,selectedReferences,commodityTypes}')='array'
      then ${t.card} #> '{verifiedSections,products,selectedReferences,commodityTypes}' else '[]'::jsonb end) ct where ct->>'id'=${line}->>'commodityTypeId' limit 1),${line}->>'nameRu')),'')`;
  };
  const keys: SQL[] = (() => {
    switch (mode === 'legacy' && (sort === 'product' || sort === 'recommended') ? 'name' : sort) {
      case 'recommended':
        // OP-02, ВРЕМЕННОЕ правило до утверждения IMBC (решение владельца 06.12.2026): в прототипе «Рекомендуемые» —
        // демо-поля полноты и приоритета, формулы нет. Здесь: Tier по убыванию → актуальные раньше устаревших →
        // свежая верификация → название; неотвечающие всё равно последние (UPD-04), номер места не показывается (IMBC-06).
        return [by(tierRank(tier), !reverse), by(freshRank(update), reverse), by(sql`${t.verifiedAt}`, !reverse), asc(name)];
      case 'verified_at':
        return [options.dir === 'asc' ? by(sql`${t.verifiedAt}`, false) : desc(t.verifiedAt)];
      case 'region':
        return mode === 'legacy' ? [reverse ? desc(t.region) : asc(t.region), asc(name)] : [by(dictionaryLabel('region', region), reverse), asc(name)];
      case 'product':
        return [by(product(), reverse), asc(name)];
      case 'tier':
        return [by(tierRank(tier), reverse), asc(name)];
      case 'certificates':
        return [by(certificates, reverse), asc(name)];
      case 'fresh':
        return [by(freshRank(update), reverse), asc(name)];
      default:
        return [reverse ? desc(name) : asc(name)];
    }
  })();
  return [sql`(${update} = 'unresponsive') asc`, ...keys, asc(t.profileId)];
}

/**
 * Каталог и дашборд читают только проекцию catalog_visible (архитектура §10):
 * в ней нет записей IMBC, заметок операторов и ожидающих значений (DATA-34).
 * Видимый профиль — Verified и due diligence green/amber при любом статусе актуальности
 * (раздел 4); unresponsive остаётся в выдаче (UPD-04).
 */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(VALKEY) private readonly valkey: Redis,
    private readonly audit: AuditService = new AuditService(db),
  ) {}

  /**
   * Сводка продукции строки (OPR-06) — необязательное поле, собранное из карточки проекции. Неполная карточка (нет
   * `names`, `code: null` у товарного вида) не должна ронять 500-м весь поиск каталога у всех (m6): такая сводка
   * опускается у своей строки, а в журнал идёт одно предупреждение — только id профиля, без содержимого карточки.
   */
  private validSummary<T extends { profileId: string; productSummary?: unknown }>(row: T): T {
    if (!('productSummary' in row) || catalogProductSummarySchema.safeParse(row.productSummary).success) return row;
    const { productSummary: _omitted, ...rest } = row;
    this.logger.warn(`catalog product summary omitted for profile ${row.profileId}: card does not match the contract`);
    return rest as T;
  }

  /** Между фильтрами — AND, внутри одного фильтра — OR (OPR-04). */
  buildConditions(f: CatalogFilter, mode: 'legacy'|'public'|'internal'='legacy', groupAndType: CatalogProductMatch='independent', workOwner:string|null=null, manualTier=true, projectionCache=true, hideTier3Lines=false): SQL[] {
    const where: SQL[] = [];
    // A-01: a reader without `tier.read_products` filters by the product lines it is shown — Tier 3 lines are not among them.
    const hide = hideTier3Lines && mode === 'public';
    const visibleTypes = hide ? sql`array(select kind->>'code' from jsonb_array_elements(${visibleCardTypes(t.profileId, t.card)}) kind)` : null;
    if (f.register === 'unpublished' && mode === 'internal') where.push(sql`not catalog_visible.published`);
    // REV-04: «Статус профиля» (право проверяет вызывающий: assertOverviewFiltersAllowed). Во внутренней выборке — её
    // столбцы, в опубликованной — текущая анкета профиля.
    if (f.profileStatus?.length) where.push(mode==='internal'
      ? profileStatusMatch(f.profileStatus,sql`catalog_visible.profile_status::text`,sql`catalog_visible.pending_changes`)
      : sql`exists(select 1 from manufacturer_profile status_profile where status_profile.id=${t.profileId} and ${profileStatusMatch(f.profileStatus,sql`status_profile.status::text`,sql`status_profile.has_pending_changes`)})`);
    if (f.work?.length) where.push(privateWorkSelection(f.work,workOwner,sql`${t.profileId}`));
    if (f.q) {
      const digits = f.q.replace(/\s+/g, '');
      if (/^\d{3,12}$/.test(digits)) {
        where.push(sql`${t.bin} like ${`${digits}%`}`);
      } else {
        const norm = normalizeCompanyName(f.q);
        // Подстрока или похожее слово (word_similarity): опечатки и «й/и» не мешают найти компанию (OPR-07).
        where.push(sql`(${t.nameNormalized} like ${`%${norm}%`} or ${norm} <% ${t.nameNormalized})`);
      }
    }
    if (f.region?.length) {
      // «Регион не указан» (OPR-02, прототип): профиль без региона площадки — та же мера, что счётчик обзора.
      const codes = f.region.filter((code) => code !== CATALOG_REGION_UNSPECIFIED), none = codes.length < f.region.length;
      const matched = !codes.length ? null : mode==='legacy'?inArray(t.region,codes):mode==='internal'?sql`catalog_visible.regions && ${sql.param(codes)}::text[]`:
        sql`exists(select 1 from catalog_profile_facet facet where facet.profile_id=${t.profileId} and facet.facet='region' and facet.code=any(${sql.param(codes)}::text[]))`;
      const missing = !none ? null : mode==='legacy'?sql`${t.region}=''`:mode==='internal'?sql`cardinality(catalog_visible.regions)=0`:lacksPublishedRegion(t.profileId);
      where.push(matched && missing ? sql`(${matched} or ${missing})` : (matched ?? missing)!);
    }
    // ABAY-OP-03b: the chart counts product lines, the catalogue lists distinct manufacturers.
    // Match one visible line of the verified edition, even when the same manufacturer has grouped lines too.
    if (f.group?.includes('none')) where.push(sql`exists (
      select 1 from profile_section s
      join section_revision r on r.id=s.verified_revision_id and r.profile_section_id=s.id and r.organization_id=s.organization_id and r.state='verified'
      join product_line l on l.section_revision_id=r.id and l.organization_id=r.organization_id
      join product_line_identity i on i.id=l.identity_id and i.profile_id=s.profile_id and i.organization_id=s.organization_id
      left join dictionary_entry e on e.id=l.commodity_type_id
      left join dictionary_entry g on g.id=e.parent_entry_id and g.code in ('A','B','C','D','E')
      where s.profile_id=${t.profileId} and s.organization_id=${t.organizationId} and s.kind='products' and (g.id is null or g.code=any(${sql.param(f.group)}::text[]))
        ${groupAndType==='same-product' && f.type?.length ? sql`and e.code=any(${sql.param(f.type)}::text[])` : sql``}
        ${hide ? sql`and not ${tier3LineSql(t.profileId,sql`i.id`)}` : sql``})`);
    else if (f.group?.length) where.push(hide ? sql`${visibleCardGroups(t.profileId, t.card)} && ${sql.param(f.group)}::text[]` : arrayOverlaps(t.commodityGroups, f.group.filter(g=>g!=='none')));
    if (f.type?.length) where.push(visibleTypes ? sql`${visibleTypes} && ${sql.param(f.type)}::text[]` : arrayOverlaps(t.commodityTypes, f.type));
    if (mode !== 'legacy' && groupAndType === 'same-product' && f.group?.length && !f.group.includes('none') && f.type?.length) {
      // Both registers select a company once; a single product type must belong to a selected group.
      where.push(sql`exists (
        select 1 from dictionary_entry kind
        join dictionary kind_dictionary on kind_dictionary.id=kind.dictionary_id and kind_dictionary.code='commodity_type'
        join dictionary_entry parent on parent.id=kind.parent_entry_id
        join dictionary parent_dictionary on parent_dictionary.id=parent.dictionary_id and parent_dictionary.code='commodity_group'
        where kind.code=any(${visibleTypes ?? t.commodityTypes}) and kind.code=any(${sql.param(f.type)}::text[])
          and parent.code=any(${sql.param(f.group)}::text[])
      )`);
    }
    if ((f.cert?.length||f.certValidUntil)&&mode!=='legacy') {
      // OPR-04: an existing verified "Other" can identify ST-KZ by its custom name.
      // Check the same evidence row as its validity; never match unrelated Other certificates.
      const matchStKz = f.cert?.some(isStKzCertificate);
      const type = !f.cert?.length ? sql`` : sql`and (c.type_code=any(${sql.param(f.cert)}::text[])
        ${matchStKz ? sql`or upper(trim(case when lower(c.type_code)='other' then c.custom_type_name else c.type_code end))=any(${sql.param(ST_KZ_CODES)}::text[])` : sql``})`;
      const expiry=f.certAnyStatus?sql``:sql`and (c.expires_on is null or c.expires_on >= (current_timestamp at time zone 'Asia/Almaty')::date)`;
      const through=f.certValidUntil?sql`and (c.expires_on is null or c.expires_on>=${f.certValidUntil}::date)`:sql``;
      const certificates=mode==='public'?sql`catalog_verified_certificate c`:sql`(select v->>'type' as type_code,(v->>'expiresOn')::date as expires_on,
        v->>'customTypeName' as custom_type_name,(v->>'notHeld')::boolean as not_held,(v->>'verified')::boolean as verified from jsonb_array_elements(${t.card}->'certificateEvidence') v) c`;
      where.push(sql`exists(select 1 from ${certificates} where ${mode==='public'?sql`c.profile_id=${t.profileId} and`:sql``} c.verified and not c.not_held ${type} ${expiry} ${through})`);
    } else if (f.cert?.length) {
      const codes = f.cert.some(isStKzCertificate) ? [...new Set([...f.cert, ...ST_KZ_CODES])] : f.cert;
      where.push(f.certAnyStatus?arrayOverlaps(t.certificateTypes,codes):sql`exists (select 1 from jsonb_each_text(${t.certificatesValidUntil}) c
        where c.key in ${codes} and (c.value is null or c.value::date >= (current_timestamp at time zone 'Asia/Almaty')::date))`);
    }
    if (f.surveyed !== undefined) where.push(eq(sql`${mode==='public'?publicSurvey():t.siteSurveyed}`,f.surveyed));
    // Прототип (`shared-views.js tierMatches`): «Tier 3» — уровень компании Tier 3 или текущая продукция Tier 3.
    // Клиент с правом tier.read_products шлёт tier=tier_3 и productTier3=true; без tier_3 фильтры — через AND (OPR-04).
    const tier3Either = f.productTier3 === true && !!f.tier?.includes('tier_3');
    if (f.tier?.length) {
      const level = mode==='public' ? publicTier(manualTier) : t.tier;
      // Pre-0095 enums contain only two labels; a saved Tier 3 filter cannot match those companies.
      const tier = inArray(mode==='legacy' || !manualTier ? sql`${level}::text` : sql`${level}`, f.tier);
      where.push(tier3Either ? sql`(${tier} or ${hasCurrentTier3(t.profileId, projectionCache)})` : tier);
    }
    if (f.productTier3 !== undefined && !tier3Either) where.push(eq(hasCurrentTier3(t.profileId, projectionCache),f.productTier3));
    if (f.agarYear !== undefined) {
      const status=f.agarStatus?sql`and a.status=${f.agarStatus}`:sql``;
      where.push(sql`${projectionGuard(t.profileId, projectionCache)} and exists (
        select 1 from agar_program_participant a where a.profile_id=${t.profileId}
          and a.program_year=${f.agarYear} ${status}
      )`);
    }
    if (f.tnved) where.push(hide
      ? sql`exists (select 1 from jsonb_array_elements(${visibleCardLines(t.profileId, t.card)}) line where line->>'tnVedCode' like ${`${f.tnved}%`})`
      : sql`exists (select 1 from unnest(${t.tnvedCodes}) c where c like ${`${f.tnved}%`})`);
    if (f.kpved) where.push(hide
      ? sql`exists (select 1 from jsonb_array_elements(${visibleCardLines(t.profileId, t.card)}) line
          cross join jsonb_array_elements(case when jsonb_typeof(line->'kpved')='array' then line->'kpved' else '[]'::jsonb end) code
          where code->>'code' like ${`${f.kpved}%`})`
      : sql`exists (select 1 from unnest(${t.kpvedCodes}) c where c like ${`${f.kpved}%`})`);
    if (f.oked?.length) where.push(arrayOverlaps(t.okedCodes, f.oked));
    if (f.worksWith?.length) where.push(inArray(sql<number>`works_with_major_count(${t.profileId})`, f.worksWith));
    if (f.headcountMin !== undefined) where.push(gte(t.headcountTotal, f.headcountMin));
    if (f.headcountMax !== undefined) where.push(lte(t.headcountTotal, f.headcountMax));
    if (f.certValidUntil && mode==='legacy') {
      where.push(
        sql`exists (select 1 from jsonb_each_text(${t.certificatesValidUntil}) c
            where c.value is null or c.value::date >= ${f.certValidUntil}::date)`,
      );
    }
    if (f.unifiedRegister !== undefined) where.push(eq(t.unifiedRegister, f.unifiedRegister));
    // «e-Ondiris» прототипа (OPR-03, OPR-15): отметка реестра e-Ondiris видимого профиля — то же значение, что у плашки
    // «Данные e-Ondiris» и в выгрузке; во внутреннем реестре — текущая анкета (`catalogInternalCte`).
    if (f.eondiris) where.push(eq(t.unifiedRegister, f.eondiris === 'yes'));
    // P2-09: «Показать неактивные» выключен — `active,outdated`. Профиль без статуса обновления (ещё не опубликован, виден
    // только ролям IMBC во внутреннем реестре) не неактивен: как в публичной проекции (`currentUpdate`), он считается active.
    if (f.updateStatus?.length) where.push(inArray(sql`${mode==='public'?currentUpdate():mode==='internal'?sql`coalesce(${t.updateStatus},'active')`:t.updateStatus}`, f.updateStatus));
    // «Проверка Adata» (delta v1.4, решение владельца 30.11.2026): опубликованный экспертом отчёт DD той же компании и БИН —
    // та же проекция, которую читатель открывает в профиле. Каталог до v2 этой таблицы не знает.
    if (f.adata) {
      if (mode === 'legacy') throw new ProblemException(400, 'validation', 'Фильтр «Проверка Adata» недоступен');
      const published = sql`exists(select 1 from portal_diligence_report adata where adata.profile_id=${t.profileId} and adata.bin=${t.bin})`;
      where.push(f.adata === 'yes' ? published : sql`not ${published}`);
    }
    // «Оценка IMBC» (B12): диапазон текущей оценки (право проверяет вызывающий: assertOverviewFiltersAllowed).
    if (f.assessment?.length) where.push(hasAssessmentBand(t.profileId, f.assessment));
    if (f.verifiedFrom)
      where.push(sql`${t.verifiedAt} >= (${f.verifiedFrom}::date::timestamp at time zone 'Asia/Almaty')`);
    if (f.verifiedTo)
      where.push(sql`${t.verifiedAt} < ((${f.verifiedTo}::date + 1)::timestamp at time zone 'Asia/Almaty')`);
    return where;
  }

  async search(f: CatalogFilter, scope: Scope, actor?: AuthUser, rosterMetadata=false, explainTier=false): Promise<CatalogPage|InternalCatalogPage> {
    return catalogSnapshot(this.db,this.audit,actor,'catalog.search','/v1/catalog/search',async(tx,auth)=>{
      const v2=await catalogV2Available(tx);if(v2&&!auth)throw new ProblemException(401,'unauthenticated','Требуется вход в систему');const actual=auth?.scope??scope;
      const productScope=!!(v2 && auth && actor && auth.policy.can(actor.role,'tier.read_products','a_register'));
      const observerAgar=v2 && actor?.role==='observer' && actual==='visible' && auth?.policy.can(actor.role,'dashboard.read','a_register')==='visible' && auth.policy.can(actor.role,'agar.read_published_statistics','a_register')==='visible';
      assertOverviewFiltersAllowed(f,productScope,productScope||!!observerAgar,v2 && actual==='all' && actor?.role==='administrator',v2 && actual==='all',v2,
        !!(v2 && actor && auth?.policy.can(actor.role,'imbc_assessment.filter','a_register')));
      const workOwner=privateWorkTenant(f,actor,auth?.policy);
      const roster=rosterMetadata && f.agarYear!==undefined && v2 ? {agarRoster:await requestedAgarRoster(tx,f.agarYear)} : {};
      if(actual==='all'&&v2&&f.register!=='published'){
        if(!auth?.policy.can(actor!.role,'profile.read','b_manufacturer'))throw new ProblemException(403,'forbidden','Нет прав на это действие');
        const conditions=this.buildConditions(f,'internal','same-product',workOwner),where=conditions.length?and(...conditions)!:sql`true`,cte=catalogInternalCte();
        const total=(await tx.execute<{total:number}>(sql`${cte} select count(*)::int as total from catalog_visible where ${where}`)).rows[0]!.total;
        const rows=(await tx.execute<Record<string,unknown>>(sql`${cte} select profile_id as "profileId",bin,name_en as "nameEn",name_ru as "nameRu",region,regions,
          commodity_groups::text[] as "commodityGroups",main_tnved as "mainTnved",certificate_types as "certificateTypes",site_surveyed as "siteSurveyed",tier,
          verified_at as "verifiedAt",update_status as "updateStatus",pending_changes as "pendingChanges",works_with_major_count(profile_id) as "worksWithCount",
          profile_status as "profileStatus",published,organization_name as "organizationName",legal_name as "legalName",
          alternative_name as "alternativeName",legal_form_source as "legalFormSource" from catalog_visible where ${where}
          order by ${sql.join(catalogOrder(f.sort,'internal',sql`name_sort`,{dir:f.dir}),sql`, `)}
          limit ${f.pageSize} offset ${(f.page-1)*f.pageSize}`)).rows;
        return internalCatalogPageSchema.parse({...roster,contractVersion:2,view:'internal',items:rows.map(({organizationName,legalName,alternativeName,legalFormSource,...row})=>{
          // Delta v1.4: the same short names and legal form as the published projection, from the current legal name.
          const names=catalogCompanyNames(row.bin as string,organizationName as string,legalName as string|null,alternativeName as string|null,legalFormSource as string|null);
          return {...row,nameRu:names.nameRu,nameEn:names.nameEn,legalForm:names.legalForm,view:'internal',verifiedAt:row.verifiedAt?new Date(row.verifiedAt as string).toISOString():null};
        }),total,page:f.page,pageSize:f.pageSize});
      }
      const hideTier3=v2&&!productScope&&await tier3LinesAvailable(tx);
      const conditions=this.buildConditions(f,v2?'public':'legacy',v2?'same-product':'independent',workOwner,true,true,hideTier3);
      if(v2)conditions.push(sql`catalog_projection_current_cached(${t.profileId})`);
      const where=conditions.length?and(...conditions):undefined;
      const totals=await tx.select({total:sql<number>`count(*)`.mapWith(Number)}).from(t).where(where);
      const rows=await tx.select({profileId:t.profileId,bin:t.bin,nameEn:t.nameEn,nameRu:t.nameRu,region:t.region,
        ...(v2?{legalForm:await catalogLegalFormAvailable(tx)?t.legalForm:sql<null>`null`}:{}),
        ...(v2?{regions:sql<string[]>`array(select f.code from catalog_profile_facet f where f.profile_id=catalog_visible.profile_id and f.facet='region' order by f.code)`}:{}),
        ...(explainTier && productScope && actor?.role==='operator' && f.productTier3 && await tier3LinesAvailable(tx)
          ? {tier3Match:sql<{nameEn:string|null;nameRu:string|null}|null>`(select jsonb_build_object('nameRu',line->>'nameRu','nameEn',line->>'nameEn')
              from jsonb_array_elements(case when jsonb_typeof(${t.card} #> '{verifiedSections,products,lines}')='array' then ${t.card} #> '{verifiedSections,products,lines}' else '[]'::jsonb end) with ordinality as l(line,ord)
              where ${tier3LineSql(t.profileId,sql`line->>'identityId'`)} order by ord limit 1)`} : {}),
        ...(v2?{productSummary:sql<CatalogProductSummary>`(select jsonb_build_object('count',coalesce(jsonb_array_length(case when jsonb_typeof(${t.card} #> '{verifiedSections,products,lines}')='array' then ${t.card} #> '{verifiedSections,products,lines}' end),0),
          'first',case when jsonb_typeof(${t.card} #> '{verifiedSections,products,lines,0}')='object' then jsonb_build_object('nameRu',${t.card} #> '{verifiedSections,products,lines,0,nameRu}','nameEn',${t.card} #> '{verifiedSections,products,lines,0,nameEn}',
            'commodityType',(select jsonb_build_object('code',ct->'code','names',ct->'names') from jsonb_array_elements(case when jsonb_typeof(${t.card} #> '{verifiedSections,products,selectedReferences,commodityTypes}')='array' then ${t.card} #> '{verifiedSections,products,selectedReferences,commodityTypes}' else '[]'::jsonb end) ct
              where ct->>'id'=${t.card} #>> '{verifiedSections,products,lines,0,commodityTypeId}' limit 1)) end))`}:{}),
        commodityGroups:t.commodityGroups,mainTnved:t.mainTnved,certificateTypes:t.certificateTypes,siteSurveyed:v2?sql<boolean>`${publicSurvey()}`:t.siteSurveyed,tier:v2?publicTier():t.tier,
        verifiedAt:t.verifiedAt,updateStatus:v2?sql<'active'|'outdated'|'unresponsive'>`${currentUpdate()}`:t.updateStatus,pendingChanges:v2?sql<boolean>`${currentPending()}`:t.pendingChanges,worksWithCount:sql<number>`works_with_major_count(${t.profileId})`})
        .from(t).where(where).orderBy(...catalogOrder(f.sort,v2?'public':'legacy',undefined,{dir:f.dir,hideTier3Lines:hideTier3})).limit(f.pageSize).offset((f.page-1)*f.pageSize);
      if(hideTier3)await this.hideTier3Rows(tx,rows);
      const page={...roster,...(v2?{contractVersion:2 as const,view:'public' as const}:{}),items:rows.map(({verifiedAt,legalForm,...row})=>({...(v2?this.validSummary(row):row),...(v2?{view:'public' as const,legalForm:knownLegalForm(legalForm)}:{}),verifiedAt:verifiedAt?.toISOString()??null})),total:totals[0]?.total??0,page:f.page,pageSize:f.pageSize};
      return v2?catalogPublicPageSchema.parse(page):page;
    });
  }

  /**
   * A-01: catalogue rows of a reader without `tier.read_products` — the counter, the first product, TN VED and groups of a
   * row come from its lines without Tier 3 ones (the same membership the Operator reads as `tier3Products`).
   */
  private async hideTier3Rows(tx:Database,rows:{profileId:string;productSummary?:unknown;mainTnved:string|null;commodityGroups:unknown}[]){
    const hidden=await tier3LinesOf(tx,rows.map(row=>row.profileId));
    if(!hidden.size)return;
    const cards=(await tx.execute<{profileId:string;products:unknown}>(sql`select profile_id as "profileId",card #> '{verifiedSections,products}' as products
      from catalog_visible where profile_id=any(${sql.param([...hidden.keys()])}::uuid[])`)).rows;
    for(const row of rows){
      const lines=hidden.get(row.profileId),card=cards.find(c=>c.profileId===row.profileId)?.products;
      if(!lines)continue;
      const parsed=catalogProductsSchema.safeParse(card);
      // A card that does not match the contract shows no product facts at all rather than a hidden line.
      if(!parsed.success){row.productSummary={count:0,first:null};row.mainTnved=null;row.commodityGroups=[];continue;}
      const visible=withoutLines(parsed.data,lines),facts=lineFacts(visible);
      row.productSummary=lineSummary(visible);row.mainTnved=facts.mainTnved;row.commodityGroups=facts.commodityGroups;
    }
  }

  /**
   * Страница компании (OPR-09, OPR-10, OPR-11). При любом scope строка ищется только в проекции:
   * профиль вне неё (не Verified, due diligence red) — тот же 404, что и несуществующий id.
   * Внутренней проекции для scope `all` пока нет (см. search). Ключ focalPoint есть в ответе только
   * у роли с focal_point.read: наблюдатель его не получает (GEN-13).
   */
  async company(profileId:string,role:Role,actor?:AuthUser,ip:string|null=null):Promise<CompanyPage|CatalogInternalCompany>{
    return catalogSnapshot(this.db,this.audit,actor,'catalog.search','/v1/catalog/companies/:profileId',async(tx,auth)=>{
      if(await catalogV2Available(tx)){
        if(!actor)throw new ProblemException(401,'unauthenticated','Требуется вход');
        if(role!==actor.role)throw new ProblemException(403,'forbidden','Нет прав на это действие');
        const company=auth?.scope==='all'?await this.internalCompany(tx,profileId,actor):await this.publicCompany(tx,profileId,actor.role,actor);
        await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action:'company_page_opened',objectType:'manufacturer_profile',objectId:profileId,ip},tx);
        return company;
      }
      return this.companyFromSnapshot(tx,profileId,role,'legacy',actor);
    });
  }
  async publicCompany(tx:Database,profileId:string,role:Role,actor?:AuthUser):Promise<CatalogPublicCompany>{
    const coherent=(await tx.execute<{valid:boolean}>(sql`select catalog_projection_current_cached(${profileId}) as valid`)).rows[0]?.valid;
    if(!coherent)throw new ProblemException(404,'not_found','Компания не найдена');
    const base=await this.companyFromSnapshot(tx,profileId,role,'current',actor);
    const found=(await tx.execute<{card:Record<string,unknown>;regions:string[];legalForm:string|null}>(sql`select card,array(select code from catalog_profile_facet f
      where f.profile_id=c.profile_id and f.facet='region' order by code) as regions,${await catalogLegalFormAvailable(tx)?sql`c.legal_form`:sql`null`} as "legalForm"
      from catalog_visible c where profile_id=${profileId}`)).rows[0]!;
    const row={...found,legalForm:legalFormFields(found.legalForm)};
    const pointers=(await tx.execute<{kind:SectionKind;sectionId:string;revisionId:string;organizationId:string}>(sql`
      select kind,profile_section_id as "sectionId",section_revision_id as "revisionId",organization_id as "organizationId" from catalog_projection_section where profile_id=${profileId}`)).rows;
    const contexts={} as Record<SectionKind,{profileId:string;organizationId:string;sectionId:string;revisionId:string}>;
    for(const p of pointers)contexts[p.kind]={profileId,organizationId:p.organizationId,sectionId:p.sectionId,revisionId:p.revisionId};
    const policy=await policyForTransaction(tx);
    let sections=await readCatalogVerifiedSections(tx,contexts);
    // A-01 (OBS-01): without `tier.read_products` the profile, its mobile card and its PDF have no Tier 3 product line.
    const hideTier3=!policy.can(role,'tier.read_products','a_register');
    if(hideTier3){
      const hidden=new Set([...(await tier3LinesOf(tx,[profileId])).get(profileId)??[],
        ...(contexts.products?await readCurrentCatalogTier3Products(tx,{profileId,organizationId:contexts.products.organizationId}):[]).map(p=>p.productLineIdentityId)]);
      if(hidden.size){
        // The equipment that makes a hidden line keeps its name and count but no longer points at that line.
        sections={...sections,products:withoutLines(sections.products,hidden),production:{...sections.production,
          equipment:sections.production.equipment.map(item=>({...item,productIdentityIds:item.productIdentityIds.filter(id=>!hidden.has(id))}))}};
        Object.assign(base,lineFacts(sections.products));
      }
    }
    const page={...base,contractVersion:2 as const,view:'public' as const,...row.legalForm,legalName:sections.main_information.legalInformation.legalName,
      suppliedNameEn:sections.main_information.legalInformation.alternativeName,profileRegisteredAt:row.card.profileRegisteredAt,regions:row.regions,verifiedSections:sections,companyPhone:sections.main_information.companyPhone,companyEmail:sections.main_information.contactEmail,
      certificates:sections.certificates.certificates.filter(c=>c.verified&&!c.notHeld).map(c=>({type:c.certificateType?.code??c.customTypeName??'',validUntil:c.expiresOn}))};
    const state=(await tx.execute<{updateStatus:'active'|'outdated'|'unresponsive';pendingChanges:boolean;profileRegisteredAt:string;checkedOn:string|null;enhancedDone:boolean}>(sql`
      select coalesce(p.update_status,'active') as "updateStatus",p.has_pending_changes as "pendingChanges",p.registered_at as "profileRegisteredAt",d.checked_on::text as "checkedOn",d.enhanced='done' as "enhancedDone"
      from manufacturer_profile p left join due_diligence_record d on d.profile_id=p.id and d.organization_id=p.organization_id where p.id=${profileId}`)).rows[0]!;
    page.updateStatus=state.updateStatus;page.pendingChanges=state.pendingChanges;page.profileRegisteredAt=new Date(state.profileRegisteredAt).toISOString();
    page.diligence={checkedOn:state.checkedOn,enhancedDone:state.enhancedDone};
    if(policy.can(role,'focal_point.read')){
      const focal=(await new ContactsHandler().read(tx,contexts.contacts)).contacts.find(c=>c.isFocalPoint);
      page.focalPoint=focal&&focal.fullName&&focal.position&&focal.email&&focal.phone?{fullName:focal.fullName,position:focal.position,email:focal.email,phone:focal.phone}:null;
    }
    return (role==='observer'?catalogObserverCompanySchema:catalogPublicCompanySchema).parse(page);
  }
  private async internalCompany(tx:Database,profileId:string,actor:AuthUser):Promise<CatalogInternalCompany>{
    const policy=await policyForTransaction(tx);
    if(!policy.can(actor.role,'profile.read','b_manufacturer'))throw new ProblemException(403,'forbidden','Нет прав на это действие');
    const p=(await tx.execute<{organizationId:string;bin:string;organizationName:string;profileStatus:string;profileRegisteredAt:Date;verifiedAt:Date|null}>(sql`
      select p.organization_id as "organizationId",o.bin,o.name as "organizationName",p.status as "profileStatus",p.registered_at as "profileRegisteredAt",p.verified_at as "verifiedAt"
      from manufacturer_profile p join organizations o on o.id=p.organization_id where p.id=${profileId}
      and not exists(select from public.admin_registry_state archive where archive.profile_id=p.id and archive.archived)`)).rows[0];
    if(!p)throw new ProblemException(404,'not_found','Компания не найдена');
    const current=await profileCandidateRevisions(tx,{profileId,organizationId:p.organizationId});
    const sources=(await tx.execute<{sectionId:string;working:string|null;pending:string|null;verified:string|null;state:string|null;revisionId:string}>(sql`
      select s.id as "sectionId",s.working_revision_id as working,s.pending_revision_id as pending,s.verified_revision_id as verified,r.id as "revisionId",r.state
      from profile_section s left join section_revision r on r.profile_section_id=s.id and r.organization_id=s.organization_id
      where s.profile_id=${profileId} and s.organization_id=${p.organizationId}`)).rows;
    const selectedSections=[];
    let legal: {legalName:string|null; alternativeName:string|null; legalForm:string|null}|undefined;
    for(const kind of SECTION_KINDS){
      const c=current.find(c=>c.kind===kind),r=c?.revisionId?sources.find(r=>r.sectionId===c.sectionId&&r.revisionId===c.revisionId):null;
      if(c?.revisionId&&!r)throw new ProblemException(404,'not_found','Компания не найдена');
      const basis=!r?'missing':r.revisionId===r.working?'working':r.revisionId===r.pending?'pending':r.revisionId===c?.candidateRevisionId?'candidate':'verified';
      const data=r?await readCatalogSection(tx,{profileId,organizationId:p.organizationId,sectionId:c!.sectionId,revisionId:r.revisionId},kind,false):null;
      if(kind==='main_information' && data && 'legalInformation' in data) legal=data.legalInformation;
      selectedSections.push({kind,revisionId:r?.revisionId??null,basis,state:r?.state??null,data});
    }
    const visible=(await tx.execute<{visible:boolean}>(sql`select catalog_projection_current_cached(${profileId}) as visible`)).rows[0]?.visible;
    const {organizationName,...fields}=p;
    const {nameNormalized:_search,...names}=catalogCompanyNames(p.bin,organizationName,legal?.legalName,legal?.alternativeName,legal?.legalForm);
    return catalogInternalCompanySchema.parse({contractVersion:2,view:'internal',profileId,...fields,...names,profileRegisteredAt:new Date(p.profileRegisteredAt).toISOString(),
      verifiedAt:p.verifiedAt?new Date(p.verifiedAt).toISOString():null,selectedSections,published:visible?await this.publicCompany(tx,profileId,actor.role,actor):null});
  }

  private async companyFromSnapshot(
    tx: Database,
    profileId: string,
    role: Role,
    projection: 'legacy' | 'current',
    actor?: AuthUser,
  ): Promise<CompanyPage> {
    const policy = await policyForTransaction(tx);
    const scope = policy.can(role, 'catalog.search', 'a_register');
    if (scope !== 'visible' && scope !== 'all')
      throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
    if (actor) {
      const current = (
        await tx.execute<{ role: string; organizationId: string; type: string }>(sql`
        select a.role,a.organization_id as "organizationId",o.type from user_accounts a
        join organizations o on o.id=a.organization_id where a.id=${actor.id} and a.state='active'`)
      ).rows[0];
      if (
        !current ||
        current.role !== role ||
        actor.role !== role ||
        current.organizationId !== actor.organizationId ||
        current.type !== (role === 'operator' || role === 'observer' ? role : 'imbc')
      )
        throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
    }
    const [row] = await tx
      .select({
        profileId: t.profileId,
        organizationId: t.organizationId,
        bin: t.bin,
        nameEn: t.nameEn,
        nameRu: t.nameRu,
        region: t.region,
        commodityGroups: t.commodityGroups,
        tnvedCodes: t.tnvedCodes,
        mainTnved: t.mainTnved,
        headcountTotal: t.headcountTotal,
        certificateTypes: t.certificateTypes,
        certificatesValidUntil: t.certificatesValidUntil,
        siteSurveyed: t.siteSurveyed,
        // The pre-v2 projection has no manual selections. Preserve the survey rule for archived cards.
        selectedTier: projection === 'current' ? selectedTierSql(sql`${t.profileId}`) : sql<null>`null`,
        unifiedRegister: t.unifiedRegister,
        worksWithCount: sql<number>`works_with_major_count(${t.profileId})`,
        updateStatus: t.updateStatus,
        pendingChanges: t.pendingChanges,
        verifiedAt: t.verifiedAt,
        card: t.card,
      })
      .from(t)
      .where(eq(t.profileId, profileId))
      .limit(1);
    if (!row) throw new ProblemException(404, 'not_found', 'Компания не найдена');

    const { organizationId, certificateTypes, certificatesValidUntil, verifiedAt, card, selectedTier, ...fields } = row;
    const currentSurvey = await loadCurrentCompanySurvey(tx, { profileId, organizationId });
    if (!currentSurvey.visible) throw new ProblemException(404, 'not_found', 'Компания не найдена');
    const siteSurvey = currentSurvey.current;
    const parsed = companyCardDataSchema.safeParse(card);
    const contacts = parsed.success ? parsed.data : NO_CONTACTS;
    const page: CompanyPage = {
      ...fields,
      siteSurveyed: siteSurvey !== null,
      tier: effectiveTier(selectedTier, siteSurvey !== null),
      siteSurvey,
      siteSurveyRecorded: currentSurvey.recorded,
      certificates: certificateTypes.map((type) => ({ type, validUntil: validUntil(certificatesValidUntil, type) })),
      verifiedAt: verifiedAt.toISOString(),
      companyPhone: contacts.companyPhone,
      companyEmail: contacts.companyEmail,
      ...(contacts.diligence ? { diligence: contacts.diligence } : {}),
    };
    if (policy.can(role, 'focal_point.read')) page.focalPoint = contacts.focalPoint;
    if (policy.can(role, 'tier.read_products', 'a_register'))
      page.tier3Products = await readCurrentCatalogTier3Products(tx, { profileId, organizationId });
    return page;
  }

  private async dashboardV2(f:CatalogFilter,actor?:AuthUser):Promise<Dashboard>;
  private async dashboardV2(f:CatalogFilter,actor:AuthUser,overview:true,lang?:Locale,sme?:boolean,omitRoster?:boolean):Promise<CatalogOverview>;
  private async dashboardV2(f:CatalogFilter,actor?:AuthUser,overview=false,lang?:Locale,sme=false,omitRoster=false):Promise<Dashboard|CatalogOverview>{
    if(!actor)throw new ProblemException(401,'unauthenticated','Требуется вход');
    return catalogSnapshot(this.db,this.audit,actor,sme?'catalog.search':'dashboard.read',sme?'/v1/sme/catalog-overview':overview?'/v1/dashboard/overview':'/v1/dashboard',async(tx,auth)=>{
      if(sme&&(actor.role!=='expert'||actor.organizationType!=='imbc'||!auth?.policy.can(actor.role,'review.take')))throw new ProblemException(403,'forbidden','Нет доступа.');
      const canReadProducts=!!auth?.policy.can(actor.role,'tier.read_products','a_register');
      const canReadAgar=canReadProducts || (overview && actor.role==='observer' && auth?.scope==='visible' && auth.policy.can(actor.role,'catalog.search','a_register')==='visible' && auth.policy.can(actor.role,'agar.read_published_statistics','a_register')==='visible');
      assertOverviewFiltersAllowed(f,canReadProducts,canReadAgar,false,false,false,!!auth?.policy.can(actor.role,'imbc_assessment.filter','a_register'));
      // A-01: the overview of a reader without `tier.read_products` neither counts nor selects by Tier 3 product lines.
      const hideTier3=!canReadProducts&&await tier3LinesAvailable(tx);
      const criteria=this.buildConditions(f,'public','same-product',privateWorkTenant(f,actor,auth?.policy),true,true,hideTier3);
      const conditions=[...criteria,sql`catalog_projection_current_cached(${t.profileId})`],where=and(...conditions)!;
      // OPR-31…34: the filter and the projection guard run once; both aggregates below read exactly this set in the same
      // repeatable-read snapshot instead of re-evaluating `catalog_projection_current` for every row of every statement.
      const ids=(await tx.execute<{ids:string[]}>(sql`select coalesce(array_agg(profile_id),'{}') as ids from catalog_visible where ${where}`)).rows[0]!.ids;
      const matchedSet=sql`${t.profileId}=any(${sql.param(ids)}::uuid[])`;
      // GEN-08: the published overview includes this geographical measure; the observer's legacy dashboard does not.
      const regionMeasure=overview||actor.role!=='observer'
        ?sql`count(*) filter(where ${lacksPublishedRegion(sql`matched.profile_id`)})::int as "unknownRegionCount",`:sql.empty();
      const result=(await tx.execute<Record<string,unknown>>(sql`with matched as(select profile_id,${hideTier3?sql`${visibleCardGroups(t.profileId,t.card)}`:sql`commodity_groups`} as commodity_groups,unified_register,${currentUpdate()} as update_status,${publicSurvey()} as site_surveyed,${publicTier()} as tier from catalog_visible where ${matchedSet})
        select count(*)::int as total,
        ${regionMeasure}
        count(*) filter(where site_surveyed)::int as "siteSurveyed",count(*) filter(where unified_register)::int as "unifiedRegister",
        jsonb_build_object('active',count(*) filter(where update_status='active'),'outdated',count(*) filter(where update_status='outdated'),'unresponsive',count(*) filter(where update_status='unresponsive')) as "updateStatus",
        jsonb_build_object('tier_1',count(*) filter(where tier='tier_1'),'tier_2',count(*) filter(where tier='tier_2'),'tier_3',count(*) filter(where tier='tier_3')) as tier,
        (select coalesce(jsonb_agg(r order by r.region),'[]'::jsonb) from(select f.code as region,count(distinct m.profile_id)::int as count from matched m
          join catalog_profile_facet f on f.profile_id=m.profile_id and f.facet='region' group by f.code) r) as "byRegion",
        (select coalesce(jsonb_agg(g order by g.group),'[]'::jsonb) from(select c as "group",count(distinct m.profile_id)::int as count from matched m,unnest(m.commodity_groups) c group by c) g) as "byCommodityGroup"
        from matched`)).rows[0]!;
      const base={...result,generatedAt:new Date().toISOString()};
      return overview
        ? catalogOverviewSchema.parse({...base,...await overviewFacts(tx,matchedSet,f,lang ?? (actor.locale === 'ru' || actor.locale === 'en' ? actor.locale : 'kk'),canReadProducts,canReadAgar,
          // The AGAR summary does not depend on the filters: without criteria `ids` is the whole current catalogue of this
          // snapshot and the roster reuses it instead of running the projection guard for each participant again.
          omitRoster?'omit':criteria.length?undefined:sql`c.profile_id=any(${sql.param(ids)}::uuid[])`,hideTier3)})
        : dashboardSchema.parse(base);
    });
  }

  /**
   * Дашборд оператора, наблюдателя и директора (OPR-31…35). Все счётчики — из проекции:
   * unresponsive остаётся на карте и в счётчиках по статусу (OPR-33), счётчики по тиру — OPR-32.
   * Кеш Valkey на 60 секунд; запись не той формы или не JSON не отдаётся и перезаписывается.
   */
  async directorSummary(auth:AuthContext,cookie:string|undefined) {
    if (auth.user.role!=='director'||auth.user.organizationType!=='imbc'||!auth.mfaPassed||!auth.responsibilityAccepted||!cookie)
      throw new ProblemException(403,'forbidden','Нет прав на это действие');
    return catalogSnapshot(this.db,this.audit,auth.user,'dashboard.director_summary','/v1/dashboard/director-summary',async(tx,grant)=>{
      if(grant?.scope!=='all'||grant.policy.can('director','dashboard.read','a_register')!=='all')
        throw new ProblemException(403,'forbidden','Нет прав на это действие');
      // Drizzle errors can include bound parameters. Never log/retain a failed query containing the BFF cookie.
      const projection=await tx.execute<{v:unknown}>(sql`select public.portal_director_overview(${auth.user.id}::uuid,${auth.user.organizationId}::uuid,${auth.sessionId}::uuid,${cookie}::text) v`)
        .then(r=>r.rows[0]?.v).catch(()=>{throw new ProblemException(503,'busy','Сводка временно недоступна');});
      if(!projection)throw new ProblemException(403,'forbidden','Нет прав на это действие');
      return directorSummarySchema.parse(projection);
    });
  }
  /**
   * OPR-02, delta v1.4: choices of the commodity type filters — active dictionary values that at least one current
   * catalogue profile offers (prototype `unique(companies.flatMap(products.type))`). Read under the catalogue's own
   * authority and snapshot; the guard runs only until the first current profile of each value.
   */
  async commodityTypesInUse(actor:AuthUser):Promise<CatalogCommodityTypes>{
    return catalogSnapshot(this.db,this.audit,actor,'catalog.search','/v1/catalog/commodity-types',async(tx,auth)=>{
      // A-01 (OBS-01): a reader without `tier.read_products` is offered only the types of the lines it may see, so a type
      // that only a hidden Tier 3 line carries is not a choice (the filter itself looks at the same visible lines).
      const hide=!auth?.policy.can(actor.role,'tier.read_products','a_register')&&await tier3LinesAvailable(tx);
      const offers=hide
        ?sql`exists(select 1 from jsonb_array_elements(${visibleCardTypes(sql`c.profile_id`,sql`c.card`)}) kind where kind->>'code'=e.code)`
        :sql`e.code=any(c.commodity_types)`;
      // LATERAL … LIMIT 1, not EXISTS: the planner would turn EXISTS into a semi-join that checks every catalogue row.
      const {rows}=await tx.execute<{code:string}>(sql`select e.code from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='commodity_type'
        cross join lateral (select 1 from catalog_visible c where ${offers} and catalog_projection_current_cached(c.profile_id) limit 1) offered
        where e.retired_at is null order by e.code`);
      return catalogCommodityTypesSchema.parse({codes:rows.map(row=>row.code)});
    });
  }
  async smeOverview(f:CatalogFilter,actor:AuthUser,lang?:Locale,omitRoster=false):Promise<CatalogOverview> {
    return this.dashboardV2(f,actor,true,lang,true,omitRoster);
  }
  async overview(f:CatalogFilter,actor:AuthUser,lang?:Locale,omitRoster=false):Promise<CatalogOverview> {
    if(!await catalogV2Available(this.db))
      throw new ProblemException(503,'busy','Обзор временно недоступен');
    return this.dashboardV2(f,actor,true,lang,false,omitRoster);
  }

  async dashboard(f?:CatalogFilter,actor?:AuthUser): Promise<Dashboard> {
    // The archived dashboard adapter has no database checkout or current actor. Its validated cache
    // remains usable in isolation; every connected runtime checks the actual schema and authority.
    if(!actor&&!('$client' in this.db)){
      const detachedCached=cachedDashboard(await this.valkey.get(DASHBOARD_CACHE_KEY).catch(()=>null));
      if(detachedCached)return detachedCached;
    }
    if(await catalogV2Available(this.db))return this.dashboardV2(f??{sort:'name',page:1,pageSize:25},actor);
    if (f) assertOverviewFiltersAllowed(f,false);
    const cached = cachedDashboard(await this.valkey.get(DASHBOARD_CACHE_KEY).catch(() => null));
    if (cached) return cached;

    const [totals] = await this.db
      .select({
        total: sql<number>`count(*)`.mapWith(Number),
        siteSurveyed: sql<number>`count(*) filter (where ${t.siteSurveyed})`.mapWith(Number),
        unifiedRegister: sql<number>`count(*) filter (where ${t.unifiedRegister})`.mapWith(Number),
        active: sql<number>`count(*) filter (where ${t.updateStatus} = 'active')`.mapWith(Number),
        outdated: sql<number>`count(*) filter (where ${t.updateStatus} = 'outdated')`.mapWith(Number),
        unresponsive: sql<number>`count(*) filter (where ${t.updateStatus} = 'unresponsive')`.mapWith(Number),
        tier1: sql<number>`count(*) filter (where ${t.tier} = 'tier_1')`.mapWith(Number),
        tier2: sql<number>`count(*) filter (where ${t.tier} = 'tier_2')`.mapWith(Number),
      })
      .from(t);
    const byRegion = await this.db
      .select({ region: t.region, count: sql<number>`count(*)`.mapWith(Number) })
      .from(t)
      .groupBy(t.region);
    const byGroup = await this.db.execute<Dashboard['byCommodityGroup'][number]>(
      sql`select g as "group", count(*)::int as count from ${t}, unnest(${t.commodityGroups}) g group by g order by g`,
    );

    const result: Dashboard = {
      total: totals?.total ?? 0,
      byRegion,
      byCommodityGroup: byGroup.rows,
      siteSurveyed: totals?.siteSurveyed ?? 0,
      unifiedRegister: totals?.unifiedRegister ?? 0,
      updateStatus: {
        active: totals?.active ?? 0,
        outdated: totals?.outdated ?? 0,
        unresponsive: totals?.unresponsive ?? 0,
      },
      tier: { tier_1: totals?.tier1 ?? 0, tier_2: totals?.tier2 ?? 0 },
      generatedAt: new Date().toISOString(),
    };
    await this.valkey
      .set(DASHBOARD_CACHE_KEY, JSON.stringify(result), 'EX', DASHBOARD_TTL_S)
      .catch((error: unknown) => this.logger.debug(`cache skip: ${String(error)}`));
    return result;
  }
}
