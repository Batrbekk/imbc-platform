import { ROLES, can, type AdminCompanySync } from '@imbc/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminCompanySyncController, AdminCompanySyncService } from '../src/modules/admin/company-sync.controller.js';
import { type HttpStand, startHttp } from './support/http.js';

// Решение владельца 30.11.2026 (delta v1.4): синхронизация Adata и e-Ondiris по компании — только у администратора.
// Граница HTTP: настоящий SessionGuard, право external_sync.run из матрицы (GEN-08, GEN-10).
const PROFILE_ID = '00000000-0000-4000-8000-000000000021';
const STATUS: AdminCompanySync = {
  profileId: PROFILE_ID,
  running: true,
  adata: { state: 'queued', requestedAt: '2026-11-30T10:00:00.000Z', completedAt: null, failure: null },
  eOndiris: { state: 'no_source', observedAt: null, lastAttemptAt: null },
  lastRequestedAt: '2026-11-30T10:00:00.000Z',
};
const service = {
  request: vi.fn(async () => structuredClone(STATUS)),
  read: vi.fn(async () => structuredClone(STATUS)),
  integrations: vi.fn(async () => ({})),
  bulkPreview: vi.fn(async () => ({ confirmation, eligible: 4, willQueue: 3, remaining: 3, limit: 25, used: 22 })),
  bulkRequest: vi.fn(async () => ({ queued: 3, remaining: 0, limit: 25, used: 22, replayed: false })),
};
const BULK = '/api/v1/admin/portal/integrations/adata/sync';
const confirmation='1800000000000.'+'a'.repeat(64);
const KEY = '00000000-0000-4000-8000-0000000000b1';

describe('синхронизация компании у администратора: маршруты и права (IMBC-07, EXT-02, GEN-08)', () => {
  let http: HttpStand;
  beforeAll(async () => {
    http = await startHttp({
      controllers: [AdminCompanySyncController],
      providers: [{ provide: AdminCompanySyncService, useValue: service }],
    });
  });
  beforeEach(() => {
    for (const fn of Object.values(service)) fn.mockClear();
    http.audit.record.mockClear();
  });
  afterAll(async () => {
    await http?.close();
  });

  it('матрица: external_sync.run — только у администратора', () => {
    expect(ROLES.filter((role) => can(role, 'external_sync.run'))).toEqual(['administrator']);
  });

  it.each(ROLES)('POST …/sync: администратор ставит запуск, остальные роли — 403 и отказ в аудите (%s)', async (role) => {
    const res = await http.send('POST', `/api/v1/admin/portal/manufacturers/${PROFILE_ID}/sync`, role);
    if (role === 'administrator') {
      expect(res.status).toBe(202);
      expect(res.headers.get('cache-control')).toContain('no-store');
      expect(await res.json()).toEqual(STATUS);
      expect(service.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role }), PROFILE_ID, expect.any(String));
      expect(http.audit.record).not.toHaveBeenCalled();
    } else {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'forbidden' });
      expect(service.request).not.toHaveBeenCalled();
      expect(http.audit.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied', action: 'external_sync.run' }));
    }
  });

  it.each(ROLES)('GET состояния и вкладки интеграций — только администратор (%s)', async (role) => {
    for (const path of [`/api/v1/admin/portal/manufacturers/${PROFILE_ID}/sync`, '/api/v1/admin/portal/integrations']) {
      const res = await http.get(path, role);
      expect(res.status).toBe(role === 'administrator' ? 200 : 403);
    }
    expect(service.read).toHaveBeenCalledTimes(role === 'administrator' ? 1 : 0);
    expect(service.integrations).toHaveBeenCalledTimes(role === 'administrator' ? 1 : 0);
  });

  // Решение владельца 06.12.2026: «Запустить синхронизацию» Adata по всем компаниям — то же право external_sync.run.
  it.each(ROLES)('GET предпросмотра и POST запуска Adata по всем компаниям — только администратор (%s)', async (role) => {
    const preview = await http.get(BULK, role);
    const run = await fetch(`${http.base}${BULK}`, {
      method: 'POST',
      headers: { origin: 'https://imbc.example.kz', 'content-type': 'application/json', 'idempotency-key': KEY, cookie: `imbc-session=${role}` },
      body: JSON.stringify({ expectedCount: 3, confirmation }),
    });
    if (role === 'administrator') {
      expect(preview.status).toBe(200);
      expect(preview.headers.get('cache-control')).toContain('no-store');
      expect(await preview.json()).toEqual({ confirmation, eligible: 4, willQueue: 3, remaining: 3, limit: 25, used: 22 });
      expect(run.status).toBe(202);
      expect(run.headers.get('cache-control')).toContain('no-store');
      expect(await run.json()).toMatchObject({ queued: 3, replayed: false });
      expect(service.bulkRequest).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ role }), { expectedCount: 3, confirmation }, KEY, expect.any(String));
      expect(http.audit.record).not.toHaveBeenCalled();
    } else {
      expect(preview.status).toBe(403);
      expect(run.status).toBe(403);
      expect(await run.json()).toMatchObject({ code: 'forbidden' });
      expect(service.bulkPreview).not.toHaveBeenCalled();
      expect(service.bulkRequest).not.toHaveBeenCalled();
      expect(http.audit.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied', action: 'external_sync.run' }));
    }
  });

  it('без сеанса — 401, сервис не вызван', async () => {
    expect((await http.send('POST', BULK, undefined, { expectedCount: 1 })).status).toBe(401);
    expect((await http.get(BULK)).status).toBe(401);
    expect(service.bulkRequest).not.toHaveBeenCalled();
    expect(service.bulkPreview).not.toHaveBeenCalled();
    expect((await http.send('POST', `/api/v1/admin/portal/manufacturers/${PROFILE_ID}/sync`)).status).toBe(401);
    expect(service.request).not.toHaveBeenCalled();
  });
});
