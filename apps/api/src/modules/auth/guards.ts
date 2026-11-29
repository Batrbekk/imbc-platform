import { type Action, type PolicyDataClass } from '@imbc/contracts';
import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { POLICY, PolicyEngine } from '../../common/policy.js';
import { ENV, type Env } from '../../config/env.js';
import type { AuthContext } from './auth.types.js';
import { isInitialNdaPending, SessionService } from './session.service.js';

const PUBLIC = 'imbc:public';
const ALLOW_MFA_PENDING = 'imbc:allow-mfa-pending';
const ALLOW_RESPONSIBILITY_PENDING = 'imbc:allow-responsibility-pending';
const ALLOW_INITIAL_NDA_PENDING = 'imbc:allow-initial-nda-pending';
const ACTION = 'imbc:action';
const ACTION_CLASS = 'imbc:action-class';
const SIGNED_BACKCHANNEL = 'imbc:signed-backchannel';

/** Маршрут без сеанса (вход, регистрация, health). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Only the OIDC logout endpoint uses this; it verifies an issuer-signed JWT itself. */
export const SignedBackchannel = () => SetMetadata(SIGNED_BACKCHANNEL, true);
/** Маршрут доступен до ввода email-кода (отправка и проверка кода, /me). */
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING, true);
/** Маршрут доступен до принятия ответственности (сам диалог, /me, выход). */
export const AllowResponsibilityPending = () => SetMetadata(ALLOW_RESPONSIBILITY_PENDING, true);
/** The initial NDA dialog, session probe and existing sign-in controls remain reachable (FC-02). */
export const AllowInitialNdaPending = () => SetMetadata(ALLOW_INITIAL_NDA_PENDING, true);
/** Действие из PolicyMatrix, которое проверяет PolicyGuard (GEN-10, ADR-03). */
export const Can = (action: Action) => SetMetadata(ACTION, action);
/** Typed class grants keep existing primary-action guards unchanged. */
export const CanInClass = (action: Action, dataClass: PolicyDataClass) => applyDecorators(SetMetadata(ACTION,action),SetMetadata(ACTION_CLASS,dataClass));

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
  return req.auth;
});

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SESSION_GATE_PROBLEMS = {
  mfa_required: [401, 'Введите код из письма'],
  responsibility_required: [403, 'Примите ответственность за учётные данные'],
  initial_nda_required: [403, 'Примите текущую версию NDA.'],
} as const;

/**
 * Глобальный guard: сеанс, CSRF по Origin, второй фактор и диалог ответственности,
 * затем право из PolicyMatrix. Отказ пишется в аудит (GEN-10).
 */
@Injectable()
export class SessionGuard implements CanActivate {
  private readonly logger = new Logger(SessionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
    @Inject(POLICY) private readonly policy: PolicyEngine,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const req = context.switchToHttp().getRequest<Request>();
    const meta = <T>(key: string) => this.reflector.getAllAndOverride<T>(key, targets);

    if (!SAFE_METHODS.has(req.method) && !meta<boolean>(SIGNED_BACKCHANNEL)) this.checkOrigin(req);
    if (meta<boolean>(PUBLIC)) return true;

    // A passive read still checks the very same cookie, gates, revocations and role.
    const passive = (req.method === 'GET' || req.method === 'HEAD') && req.headers?.['x-imbc-passive-read'] === '1';
    const auth = await this.sessions.resolve(req.cookies?.[this.env.SESSION_COOKIE_NAME], !passive);
    if (!auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
    req.auth = auth;

    if (!auth.mfaPassed && !meta<boolean>(ALLOW_MFA_PENDING)) {
      return this.rejectGate(req, auth, 'mfa_required');
    }
    if (!auth.responsibilityAccepted && !meta<boolean>(ALLOW_RESPONSIBILITY_PENDING)) {
      return this.rejectGate(req, auth, 'responsibility_required');
    }

    if (isInitialNdaPending(auth) && !meta<boolean>(ALLOW_INITIAL_NDA_PENDING)) {
      return this.rejectGate(req, auth, 'initial_nda_required');
    }

    const action = meta<Action>(ACTION);
    if (action) {
      const scope = this.policy.can(auth.user.role, action, meta<PolicyDataClass>(ACTION_CLASS));
      if (!scope) {
        const route: unknown = req.route?.path;
        try {
          await this.audit.record({
            userId: auth.user.id,
            organizationId: auth.user.organizationId,
            action,
            objectType: 'route',
            objectId: typeof route === 'string' ? route : null,
            outcome: 'denied',
            ip: auditIp(req),
          });
        } catch {
          this.logger.warn('Policy denial audit unavailable');
        }
        throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
      }
      auth.scope = scope;
    }
    return true;
  }

  private async rejectGate(req: Request, auth: AuthContext, reason: keyof typeof SESSION_GATE_PROBLEMS): Promise<never> {
    const route: unknown = req.route?.path;
    try {
      await this.audit.record({
        userId: auth.user.id,
        organizationId: auth.user.organizationId,
        action: 'auth.gate_denied',
        objectType: 'route',
        // Only the registered template, never a URL containing request path/query values.
        objectId: typeof route === 'string' ? route : null,
        outcome: 'denied',
        diff: { reason },
      });
    } catch {
      this.logger.warn('Session gate denial audit unavailable');
    }
    const [status, title] = SESSION_GATE_PROBLEMS[reason];
    throw new ProblemException(status, reason, title);
  }

  /** CSRF: изменяющие запросы принимаются только со своего origin (архитектура §9). */
  private checkOrigin(req: Request): void {
    const origin = req.get('origin') ?? req.get('referer');
    if (!origin && !req.cookies?.[this.env.SESSION_COOKIE_NAME] && req.get('sec-fetch-site') !== 'cross-site') return;
    try {
      if (origin && new URL(origin).origin === new URL(this.env.PUBLIC_URL).origin) return;
    } catch {
      // Invalid and opaque origins fail with a controlled response, never a 500.
    }
    throw new ProblemException(403, 'bad_origin', 'Запрос с чужого origin');
  }
}
