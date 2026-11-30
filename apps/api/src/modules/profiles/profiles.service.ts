import {
  type OwnAdataRead,
  ownAdataReadSchema,
  type OwnProfile,
  ownProfileSchema,
  PREFILL_FIELDS,
  PROFILE_SECTIONS,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { DB, type Database } from '../../database/database.module.js';
import {
  externalCheck,
  externalCheckAttempt,
  manufacturerProfiles,
  organizations,
  prefilledValue,
  profileSections,
  sectionRevisions,
} from '../../database/schema/index.js';
import { siteSurveyedPredicate } from '../site-survey/survey-state.js';
import { effectiveTier, selectedTierSql } from './profile-tier.js';

/**
 * Профиль производителя. Семь актуальных секций создаёт миграционный триггер profile_section.
 * Переходный R1-адаптер оставляет восемь пустых legacy-секций для старой версии приложения до contract.
 * Редактирование секций, полнота, отправка, разблокировка и pending changes —
 * следующие итерации (архитектура §7–8, MAN-10…96).
 */
@Injectable()
export class ProfilesService {
  constructor(@Inject(DB) private readonly db: Database) {}

  /**
   * Свой профиль производителя, только для чтения (MAN-41, MAN-46, IMBC-22). Ищется только по организации
   * сеанса (GEN-11); у организации без профиля — 404. Статус актуальности и тир — только у Verified
   * (раздел 5.5). Тир вычисляется по точным каноническим отчётам независимо от DD-видимости в каталоге.
   * Ответ не по схеме — сбой сервера (500), а не 400.
   */
  async own(organizationId: string): Promise<OwnProfile> {
    const p = manufacturerProfiles;
    const [row] = await this.db
      .select({
        profileId: p.id,
        organizationName: organizations.name,
        bin: organizations.bin,
        status: p.status,
        hasPendingChanges: p.hasPendingChanges,
        updateStatus: p.updateStatus,
        siteSurveyed: siteSurveyedPredicate(sql`${p.id}`, sql`${p.organizationId}`).mapWith(Boolean),
        selectedTier: selectedTierSql(sql`${p.id}`),
        completenessPct: p.completenessPct,
        registeredAt: p.registeredAt,
        verifiedAt: p.verifiedAt,
      })
      .from(p)
      .innerJoin(organizations, eq(organizations.id, p.organizationId))
      .where(eq(p.organizationId, organizationId))
      .limit(1);
    if (!row) throw new ProblemException(404, 'not_found', 'Профиль не найден');

    const { siteSurveyed, selectedTier, updateStatus, registeredAt, verifiedAt, ...fields } = row;
    const verified = row.status === 'verified';
    return parseResponse(
      ownProfileSchema,
      {
        ...fields,
        updateStatus: verified ? updateStatus : null,
        // Решение владельца 30.11.2026: выбор эксперта, обследование определяет уровень только до первого ручного выбора.
        tier: verified ? effectiveTier(selectedTier, siteSurveyed) : null,
        registeredAt: registeredAt.toISOString(),
        verifiedAt: verifiedAt?.toISOString() ?? null,
      },
      'свой профиль',
    );
  }

  /**
   * Чтение Adata своего профиля (MAN-06, MAN-07, IMBC-07). Профиль, проверка, попытка и значения ищутся только
   * по организации сеанса (GEN-11); у организации без профиля — 404. Нет проверки или попытки — not_requested,
   * queued и polling — waiting, иначе состояние попытки; недоступность Adata — состояние, не ошибка (EXT-04).
   * Значения — только у received. failure, poll_token, bin, value попытки и квота не выбираются, а строгая
   * схема ответа не пропустит лишний ключ. Adata не вызывается, попытка и задание не создаются.
   */
  async ownAdata(organizationId: string): Promise<OwnAdataRead> {
    const p = manufacturerProfiles;
    const a = externalCheckAttempt;
    const [row] = await this.db
      .select({ attemptId: a.id, state: a.state, requestedAt: a.requestedAt, completedAt: a.completedAt })
      .from(p)
      .leftJoin(
        externalCheck,
        and(
          eq(externalCheck.profileId, p.id),
          eq(externalCheck.organizationId, organizationId),
          eq(externalCheck.connector, 'adata'),
        ),
      )
      .leftJoin(a, eq(a.id, externalCheck.latestAttemptId))
      .where(eq(p.organizationId, organizationId))
      .limit(1);
    if (!row) throw new ProblemException(404, 'not_found', 'Профиль не найден');

    const read = (value: OwnAdataRead) => parseResponse(ownAdataReadSchema, value, 'чтение Adata');
    if (!row.attemptId || !row.state || !row.requestedAt)
      return read({ state: 'not_requested', requestedAt: null, readAt: null, fields: [] });

    const requestedAt = row.requestedAt.toISOString();
    if (row.state !== 'received') {
      const state = row.state === 'queued' || row.state === 'polling' ? 'waiting' : row.state;
      return read({ state, requestedAt, readAt: null, fields: [] });
    }

    const v = prefilledValue;
    const values = await this.db
      .select({ field: v.field, value: v.value, label: v.label, readAt: v.readAt })
      .from(v)
      .where(and(eq(v.attemptId, row.attemptId), eq(v.organizationId, organizationId), eq(v.source, 'adata')))
      .orderBy(asc(v.position));
    // Порядок показа — PREFILL_FIELDS; поле, которого Adata не вернул, в ответ не входит.
    const fields = PREFILL_FIELDS.flatMap((field) => {
      const rows = values.filter((r) => r.field === field);
      if (rows.length === 0) return [];
      return [
        {
          field,
          source: 'adata' as const,
          readAt: rows[0]!.readAt.toISOString(),
          items: rows.map(({ value, label }) => ({ value, label })),
        },
      ];
    });
    return read({ state: 'received', requestedAt, readAt: row.completedAt?.toISOString() ?? null, fields });
  }

  /**
   * Профиль Draft (MAN-03). Триггер создаёт семь актуальных секций; прежние секции ниже — R1-адаптер,
   * их не читает новый API разделов. Создаётся, когда задан пароль (NOT-23): событием Keycloak
   * или первым входом — `ManufacturerOnboardingService.onPasswordSet`. Draft виден только производителю
   * и IMBC (MAN-04). `registeredAt` — момент установки пароля (DBML). Идемпотентно.
   */
  async ensureDraft(
    organizationId: string,
    authorId: string,
    opts: { heardAboutUs?: string | null; registeredAt?: Date; outer?: Database } = {},
  ): Promise<string> {
    return (opts.outer ?? this.db).transaction(async (tx) => {
      const existing = await tx.query.manufacturerProfiles.findFirst({
        where: eq(manufacturerProfiles.organizationId, organizationId),
      });
      if (existing) return existing.id;

      const [profile] = await tx
        .insert(manufacturerProfiles)
        .values({ organizationId, heardAboutUs: opts.heardAboutUs ?? null, registeredAt: opts.registeredAt })
        .onConflictDoNothing({ target: manufacturerProfiles.organizationId })
        .returning({ id: manufacturerProfiles.id });
      if (!profile) {
        const raced = await tx.query.manufacturerProfiles.findFirst({
          where: eq(manufacturerProfiles.organizationId, organizationId),
        });
        return raced!.id;
      }

      for (const kind of PROFILE_SECTIONS) {
        const [section] = await tx
          .insert(profileSections)
          .values({ profileId: profile.id, kind })
          .returning({ id: profileSections.id });
        const [revision] = await tx
          .insert(sectionRevisions)
          .values({ sectionId: section!.id, number: 1, authorId })
          .returning({ id: sectionRevisions.id });
        await tx
          .update(profileSections)
          .set({ workingRevisionId: revision!.id })
          .where(eq(profileSections.id, section!.id));
      }
      return profile.id;
    });
  }
}
