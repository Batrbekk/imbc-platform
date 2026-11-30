import 'reflect-metadata';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { PULL_ADMIN_SESSION_HEADER } from '@imbc/contracts';
import { CatalogPullAdminController } from '../src/modules/catalog/catalog-delivery.controller.js';
import { adminSessionScope } from '../src/modules/auth/admin-session-scope.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import type { Database } from '../src/database/database.module.js';
import { ProblemException } from '../src/common/problem.js';
import { SessionService } from '../src/modules/auth/session.service.js';

const uuid = (suffix: number) => '10000000-0000-4000-a000-' + String(suffix).padStart(12, '0');
const admin: AuthContext = {
  sessionId: uuid(1), user: { id: uuid(2), organizationId: uuid(3), organizationType: 'imbc',
    role: 'administrator', email: 'admin@pull-fixture.local', locale: 'en', fullName: null },
  mfaPassed: true, responsibilityAccepted: true,
};
const org = uuid(4), id = uuid(5), keyPrefix = 'abc001abc001', key = keyPrefix + '.' + 'a'.repeat(64);
const issuedAt = '2026-11-11T00:00:00.000Z';
const metadata = { id, keyPrefix, issuedAt, expiresAt: null, revokedAt: null, lastUsedAt: null };
const tokenFor = (auth = admin) => adminSessionScope(auth.sessionId);
const ip = "192.0.2.41";
const request = (scope = tokenFor()) => ({
  ip,
  header: (name: string) => name === PULL_ADMIN_SESSION_HEADER ? scope : undefined,
  cookies: { 'imbc-session': 'synthetic-session-fixture' },
}) as unknown as Request;
function stand(contexts: AuthContext[] = [admin, admin], failCommit = false) {
  const tx = {} as Database, events: string[] = [];
  const verify = vi.fn(async (_cookie: unknown, _auth: AuthContext,
    callback: (current: AuthContext, tx: Database, live: () => boolean) => Promise<unknown>) => {
    const current = contexts.shift();
    if (!current) return null;
    let result: unknown;
    try { result = await callback(current, tx, () => true); }
    catch (error) { events.push('transaction rolled back'); throw error; }
    if (failCommit) throw new Error('commit rejected');
    events.push('transaction committed');
    return result;
  });
  const issues = vi.fn(async () => { events.push('issue write'); return { id, keyPrefix, issuedAt, expiresAt: null, key }; });
  const pull = {
    issue: issues, confirmIssued: vi.fn(async () => { events.push('confirm disclosure'); }),
    list: vi.fn(async () => [metadata]), revoke: vi.fn(async () => ({ id, revokedAt: issuedAt })),
  };
  const res = { setHeader: vi.fn(), status: vi.fn(), json: vi.fn(() => events.push('disclose')) };
  res.status.mockReturnValue(res);
  const audit = { record: vi.fn(async () => { events.push('denial audited'); }) };
  const controller = new CatalogPullAdminController(pull as never, { withCurrentSession: verify } as never,
    { SESSION_COOKIE_NAME: 'imbc-session' } as never, audit as never);
  return { controller, verify, pull, res, events, response: res as unknown as Response, tx, audit };
}

describe('administrator pull API HTTP handoff', () => {
  it('R1 transaction wrapper delegates to the existing session lock and waits for commit before returning', async () => {
    let release!: () => void;
    const commit = new Promise<void>(resolve => { release = resolve; });
    const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as Database;
    const database = { transaction: vi.fn(async (run: (tx: Database) => Promise<unknown>) => {
      const value = await run(tx);
      await commit;
      return value;
    }) };
    const sessions = new SessionService(database as unknown as Database, {} as never);
    const unexpired = () => true;
    const lock = vi.spyOn(sessions, 'lockCurrentSession').mockResolvedValue({ auth: admin, unexpired });
    const run = vi.fn(async () => 'committed receipt');
    let returned = false;
    const result = sessions.withCurrentSession('synthetic-session-fixture', admin, run).then(value => { returned = true; return value; });
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith(admin, tx, unexpired));
    expect(returned).toBe(false);
    release();
    expect(await result).toBe('committed receipt');
    expect(lock).toHaveBeenCalledExactlyOnceWith(tx, 'synthetic-session-fixture', admin);
    expect(database.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'read committed' });
    lock.mockResolvedValueOnce(null);
    run.mockClear();
    expect(await sessions.withCurrentSession('synthetic-session-fixture', admin, run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('fences writes to the scope seen by the browser and denies changed role/account before changing a key', async () => {
    const a = stand();
    const changed = { ...admin, sessionId: uuid(6) };
    await expect(a.controller.issue(changed, org, {}, request(), a.response)).rejects.toMatchObject({ status: 401 });
    expect(a.verify).not.toHaveBeenCalled();
    expect(a.pull.issue).not.toHaveBeenCalled();
    const b = stand([{ ...admin, user: { ...admin.user, id: uuid(7) } }]);
    await expect(b.controller.revoke(admin, org, id, request())).rejects.toMatchObject({ status: 401 });
    expect(b.pull.revoke).not.toHaveBeenCalled();
    const c = stand([{ ...admin, user: { ...admin.user, role: 'director' } }]);
    await expect(c.controller.list(admin, org, request())).rejects.toMatchObject({ status: 401 });
    expect(c.pull.list).not.toHaveBeenCalled();
  });

  it('commits issue before disclosing under a second held scope and returns no-store', async () => {
    const a = stand();
    await a.controller.issue(admin, org, {}, request(), a.response);
    expect(a.events).toEqual(['issue write', 'transaction committed', 'confirm disclosure', 'disclose', 'transaction committed']);
    expect(a.pull.issue).toHaveBeenCalledWith(admin.user, org, null, a.tx, undefined, ip);
    expect(a.pull.confirmIssued).toHaveBeenCalledWith(admin.user, org, { id, keyPrefix }, a.tx);
    expect(a.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(a.res.status).toHaveBeenCalledWith(201);
    expect(a.res.json).toHaveBeenCalledWith({ organizationId: org, sessionScope: tokenFor(), id, keyPrefix, issuedAt, expiresAt: null, key });
  });

  it('discards secrets after a failed commit or a session/credential change before response', async () => {
    const a = stand([admin, { ...admin, sessionId: uuid(8) }]);
    await expect(a.controller.issue(admin, org, {}, request(), a.response)).rejects.toMatchObject({ status: 401 });
    expect(a.events).toEqual(['issue write', 'transaction committed', 'transaction rolled back']);
    expect(a.res.json).not.toHaveBeenCalled();
    const b = stand([admin], true);
    await expect(b.controller.issue(admin, org, {}, request(), b.response)).rejects.toThrow('commit rejected');
    expect(b.res.json).not.toHaveBeenCalled();
    const c = stand();
    c.pull.confirmIssued.mockRejectedValueOnce(new Error('scope unavailable'));
    await expect(c.controller.issue(admin, org, {}, request(), c.response)).rejects.toThrow('scope unavailable');
    expect(c.res.json).not.toHaveBeenCalled();
  });

  it('returns only strict metadata for the selected organization and fences revocation by both UUIDs', async () => {
    const a = stand();
    expect(await a.controller.list(admin, org, request())).toEqual({ organizationId: org, sessionScope: tokenFor(), credentials: [metadata] });
    expect(await a.controller.revoke(admin, org, id, request())).toEqual({ organizationId: org, sessionScope: tokenFor(), id, revokedAt: issuedAt });
    expect(a.pull.revoke).toHaveBeenCalledWith(admin.user, org, id, a.tx, ip);
    const b = stand();
    b.pull.list.mockResolvedValueOnce([{ ...metadata, key } as never]);
    await expect(b.controller.list(admin, org, request())).rejects.toThrow('Pull API response does not match its contract');
  });

  it('records one sanitized policy denial after rollback, including the postcommit disclosure check', async () => {
    const a = stand();
    a.pull.issue.mockRejectedValueOnce(new ProblemException(403, 'forbidden', 'Нет прав на это действие'));
    await expect(a.controller.issue(admin, org, {}, request(), a.response)).rejects.toMatchObject({ status: 403 });
    expect(a.events).toEqual(['transaction rolled back', 'denial audited']);
    expect(a.audit.record).toHaveBeenCalledExactlyOnceWith({ userId: admin.user.id,
      organizationId: admin.user.organizationId, action: 'pull_api.manage', objectType: 'route',
      objectId: '/v1/admin/pull-api/:organizationId', outcome: 'denied', ip });
    expect(a.res.json).not.toHaveBeenCalled();
    const b = stand();
    b.pull.confirmIssued.mockRejectedValueOnce(new ProblemException(403, 'forbidden', 'Нет прав на это действие'));
    await expect(b.controller.issue(admin, org, {}, request(), b.response)).rejects.toMatchObject({ status: 403 });
    expect(b.events).toEqual(['issue write', 'transaction committed', 'transaction rolled back', 'denial audited']);
    expect(b.audit.record).toHaveBeenCalledTimes(1);
    expect(b.res.json).not.toHaveBeenCalled();
  });
});
