import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import type { Database } from '../src/database/database.module.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ExportSubscriptionDownloadsController } from '../src/modules/catalog/export-subscription-download.controller.js';
import { ExportSubscriptionDownloadService } from '../src/modules/catalog/export-subscription-download.service.js';
import type { ObjectStorage } from '../src/modules/files/object-storage.js';
import { startHttp } from './support/http.js';

describe('owner-bound subscription download entry', () => {
  it('rejects a stale same-org account for HEAD and GET before DB/stored bytes, and rejects partial scope', async () => {
    const transaction = vi.fn();
    const get = vi.fn();
    const record = vi.fn().mockResolvedValue(undefined);
    const actor: AuthUser = {
      id: randomUUID(), organizationId: randomUUID(), role: 'operator', organizationType: 'operator',
      email: 'operator@subscription-download.local', fullName: null, locale: 'en',
    };
    const oldActorId = randomUUID();
    const fileId = randomUUID();
    const downloads = new ExportSubscriptionDownloadService({ transaction } as unknown as Database,
      { get } as unknown as ObjectStorage, {} as Env, { record } as unknown as AuditService);
    const server = await startHttp({ controllers: [ExportSubscriptionDownloadsController],
      providers: [{ provide: ExportSubscriptionDownloadService, useValue: downloads }], actors: { operator: actor } });
    try {
      const route = `/api/v1/catalog/subscriptions/files/${fileId}/content`;
      const scope = new URLSearchParams({ expectedAccountId: oldActorId, expectedOrganizationId: actor.organizationId });
      const bad = `${route}?${scope}`;
      expect((await server.get(route)).status).toBe(401);
      expect((await server.get(`${route}?expectedAccountId=${oldActorId}`, 'operator')).status).toBe(400);
      const head = await fetch(server.base + bad, { method: 'HEAD', headers: { cookie: 'imbc-session=operator' } });
      expect(head.status).toBe(409);
      expect(head.headers.get('cache-control')).toContain('no-store');
      expect(await head.text()).toBe('');
      const rejected = await server.get(bad, 'operator');
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: 'subscription_context_changed' });
      expect(record).toHaveBeenCalledTimes(2);
      expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ userId: actor.id, objectId: fileId, outcome: 'denied' }));
      expect(transaction).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });
});
