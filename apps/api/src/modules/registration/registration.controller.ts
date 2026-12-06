import {localizedNdaText,ndaLocale} from './portal-nda-store.js';
import {
  checkBin,
  loginEmailSchema,
  registrationRequestSchema,
  registrationTermsSchema,
  type RegistrationTerms,
} from '@imbc/contracts';
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { and, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { isIP } from 'node:net';
import type { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded } from '../../database/lock-waits.js';
import { manufacturerRegistration, ndaVersion, organizations, userAccounts } from '../../database/schema/index.js';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES } from '../../jobs/queues.js';
import { Public } from '../auth/guards.js';
import { IdentityProvisioningService, provisioningConflict } from '../auth/identity-provisioning.service.js';
import { AuthRateLimitService } from '../auth/rate-limit.service.js';
import { manufacturerRegistrationInstalled } from '../profiles/organization-source-name.js';
import { recordAccountNdaAcceptance } from './nda-evidence.js';

const ndaUnavailable = () =>
  new ProblemException(503, 'nda_unavailable', 'Регистрация временно недоступна. Попробуйте позже.');
const registrationUnavailable = () =>
  new ProblemException(503, 'identity_unavailable', 'Регистрация временно недоступна. Попробуйте снова.');

/**
 * Текущая версия NDA для формы и для регистрации — одно условие: нет текущей или её текст пуст
 * (одни пробелы) — принимать нечего, `503 nda_unavailable` (MAN-01, FC-02).
 */
async function currentNda(db: Database, locale?:unknown): Promise<{ version: number; body: string }> {
  const [current] = await db
    .select({ id:ndaVersion.id,version: ndaVersion.versionNumber, body: ndaVersion.body })
    .from(ndaVersion)
    .where(eq(ndaVersion.isCurrent, true));
  if (!current || !current.body.trim()) throw ndaUnavailable();
  return {version:current.version,body:locale===undefined?current.body:await localizedNdaText(db,current.id,locale,current.body)};
}
const ndaVersionChanged = () =>
  new ProblemException(409, 'nda_version_changed', 'Текст NDA обновлён', 'Прочитайте новую версию и примите её снова');

/**
 * Адрес запроса для записи принятия NDA (FC-02). `req.ip` — адрес, который добавил прокси (`trust proxy` 1),
 * а не значение клиента из X-Forwarded-For. Без адреса, который примет `inet`, регистрация не идёт.
 */
function requestIp(req: Request): string | null {
  const ip = req.ip;
  return ip && isIP(ip) !== 0 && !ip.includes('%') ? ip : null;
}

const binExists = () =>
  new ProblemException(409, 'bin_exists', 'Компания с этим БИН уже зарегистрирована', 'Обратитесь в IMBC');

/**
 * Manufacturer registration, v1.4 MAN-01…03 / NOT-23 (owner's ruling 06.12.2026: BIN and phone, no legal name). An
 * exact BIN + login retry may resend an unfinished initial invitation; it never creates consent, changes an account,
 * or resets a migrated profile.
 */
@ApiTags('registration')
@Controller('v1/registrations')
export class RegistrationController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(QUEUE) private readonly queue: PgBoss,
    private readonly provisioning: IdentityProvisioningService,
    private readonly audit: AuditService,
    private readonly rates: AuthRateLimitService,
  ) {}

  /** Текст текущей версии NDA для формы (MAN-01): только номер и текст. */
  @Public()
  @Get('terms')
  async terms(@Req() req: Request): Promise<RegistrationTerms> {
    await this.rates.enforce('registration-terms-ip', req.ip ?? 'unknown', 120, 3600);
    return parseResponse(registrationTermsSchema, { nda: await currentNda(this.db,ndaLocale(req.query?.locale)) }, 'условия регистрации');
  }

  @Public()
  @Post()
  @HttpCode(202)
  async register(@Body() body: unknown, @Req() req: Request) {
    const input = parseOrThrow(registrationRequestSchema, body);
    await this.rates.enforce('registration-ip', req.ip ?? 'unknown', 20, 3600);
    const bin = checkBin(input.bin);
    if (!bin.valid) {
      throw new ProblemException(
        400,
        `bin_${bin.reason}`,
        'БИН указан неверно',
        'БИН — 12 цифр с верным контрольным разрядом',
      );
    }
    const ip = requestIp(req);
    if (!ip) throw registrationUnavailable();

    // Форма показала одну версию NDA, а текущей стала другая: отказ до Keycloak (FC-02).
    if ((await currentNda(this.db)).version !== input.ndaVersion) throw ndaVersionChanged();

    try {
      await this.provisioning.provisionRegistration(
        { email: input.email, firstName: null, locale: input.locale },
        bin.bin,
        async (tx) => {
          // Lookups occur after the BIN advisory lock. Mutable identity fields stay locked through enqueue.
          const [org] = await tx.select().from(organizations).where(eq(organizations.bin, bin.bin)).for('share');
          if (org) {
            const [account] = await tx
              .select()
              .from(userAccounts)
              .where(eq(userAccounts.organizationId, org.id))
              .for('update');
            if (
              org.type !== 'manufacturer' ||
              !account ||
              account.role !== 'manufacturer' ||
              account.email.toLowerCase() !== input.email ||
              account.state !== 'invited' ||
              !account.idpSubject ||
              account.lastSignInAt !== null ||
              account.credentialsChangedAt !== null ||
              account.inactiveSince !== null
            )
              throw binExists();
            return { subject: account.idpSubject, email: account.email };
          }
          const [emailTaken] = await tx
            .select({ id: userAccounts.id })
            .from(userAccounts)
            .where(sql`lower(${userAccounts.email}) = ${input.email}`);
          if (emailTaken) throw new ProblemException(409, 'email_exists', 'Этот email уже используется');
          return null;
        },
        async (tx, subject) => {
          // Чужая транзакция на строке версии не держит регистрацию: отказ — 503 после удаления пользователя IdP.
          await boundLockWaits(tx);
          // Версия сверяется ещё раз под блокировкой: смена текущей версии ждёт фиксации регистрации.
          // Пусто под блокировкой — версию сменили, пока ждали (текущая была проверена до Keycloak).
          const [accepted] = await tx
            .select({ id: ndaVersion.id, versionNumber: ndaVersion.versionNumber, body: ndaVersion.body })
            .from(ndaVersion)
            .where(eq(ndaVersion.isCurrent, true))
            .for('share');
          if (accepted?.versionNumber !== input.ndaVersion) throw ndaVersionChanged();
          if (!accepted.body.trim()) throw ndaUnavailable();

          // MAN-01 (решение 06.12.2026), MAN-06: названия в форме нет. Временное название организации — почта-логин
          // компании (MAN-05): её уже видят все, кому видно название (администратор — в списке аккаунтов, SME — в
          // профиле), она уникальна и понятна сотруднику. Не БИН: администратор не видит БИН и данные профиля
          // (ADM-06). Название из старой сборки формы (NFR-06) — тоже временное. Первое юридическое название из
          // e-Ondiris или Adata заменяет его после создания профиля (organization-source-name.ts).
          const [org] = await tx
            .insert(organizations)
            .values({ type: 'manufacturer', name: input.companyName ?? input.email, bin: bin.bin })
            .returning({ id: organizations.id });
          // Три согласия MAN-01 — одним временем; принятие NDA ждёт профиля у аккаунта (FC-02).
          const [account] = await tx
            .insert(userAccounts)
            .values({
              organizationId: org!.id,
              email: input.email,
              role: 'manufacturer',
              idpSubject: subject,
              locale: input.locale,
              platformTermsAcceptedAt: sql`now()`,
              personalDataAcceptedAt: sql`now()`,
              registrationNdaVersionId: accepted.id,
              registrationNdaAcceptedAt: sql`now()`,
              registrationIp: ip,
              registrationHeardAboutUs: input.heardAboutUs,
            })
            .returning();
          // Телефон заявки (E.164 из контракта; старая сборка формы его не шлёт, NFR-06) и отметка временного
          // названия (manufacturer_registration, миграция 0130). До миграции 0130 строки нет (NFR-06).
          if (await manufacturerRegistrationInstalled(tx))
            await tx
              .insert(manufacturerRegistration)
              .values({ organizationId: org!.id, phone: input.phone ?? null, nameSource: 'registration' });
          const consent = await recordAccountNdaAcceptance(tx, {
            accountId: account!.id,
            organizationId: org!.id,
            ndaVersionId: accepted.id,
            acceptedAt: account!.registrationNdaAcceptedAt!,
            ip,
          });
          await this.audit.record(
            {
              userId: account!.id,
              organizationId: org!.id,
              action: 'nda.accepted',
              objectType: 'account_nda_acceptance',
              objectId: consent.acceptance.id,
              diff: { version: accepted.versionNumber },
              isAccountEvent: true,
              ip,
            },
            tx,
          );
          await this.audit.record(
            {
              userId: account!.id,
              organizationId: org!.id,
              action: 'registration.created',
              objectType: 'organization',
              objectId: org!.id,
              diff: { ndaVersion: accepted.versionNumber },
              isAccountEvent: true,
              ip,
            },
            tx,
          );
        },
      );
    } catch (error) {
      if (lockWaitExceeded(error)) throw registrationUnavailable();
      const conflict = provisioningConflict(error);
      if (conflict === 'email_exists') throw new ProblemException(409, conflict, 'Этот email уже используется');
      if (conflict === 'bin_exists') throw binExists();
      throw error;
    }

    return { status: 'password_email_queued' };
  }

  @Public()
  @Post('resend')
  @HttpCode(202)
  async resend(@Body() body: unknown, @Req() req: Request) {
    const { email } = parseOrThrow(z.object({ email: loginEmailSchema }), body);
    await this.rates.enforce('invitation-resend-ip', req.ip ?? 'unknown', 20, 3600);
    if (await this.rates.allow('invitation-resend-email', email, 1, 60)) {
      const account = await this.db.query.userAccounts.findFirst({
        where: and(sql`lower(${userAccounts.email}) = ${email}`, eq(userAccounts.state, 'invited')),
      });
      if (account?.idpSubject)
        await this.queue.send(
          QUEUES.sendPasswordEmail,
          { subject: account.idpSubject },
          { singletonKey: account.idpSubject, singletonSeconds: 60 },
        );
    }
    // Same status and body for existing, unknown, active and throttled addresses.
    return { status: 'password_email_queued' };
  }
}
