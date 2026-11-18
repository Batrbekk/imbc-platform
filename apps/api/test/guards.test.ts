import 'reflect-metadata';
import { Logger, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { ProblemException } from '../src/common/problem.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { AllowInitialNdaPending, AllowMfaPending, AllowResponsibilityPending, Can, Public, SessionGuard, SignedBackchannel } from '../src/modules/auth/guards.js';
import * as sessionModule from '../src/modules/auth/session.service.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { TEST_POLICY } from './support/policy.js';

class Routes {
  @Public() open() {}
  @Can('catalog.search') search() {}
  @Can('accounts.manage') manageUsers() {}
  @Can('catalog.export') exportResults() {}
  @Can('dashboard.read') board() {}
  @AllowMfaPending() beforeMfa() {}
  @AllowResponsibilityPending() beforeResponsibility() {}
  @AllowInitialNdaPending() beforeInitialNda() {}
  @SignedBackchannel() @Public() backchannel() {}
  me() {}
}

const env = { SESSION_COOKIE_NAME: 'imbc-session', PUBLIC_URL: 'https://imbc.example.kz' } as never;

function ctx(handler: keyof Routes, req: Record<string, unknown>): ExecutionContext {
  const request = { method: 'GET', cookies: { 'imbc-session': 't' }, path: '/x', get: () => undefined, ...req };
  return {
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function auth(role: AuthContext['user']['role'], over: Partial<AuthContext> = {}): AuthContext {
  return {
    sessionId: 's',
    mfaPassed: true,
    responsibilityAccepted: true,
    user: {
      id: 'u',
      email: 'a@b.kz',
      fullName: null,
      role,
      organizationId: 'o',
      organizationType: ORGANIZATION_TYPE[role],
      locale: 'kk',
    },
    ...over,
  };
}

function guard(resolved: AuthContext | null) {
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const sessions = { resolve: vi.fn().mockResolvedValue(resolved) };
  return { g: new SessionGuard(new Reflector(), sessions as never, audit as never, env, TEST_POLICY), audit, sessions };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (error) {
    return error instanceof ProblemException ? error.code : String(error);
  }
}

describe('SessionGuard', () => {
  it('пропускает публичный маршрут без сеанса', async () => {
    const { g, audit, sessions } = guard(null);
    expect(await code(g.canActivate(ctx('open', {})))).toBe('ok');
    expect(await code(g.canActivate(ctx('backchannel', { method: 'POST' })))).toBe('ok');
    expect(sessions.resolve).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('требует сеанс', async () => {
    const { g, audit } = guard(null);
    await expect(g.canActivate(ctx('me', {}))).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    { status: 401, reason: 'mfa_required', pending: { mfaPassed: false, responsibilityAccepted: false }, bypass: 'beforeMfa' },
    { status: 403, reason: 'responsibility_required', pending: { responsibilityAccepted: false }, bypass: 'beforeResponsibility' },
    { status: 403, reason: 'initial_nda_required', pending: {}, bypass: 'beforeInitialNda' },
  ] as const)('audits $reason exactly once with only the registered route and permits its pre-gate route', async ({ status, reason, pending, bypass }) => {
    const nda = vi.spyOn(sessionModule, 'isInitialNdaPending').mockReturnValue(reason === 'initial_nda_required');
    try {
      // Neither observer nor manufacturer can export. The earlier gate is the only audited rejection.
      const role = reason === 'initial_nda_required' ? 'manufacturer' : 'observer';
      const { g, audit } = guard(auth(role, pending));
      const req = {
        route: { path: '/api/v1/catalog/exports/:id' },
        path: '/api/v1/catalog/exports/private-account',
        originalUrl: '/api/v1/catalog/exports/private-account?private-query',
        headers: { authorization: 'secret-header' }, cookies: { 'imbc-session': 'secret-cookie' },
        body: { name: 'private-body' }, ip: '192.0.2.5',
      };
      await expect(g.canActivate(ctx('exportResults', req))).rejects.toMatchObject({ status, code: reason });
      expect(audit.record).toHaveBeenCalledExactlyOnceWith({
        userId: 'u', organizationId: 'o', action: 'auth.gate_denied', objectType: 'route',
        objectId: '/api/v1/catalog/exports/:id', outcome: 'denied', diff: { reason },
      });
      const allowed = guard(auth(role, reason === 'mfa_required' ? { mfaPassed: false } : pending));
      await expect(allowed.g.canActivate(ctx(bypass, req))).resolves.toBe(true);
      expect(allowed.audit.record).not.toHaveBeenCalled();
    } finally {
      nda.mockRestore();
    }
  });

  it('preserves the original denial if its audit fails and omits raw path without a route template', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { g, audit } = guard(auth('operator', { responsibilityAccepted: false }));
      audit.record.mockRejectedValueOnce(new Error('private DB parameters'));
      await expect(g.canActivate(ctx('me', { path: '/private-path' }))).rejects.toMatchObject({
        status: 403, code: 'responsibility_required',
      });
      expect(audit.record).toHaveBeenCalledExactlyOnceWith({
        userId: 'u', organizationId: 'o', action: 'auth.gate_denied', objectType: 'route',
        objectId: null, outcome: 'denied', diff: { reason: 'responsibility_required' },
      });
      expect(warning).toHaveBeenCalledExactlyOnceWith('Session gate denial audit unavailable');
    } finally {
      warning.mockRestore();
    }
  });

  it('проставляет scope из PolicyMatrix', async () => {
    const request = { method: 'GET', cookies: { 'imbc-session': 't' }, path: '/x', get: () => undefined };
    const c = ctx('search', request);
    expect(await code(guard(auth('operator')).g.canActivate(c))).toBe('ok');
    const req = c.switchToHttp().getRequest<{ auth: AuthContext }>();
    expect(req.auth.scope).toBe('visible');
  });

  it('audits a policy denial with the action, registered template and validated IP only', async () => {
    const { g, audit } = guard(auth('manufacturer'));
    await expect(g.canActivate(ctx('manageUsers', {
      route: { path: '/api/v1/admin/accounts/:id' },
      path: '/api/v1/admin/accounts/private-account', originalUrl: '/api/v1/admin/accounts/private-account?private-query',
      cookies: { 'imbc-session': 'private-cookie' }, body: { email: 'private-body' }, ip: '2001:db8::5',
    }))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(audit.record).toHaveBeenCalledExactlyOnceWith({
      userId: 'u', organizationId: 'o', action: 'accounts.manage', objectType: 'route',
      objectId: '/api/v1/admin/accounts/:id', outcome: 'denied', ip: '2001:db8::5',
    });
  });

  it.each([undefined, { path: ['/api/v1/admin/accounts/:id'] }])('preserves the policy 403 and never audits raw paths on audit failure (%j)', async (route) => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { g, audit } = guard(auth('manufacturer'));
      audit.record.mockRejectedValueOnce(new Error('private DB parameters'));
      await expect(g.canActivate(ctx('manageUsers', {
        route, path: '/private-path', originalUrl: '/private-path?private-query', ip: 'invalid IP text',
      }))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
      expect(audit.record).toHaveBeenCalledExactlyOnceWith({
        userId: 'u', organizationId: 'o', action: 'accounts.manage', objectType: 'route',
        objectId: null, outcome: 'denied', ip: null,
      });
      expect(warning).toHaveBeenCalledExactlyOnceWith('Policy denial audit unavailable');
    } finally {
      warning.mockRestore();
    }
  });

  it('наблюдатель ищет по видимым профилям и открывает дашборд (GEN-13)', async () => {
    for (const handler of ['search', 'board'] as const) {
      const c = ctx(handler, {});
      expect(await code(guard(auth('observer')).g.canActivate(c))).toBe('ok');
      expect(c.switchToHttp().getRequest<{ auth: AuthContext }>().auth.scope).toBe('visible');
    }
  });

  it('прямой запрос наблюдателя на выгрузку отклоняется и пишется в аудит (GEN-08, GEN-13)', async () => {
    const { g, audit } = guard(auth('observer'));
    expect(await code(g.canActivate(ctx('exportResults', {})))).toBe('forbidden');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied', action: 'catalog.export' }));
  });

  it('отклоняет изменяющий запрос с чужого Origin', async () => {
    const req = { method: 'POST', get: (h: string) => (h === 'origin' ? 'https://evil.example' : undefined) };
    const { g, audit, sessions } = guard(auth('operator', { mfaPassed: false }));
    await expect(g.canActivate(ctx('open', req))).rejects.toMatchObject({ status: 403, code: 'bad_origin' });
    expect(sessions.resolve).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([undefined, 'null', 'invalid-url', 'https://evil.example'])(
    'rejects invalid or absent Origin with a session cookie',
    async (origin) => {
      const req = { method: 'POST', get: (h: string) => (h === 'origin' ? origin : undefined) };
      expect(await code(guard(auth('operator')).g.canActivate(ctx('open', req)))).toBe('bad_origin');
    },
  );

  it('accepts a same-origin mutation and a public non-browser request without cookies', async () => {
    expect(
      await code(
        guard(auth('operator')).g.canActivate(
          ctx('me', {
            method: 'POST',
            get: (h: string) => (h === 'origin' ? 'https://imbc.example.kz' : undefined),
          }),
        ),
      ),
    ).toBe('ok');
    expect(await code(guard(null).g.canActivate(ctx('open', { method: 'POST', cookies: {} })))).toBe('ok');
  });
});
