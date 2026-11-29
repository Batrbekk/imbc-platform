import {renewalRequired} from '../registration/portal-nda-store.js';
import {readRuntimeSettings,bindUploadPolicy} from '../admin/runtime-settings.js';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits } from '../../database/lock-waits.js';
import {
  organizations,
  authSecurityEvents,
  revokedIdpSessions,
  auditEntries,
  otpCodes,
  responsibilityAcceptances,
  sessions,
  trustedDevices,
  userAccounts,
} from '../../database/schema/index.js';
import type { AuthContext } from './auth.types.js';
import { randomToken, sha256, sixDigitCode } from './crypto.js';
import { DEVELOPMENT_OTP_CODE, DEVELOPMENT_OTP_HASH_PREFIX, otpDeliveryFor } from './development-otp.js';
import { ProblemException } from '../../common/problem.js';

/** Параметры входа из спецификации (AUTH-03, AUTH-05) и ADR-20. */
export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const ABSOLUTE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
export const TRUSTED_DEVICE_MS = 30 * 24 * 60 * 60 * 1000;
export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_MS = 60 * 1000;
export const RESPONSIBILITY_TEXT_VERSION = '1';
/**
 * Допуск расхождения часов при возврате из inactive (AUTH-07): `inactive_since` — часы платформы, время
 * пароля — часы Keycloak. Пароль, заданный за минуту до перехода, тоже возвращает: человек только что
 * подтвердил владение ящиком или паролем. Отказ тому, кто сменил пароль после перехода, недопустим.
 */
export const REACTIVATION_CLOCK_SKEW_MS = 60_000;

// This decision belongs to this resolved request, never to a cookie or cached session.
type ManufacturerPortalState = { initialNdaRequired: boolean; published: boolean; expanded: boolean | null };
const ownOrganizationNames = new WeakMap<AuthContext,string>();
export const currentOrganizationName = (auth:AuthContext)=>ownOrganizationNames.get(auth);
const manufacturerStates = new WeakMap<AuthContext, ManufacturerPortalState>();
const forecastEditors=new WeakSet<AuthContext>();
export const hasForecastDocuments=(a:AuthContext)=>forecastEditors.has(a);
const editors=new WeakSet<AuthContext>();
export const hasPortalNdaEditor=(auth:AuthContext)=>editors.has(auth);
const renewals = new WeakSet<AuthContext>();
export const isRenewalPending = (auth:AuthContext) => renewals.has(auth);
export const isInitialNdaPending = (auth: AuthContext): boolean => renewals.has(auth)||manufacturerStates.get(auth)?.initialNdaRequired === true;
export function manufacturerProfilePublished(auth: AuthContext): boolean | undefined {
  const state = manufacturerStates.get(auth);
  return state?.initialNdaRequired ? undefined : state?.published;
}

export function manufacturerExtendedAccess(auth: AuthContext): boolean | undefined {
  const state = manufacturerStates.get(auth);
  return state?.initialNdaRequired ? undefined : state?.expanded ?? undefined;
}
@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async findAccountForLogin(subject: string, email: string | null, emailVerified: boolean) {
    if (!emailVerified || !email) return undefined;
    const bySubject = await this.db.query.userAccounts.findFirst({ where: eq(userAccounts.idpSubject, subject) });
    if (bySubject) return bySubject.email.toLowerCase() === email.toLowerCase() ? bySubject : undefined;
    // Email fallback exists only for seeded/migrated accounts not yet bound to an IdP subject.
    return this.db.query.userAccounts.findFirst({
      where: and(isNull(userAccounts.idpSubject), sql`lower(${userAccounts.email}) = lower(${email})`),
    });
  }

  async markSignedIn(userId: string, subject: string) {
    const [account] = await this.db
      .update(userAccounts)
      .set({
        idpSubject: subject,
        lastSignInAt: new Date(),
        state: sql`case when ${userAccounts.state} = 'invited' then 'active'::account_state else ${userAccounts.state} end`,
      })
      .where(
        and(
          eq(userAccounts.id, userId),
          inArray(userAccounts.state, ['invited', 'active']),
          or(isNull(userAccounts.idpSubject), eq(userAccounts.idpSubject, subject)),
        ),
      )
      .returning();
    return account;
  }

  async isTrustedDevice(userId: string, deviceToken: string | undefined): Promise<boolean> {
    if (!deviceToken) return false;
    const row = await this.db.query.trustedDevices.findFirst({
      where: and(
        eq(trustedDevices.userId, userId),
        eq(trustedDevices.deviceHash, sha256(deviceToken)),
        gt(trustedDevices.expiresAt, new Date()),
      ),
    });
    return Boolean(row);
  }

  async trustDevice(userId: string, sessionId: string): Promise<{ token: string; expiresAt: Date } | null> {
    return this.db.transaction(async (tx) => {
      const [account] = await tx.select().from(userAccounts).where(eq(userAccounts.id, userId)).for('update');
      const entry = await tx.query.sessions.findFirst({
        where: and(eq(sessions.id, sessionId), eq(sessions.userId, userId)),
      });
      if (!account || account.state !== 'active' || !entry?.mfaPassed || entry.authVersion !== account.authVersion)
        return null;
      const token = randomToken();
      const expiresAt = new Date(Date.now() + TRUSTED_DEVICE_MS);
      await tx.insert(trustedDevices).values({ userId, deviceHash: sha256(token), expiresAt });
      return { token, expiresAt };
    });
  }

  async create(input: {
    userId: string;
    authVersion: number;
    deviceToken?: string;
    idToken: string | null;
    idpSessionId: string | null;
    idpAuthTime: Date;
    ip: string | null;
    userAgent: string | null;
  }): Promise<{ token: string; id: string; mfaPassed: boolean }> {
    return this.db.transaction(async (tx) => {
      if (!input.idpSessionId) throw new ProblemException(401, 'session_expired', 'Войдите снова');
      // Same lock as backchannel logout prevents a callback from resurrecting a revoked sid.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`idp-sid:${input.idpSessionId}`}, 0))`);
      const [account] = await tx.select().from(userAccounts).where(eq(userAccounts.id, input.userId)).for('update');
      const revoked = await tx.query.revokedIdpSessions.findFirst({
        where: eq(revokedIdpSessions.sid, input.idpSessionId),
      });
      if (
        !account ||
        account.state !== 'active' ||
        revoked ||
        input.idpAuthTime.getTime() + ABSOLUTE_TIMEOUT_MS <= Date.now() ||
        (account.credentialsChangedAt &&
          input.idpAuthTime.getTime() < Math.floor(account.credentialsChangedAt.getTime() / 1000) * 1000) ||
        (account.idpLoggedOutAt && input.idpAuthTime <= account.idpLoggedOutAt)
      ) {
        throw new ProblemException(401, 'session_expired', 'Войдите снова');
      }
      const device = input.deviceToken
        ? await tx.query.trustedDevices.findFirst({
            where: and(
              eq(trustedDevices.userId, input.userId),
              eq(trustedDevices.deviceHash, sha256(input.deviceToken)),
              gt(trustedDevices.expiresAt, new Date()),
            ),
          })
        : undefined;
      const mfaPassed = Boolean(device);
      const token = randomToken();
      const [row] = await tx
        .insert(sessions)
        .values({
          tokenHash: sha256(token),
          userId: input.userId,
          authVersion: account.authVersion,
          mfaPassed,
          idTokenHint: input.idToken,
          idpSessionId: input.idpSessionId,
          idpAuthTime: input.idpAuthTime,
          expiresAt: new Date(Math.min(Date.now(), input.idpAuthTime.getTime()) + ABSOLUTE_TIMEOUT_MS),
          ip: input.ip,
          userAgent: input.userAgent?.slice(0, 512) ?? null,
        })
        .returning({ id: sessions.id });
      return { token, id: row!.id, mfaPassed };
    });
  }

  /** Загружает сеанс; учитывает бездействие, абсолютный срок, auth_version и состояние аккаунта. */
  async resolve(token: string | undefined, touchIdle = true): Promise<AuthContext | null> {
    return token ? (await this.resolveByHash(this.db, sha256(token), undefined, touchIdle))?.auth ?? null : null;
  }

  /**
   * Revalidate the original cookie and keep auth facts stable during a brief database-only handoff.
   * The caller receives the result only after the transaction commits.
   * No refresh, session deletion, provider calls or file reads while holding these locks.
   */
  async withCurrentSession<T>(
    token: string | undefined,
    original: AuthContext,
    use: (current: AuthContext, tx: Database, unexpired: () => boolean) => Promise<T>,
  ): Promise<T | null> {
    if (!token) return null;
    return this.db.transaction(async (tx) => {
      await boundLockWaits(tx);
      const current = await this.lockCurrentSession(tx, token, original);
      return current ? use(current.auth, tx, current.unexpired) : null;
    }, { isolationLevel: 'read committed' });
  }

  /** Revalidate and stabilize the original cookie and account inside an existing database-only transaction. */
  async lockCurrentSession(
    tx: Database, token: string | undefined, original: AuthContext,
  ): Promise<{ auth: AuthContext; unexpired: () => boolean } | null> {
    if (!token) return null;
    const hash = sha256(token);
    const [hint] = await tx.select({ sid: sessions.idpSessionId }).from(sessions).where(and(
      eq(sessions.id, original.sessionId), eq(sessions.userId, original.user.id), eq(sessions.tokenHash, hash),
    ));
    if (!hint?.sid) return null;
    // Same advisory lock and account -> session order used by the auth writers.
    await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${`idp-sid:${hint.sid}`}, 0))`);
    const [account] = await tx.select({ id: userAccounts.id }).from(userAccounts)
      .innerJoin(organizations, eq(organizations.id, userAccounts.organizationId))
      .where(and(eq(userAccounts.id, original.user.id), eq(organizations.id, original.user.organizationId)))
      .for('share', { of: [userAccounts, organizations] });
    if (!account) return null;
    const current = await this.resolveByHash(tx, hash, { id: original.sessionId, user: original.user.id, sid: hint.sid });
    return current ? { auth: current.auth, unexpired: () => Date.now() < current.validUntil } : null;
  }

  private async resolveByHash(
    db: Database,
    tokenHash: string,
    locked?: { id: string; user: string; sid: string },
    touchIdle = true,
  ): Promise<{ auth: AuthContext; validUntil: number } | null> {
    const query = db
      .select({
        sessionId: sessions.id,
        mfaPassed: sessions.mfaPassed,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        sessionAuthVersion: sessions.authVersion,
        userId: userAccounts.id,
        email: userAccounts.email,
        fullName: userAccounts.fullName,
        role: userAccounts.role,
        state: userAccounts.state,
        locale: userAccounts.locale,
        authVersion: userAccounts.authVersion,
        credentialsChangedAt: userAccounts.credentialsChangedAt,
        idpAuthTime: sessions.idpAuthTime,
        idpSessionId: sessions.idpSessionId,
        idpLoggedOutAt: userAccounts.idpLoggedOutAt,
        organizationId: organizations.id,
        organizationType: organizations.type,
        organizationName: organizations.name,
      })
      .from(sessions)
      .innerJoin(userAccounts, eq(userAccounts.id, sessions.userId))
      .innerJoin(organizations, eq(organizations.id, userAccounts.organizationId))
      .where(and(
        eq(sessions.tokenHash, tokenHash),
        locked ? and(eq(sessions.id, locked.id), eq(sessions.userId, locked.user), eq(sessions.idpSessionId, locked.sid)) : undefined,
      ))
      .limit(1);
    const [row] = await (locked ? query.for('share', { of: sessions }) : query);
    if (!row) return null;

    const sidRevoked = row.idpSessionId
      ? await db.query.revokedIdpSessions.findFirst({ where: eq(revokedIdpSessions.sid, row.idpSessionId) })
      : true;
    const policy = await readRuntimeSettings(db);
    const idleMs=policy.idleMinutes*60_000;
    const now = new Date();
    const idleExpired = now.getTime() - row.lastSeenAt.getTime() >= idleMs;
    const revoked =
      row.sessionAuthVersion !== row.authVersion ||
      row.state !== 'active' ||
      !row.idpAuthTime ||
      Boolean(sidRevoked) ||
      (row.idpLoggedOutAt !== null && row.idpAuthTime !== null && row.idpAuthTime <= row.idpLoggedOutAt) ||
      (row.credentialsChangedAt !== null &&
        (row.idpAuthTime === null ||
          row.idpAuthTime.getTime() < Math.floor(row.credentialsChangedAt.getTime() / 1000) * 1000));
    if (idleExpired || row.expiresAt <= now || revoked) {
      if (!locked) await db.delete(sessions).where(eq(sessions.id, row.sessionId));
      return null;
    }
    // Продлеваем бездействие не чаще раза в минуту, чтобы не писать на каждый запрос.
    if (!locked && touchIdle && now.getTime() - row.lastSeenAt.getTime() > 60_000) {
      await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.sessionId));
    }

    const acceptance = db.select({ userId: responsibilityAcceptances.userId }).from(responsibilityAcceptances)
      .where(and(
        eq(responsibilityAcceptances.userId, row.userId),
        eq(responsibilityAcceptances.textVersion, RESPONSIBILITY_TEXT_VERSION),
      )).limit(1);
    const [accepted] = await (locked ? acceptance.for('share') : acceptance);

    const auth: AuthContext = {
      sessionId: row.sessionId,
      mfaPassed: row.mfaPassed,
      responsibilityAccepted: Boolean(accepted),
      user: {
        id: row.userId,
        email: row.email,
        fullName: row.fullName,
        role: row.role,
        locale: row.locale,
        organizationId: row.organizationId,
        organizationType: row.organizationType,
      },
    };
    if (auth.mfaPassed && auth.responsibilityAccepted) {
      ownOrganizationNames.set(auth, row.organizationName);
      const caps = (await db.execute<{ nda: boolean; forecast: boolean; lifecycle: boolean }>(sql`
        select to_regclass('public.portal_nda_document') is not null as nda,
               to_regclass('public.portal_forecast_release') is not null as forecast,
               to_regprocedure('public.manufacturer_portal_lifecycle(uuid,uuid)') is not null as lifecycle
      `)).rows[0]!;
      if (row.role === 'manufacturer' && row.organizationType === 'manufacturer') {
        const profile = await this.manufacturerPortalState(db, row.userId, row.organizationId, caps.lifecycle);
        manufacturerStates.set(auth, profile ?? { initialNdaRequired: false, published: false, expanded: caps.lifecycle ? false : null });
      }
      if(caps?.nda){if(row.role==='administrator'&&row.organizationType==='imbc')editors.add(auth);
        if(await renewalRequired(db,row.userId,row.organizationId,row.role==='manufacturer')) renewals.add(auth);}
      if(caps?.forecast && (row.role==='manufacturer'||row.role==='expert'||row.role==='administrator'||row.role==='director'))forecastEditors.add(auth);
    }
    if(!locked) bindUploadPolicy(auth,db);
    return { auth, validUntil: Math.min(row.expiresAt.getTime(), row.lastSeenAt.getTime() + idleMs) };
  }

  /** One lookup of the account's own profile: verified publication enables menu links.
   * An older linked NDA satisfies first sign-in; the forecast and STR endpoints check the current version. */
  private async manufacturerPortalState(db: Database, accountId: string, organizationId: string, hasLifecycle: boolean) {
    // Until 0074 the menu only had the publication flag. PostgreSQL resolves even unexecuted CASE branches.
    const expanded = hasLifecycle
      ? sql`public.manufacturer_portal_lifecycle(p.id,p.organization_id) in ('verified','pending_changes')`
      : sql`null::boolean`;
    const [profile] = (await db.execute<ManufacturerPortalState>(sql`
      select p.status='verified' and p.verified_at is not null as published,
        ${expanded} as expanded,
        p.migrated and not exists(select 1 from account_nda_acceptance a
          where a.user_account_id=${accountId} and a.organization_id=p.organization_id and (
            exists(select 1 from nda_acceptance n where n.account_nda_acceptance_id=a.id
              and n.profile_id=p.id and n.organization_id=p.organization_id and n.nda_version_id=a.nda_version_id)
            or exists(select 1 from nda_acceptance_bridge b where b.account_nda_acceptance_id=a.id
              and b.profile_id=p.id and b.organization_id=p.organization_id and b.nda_version_id=a.nda_version_id)
          )) as "initialNdaRequired"
      from manufacturer_profile p where p.organization_id=${organizationId}
    `)).rows;
    return profile;
  }

  async destroy(sessionId: string): Promise<string | null> {
    const [row] = await this.db
      .delete(sessions)
      .where(eq(sessions.id, sessionId))
      .returning({ idToken: sessions.idTokenHint });
    return row?.idToken ?? null;
  }

  async logoutToken(sessionId: string): Promise<string | null> {
    const row = await this.db.query.sessions.findFirst({ where: eq(sessions.id, sessionId) });
    return row?.idTokenHint ?? null;
  }

  async issueOtp(
    sessionId: string,
    userId: string,
  ): Promise<
    | {
        issued: true;
        id: string;
        code: string;
        expiresAt: Date;
        retryAfter: number;
        delivery: 'email' | 'development_code';
      }
    | { issued: false; reason: 'not_required'; retryAfter: number }
    | { issued: false; reason: 'too_soon'; retryAfter: number; codeActive: boolean }
  > {
    return this.db.transaction(async (tx) => {
      // Account lock serializes issuance across all sessions and API replicas.
      const [account] = await tx.select().from(userAccounts).where(eq(userAccounts.id, userId)).for('update');
      const [session] = await tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
      if (
        !account ||
        account.state !== 'active' ||
        !session ||
        session.mfaPassed ||
        session.authVersion !== account.authVersion
      )
        return { issued: false, reason: 'not_required', retryAfter: 0 };
      const retryAfter = account.lastOtpIssuedAt
        ? Math.ceil((account.lastOtpIssuedAt.getTime() + OTP_RESEND_MS - Date.now()) / 1000)
        : 0;
      if (retryAfter > 0) {
        // AUTH-03: a code is bound to the sign-in that requested it. Within the resend pause a second
        // sign-in gets no code of its own; say so, so the screen does not invite the earlier e-mail.
        const current = await tx.query.otpCodes.findFirst({
          where: eq(otpCodes.sessionId, sessionId),
          orderBy: desc(otpCodes.createdAt),
        });
        const codeActive =
          !!current && !current.consumedAt && current.expiresAt > new Date() && current.attempts < OTP_MAX_ATTEMPTS;
        return { issued: false, reason: 'too_soon', retryAfter, codeActive };
      }
      await tx
        .update(otpCodes)
        .set({ consumedAt: new Date() })
        .where(
          and(
            inArray(
              otpCodes.sessionId,
              tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)),
            ),
            isNull(otpCodes.consumedAt),
          ),
        );
      const delivery = otpDeliveryFor(this.env, account);
      const code = delivery === 'development_code' ? DEVELOPMENT_OTP_CODE : sixDigitCode();
      const prefix = delivery === 'development_code' ? DEVELOPMENT_OTP_HASH_PREFIX : '';
      const createdAt = new Date();
      const expiresAt = new Date(Date.now() + OTP_TTL_MS);
      const [row] = await tx
        .insert(otpCodes)
        .values({ sessionId, codeHash: prefix + sha256(`${sessionId}:${code}`), expiresAt, createdAt })
        .returning({ id: otpCodes.id });
      await tx.update(userAccounts).set({ lastOtpIssuedAt: createdAt }).where(eq(userAccounts.id, userId));
      return { issued: true, id: row!.id, code, expiresAt, delivery, retryAfter: OTP_RESEND_MS / 1000 };
    });
  }

  async discardUndeliveredOtp(id: string, userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.select({ id: userAccounts.id }).from(userAccounts).where(eq(userAccounts.id, userId)).for('update');
      const [removed] = await tx
        .delete(otpCodes)
        .where(and(eq(otpCodes.id, id), isNull(otpCodes.consumedAt)))
        .returning();
      if (removed)
        await tx
          .update(userAccounts)
          .set({ lastOtpIssuedAt: null })
          .where(and(eq(userAccounts.id, userId), eq(userAccounts.lastOtpIssuedAt, removed.createdAt)));
    });
  }

  async verifyOtp(sessionId: string, userId: string, code: string): Promise<'ok' | 'invalid' | 'expired' | 'locked'> {
    return this.db.transaction(async (tx) => {
      const [account] = await tx.select().from(userAccounts).where(eq(userAccounts.id, userId)).for('update');
      const [session] = await tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
      if (
        !account ||
        account.state !== 'active' ||
        !session ||
        session.mfaPassed ||
        session.authVersion !== account.authVersion
      )
        return 'expired';
      // Inspect the latest code even when consumed; never fall back to older codes.
      const current = await tx.query.otpCodes.findFirst({
        where: eq(otpCodes.sessionId, sessionId),
        orderBy: desc(otpCodes.createdAt),
      });
      if (!current || current.consumedAt || current.expiresAt <= new Date()) return 'expired';
      const developmentCode = current.codeHash.startsWith(DEVELOPMENT_OTP_HASH_PREFIX);
      if (developmentCode && otpDeliveryFor(this.env, account) !== 'development_code') {
        // A role/configuration change cannot leave an already issued fixed code usable.
        await tx.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, current.id));
        return 'expired';
      }
      if (current.attempts >= OTP_MAX_ATTEMPTS) return 'locked';
      const prefix = developmentCode ? DEVELOPMENT_OTP_HASH_PREFIX : '';
      if (current.codeHash !== prefix + sha256(`${sessionId}:${code}`)) {
        await tx
          .update(otpCodes)
          .set({ attempts: sql`${otpCodes.attempts} + 1` })
          .where(eq(otpCodes.id, current.id));
        return current.attempts + 1 >= OTP_MAX_ATTEMPTS ? 'locked' : 'invalid';
      }
      await tx
        .update(otpCodes)
        .set({ consumedAt: new Date(), attempts: sql`${otpCodes.attempts} + 1` })
        .where(eq(otpCodes.id, current.id));
      await tx.update(sessions).set({ mfaPassed: true }).where(eq(sessions.id, sessionId));
      return 'ok';
    });
  }

  async backchannelLogout(claims: { jti: string; iat: number; sid?: string; sub?: string }): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (claims.sid)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`idp-sid:${claims.sid}`}, 0))`);
      const inserted = await tx
        .insert(authSecurityEvents)
        .values({ eventKey: `logout:${sha256(claims.jti)}` })
        .onConflictDoNothing()
        .returning();
      if (!inserted.length) return;
      if (claims.sid) {
        await tx
          .insert(revokedIdpSessions)
          .values({ sid: claims.sid, expiresAt: new Date(Date.now() + 24 * 3600000) })
          .onConflictDoNothing();
        const conditions = [eq(sessions.idpSessionId, claims.sid)];
        if (claims.sub) {
          const account = await tx.query.userAccounts.findFirst({ where: eq(userAccounts.idpSubject, claims.sub) });
          if (!account) return;
          conditions.push(eq(sessions.userId, account.id));
        }
        await tx.delete(sessions).where(and(...conditions));
      } else if (claims.sub) {
        const [account] = await tx
          .select()
          .from(userAccounts)
          .where(eq(userAccounts.idpSubject, claims.sub))
          .for('update');
        if (account) {
          const cutoff = new Date(claims.iat * 1000);
          if (!account.idpLoggedOutAt || account.idpLoggedOutAt < cutoff) {
            await tx.update(userAccounts).set({ idpLoggedOutAt: cutoff }).where(eq(userAccounts.id, account.id));
          }
          await tx
            .delete(sessions)
            .where(
              and(eq(sessions.userId, account.id), or(isNull(sessions.idpAuthTime), lte(sessions.idpAuthTime, cutoff))),
            );
        }
      }
    });
  }

  async revokeForPasswordChange(subject: string, at: Date, eventKey: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const inserted = await tx.insert(authSecurityEvents).values({ eventKey }).onConflictDoNothing().returning();
      if (!inserted.length) return;
      // Password changes touch neither the account key nor its identity foreign keys.
      // Let an in-flight notification journal take KEY SHARE while this event queues reactivation.
      const [account] = await tx.select().from(userAccounts).where(eq(userAccounts.idpSubject, subject))
        .for('no key update');
      if (!account || (account.credentialsChangedAt && account.credentialsChangedAt >= at)) return;
      const authVersion = account.authVersion + 1;
      const authCutoff = new Date(Math.floor(at.getTime() / 1000) * 1000);
      await tx
        .delete(sessions)
        .where(
          and(
            eq(sessions.userId, account.id),
            or(lte(sessions.createdAt, at), isNull(sessions.idpAuthTime), lt(sessions.idpAuthTime, authCutoff)),
          ),
        );
      // Revoke all trust, including devices issued by a stale session during the polling lag.
      await tx.delete(trustedDevices).where(eq(trustedDevices.userId, account.id));
      // A fresh login after the password change remains valid when its event is polled later.
      await tx.update(sessions).set({ authVersion }).where(eq(sessions.userId, account.id));
      await tx
        .update(userAccounts)
        .set({ authVersion, credentialsChangedAt: at })
        .where(eq(userAccounts.id, account.id));
      await this.reactivate(tx, account.id, at, 'password_event');
      await tx.insert(auditEntries).values({
        userId: account.id,
        organizationId: account.organizationId,
        action: 'auth.credentials_changed',
        objectType: 'account',
        objectId: account.id,
        isAccountEvent: true,
      });
    });
  }

  /**
   * Возврат из inactive новым паролем (AUTH-07): пароль задан не раньше `inactive_since` (с допуском
   * `REACTIVATION_CLOCK_SKEW_MS`). Правило одно для события пароля (worker) и входа (callback): кто первый,
   * тот возвращает и пишет `account.reactivated { via }`, второй ничего не пишет. true — аккаунт active.
   */
  async reactivateAfterReset(
    accountId: string,
    passwordSetAt: Date,
    via: 'sign_in' | 'password_event',
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await boundLockWaits(tx);
      if (await this.reactivate(tx, accountId, passwordSetAt, via)) return true;
      const [account] = await tx
        .select({ state: userAccounts.state })
        .from(userAccounts)
        .where(eq(userAccounts.id, accountId));
      return account?.state === 'active';
    });
  }

  private async reactivate(
    tx: Database,
    accountId: string,
    passwordSetAt: Date,
    via: 'sign_in' | 'password_event',
  ): Promise<boolean> {
    // UPDATE ждёт блокировку строки и проверяет условие заново: одновременный второй вызов ничего не находит.
    const [account] = await tx
      .update(userAccounts)
      .set({ state: 'active', inactiveSince: null })
      .where(
        and(
          eq(userAccounts.id, accountId),
          eq(userAccounts.state, 'inactive'),
          lte(userAccounts.inactiveSince, new Date(passwordSetAt.getTime() + REACTIVATION_CLOCK_SKEW_MS)),
        ),
      )
      .returning({ organizationId: userAccounts.organizationId });
    if (!account) return false;
    await tx.insert(auditEntries).values({
      userId: accountId,
      organizationId: account.organizationId,
      action: 'account.reactivated',
      objectType: 'account',
      objectId: accountId,
      diff: { via },
      isAccountEvent: true,
    });
    return true;
  }

  async acceptResponsibility(userId: string, ip: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.select({ id: userAccounts.id }).from(userAccounts).where(eq(userAccounts.id, userId)).for('update');
      const found = await tx.query.responsibilityAcceptances.findFirst({
        where: and(
          eq(responsibilityAcceptances.userId, userId),
          eq(responsibilityAcceptances.textVersion, RESPONSIBILITY_TEXT_VERSION),
        ),
      });
      if (!found)
        await tx.insert(responsibilityAcceptances).values({ userId, textVersion: RESPONSIBILITY_TEXT_VERSION, ip });
    });
  }

  get cookieBase() {
    return { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'lax' as const, path: '/' };
  }
}
