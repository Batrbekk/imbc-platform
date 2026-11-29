import 'reflect-metadata';
import { ENV } from '../src/config/env.js';
import { type CanActivate, type ExecutionContext, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from '@imbc/contracts';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureHttp } from '../src/common/http.js';
import { ProblemDetailsFilter } from '../src/common/problem.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogDeliveryController } from '../src/modules/catalog/catalog-delivery.controller.js';
import { CatalogDeliveryService } from '../src/modules/catalog/catalog-delivery.service.js';
import { CatalogController } from '../src/modules/catalog/catalog.controller.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';

const fixture: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
  role: 'operator',
  organizationType: 'operator',
  email: 'fixture@catalog.local',
  fullName: null,
  locale: 'en',
};
const companyId = '00000000-0000-4000-8000-000000000003';
const pdf = vi.fn();
const exportCatalog = vi.fn();
const previewCatalog = vi.fn();
const readCatalog = vi.fn();

// The HTTP fixture supplies an already authenticated session. The native catalog suite covers persisted policy.
class FixtureSession implements CanActivate {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getRequest().auth = { user: fixture, mfaPassed: true, responsibilityAccepted: true };
    return true;
  }
}

@Module({
  controllers: [CatalogDeliveryController, CatalogController],
  providers: [
    { provide: ENV, useValue: { SESSION_COOKIE_NAME: 'imbc-session' } },
    { provide: CatalogDeliveryService, useValue: { pdf, export: exportCatalog, preview: previewCatalog } },
    { provide: CatalogService, useValue: { search: readCatalog, dashboard: readCatalog, company: readCatalog } },
    { provide: APP_GUARD, useClass: FixtureSession },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
class TestModule {}

describe('catalog binary delivery binds the browser identity', () => {
  let app: NestExpressApplication;
  let root: string;
  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(TestModule, { logger: false, abortOnError: false });
    configureHttp(app);
    await app.listen(0, '127.0.0.1');
    root = (await app.getUrl()) + '/api/v1/catalog';
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    readCatalog.mockReset().mockReturnValue({ fixture: true });
    pdf.mockReset().mockResolvedValue({
      body: Buffer.from('%PDF-fixture'),
      filename: 'company-240100000001.pdf',
      mediaType: 'application/pdf',
    });
    exportCatalog.mockReset().mockImplementation(async () => ({
      stream: Readable.from([Buffer.from('fixture')]),
      byteSize: 7,
      filename: 'manufacturers-2026-11-18.csv',
      mediaType: 'text/csv; charset=utf-8',
      contractVersion: 2,
      rowCount: 1,
      snapshotTime: '2026-11-18T12:00:00Z',
    }));
    previewCatalog.mockReset().mockResolvedValue({ fixture: 'preview' });
  });

  const exportRequest = (context?: string) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(context ? { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: context } : {}) },
    body: JSON.stringify({ format: 'csv', filters: { region: ['KZ-ATY'], surveyed: true } }),
  });

  it('returns the expected attachments to a bound session, preserving callers without the header', async () => {
    const identity = catalogDownloadContext(fixture);
    const response = await fetch(`${root}/companies/${companyId}/pdf`, {
      headers: { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: identity },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment;');
    expect(await response.text()).toBe('%PDF-fixture');
    expect(pdf).toHaveBeenCalledWith(fixture, companyId, false);
    for (const context of [identity, undefined]) {
      const result = await fetch(root + '/exports', exportRequest(context));
      expect(result.status).toBe(201);
      expect(result.headers.get('content-type')).toContain('text/csv');
      expect(await result.text()).toBe('fixture');
    }
    expect(exportCatalog).toHaveBeenCalledTimes(2);
    expect(exportCatalog).toHaveBeenCalledWith(
      fixture,
      expect.objectContaining({ region: ['KZ-ATY'], surveyed: true }),
      'csv',
      expect.any(AbortSignal),
    );
  });

  it('reports HEAD as metadata only while retaining the PDF response headers', async () => {
    const response = await fetch(`${root}/companies/${companyId}/pdf`, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-length')).toBe('12');
    expect(await response.text()).toBe('');
    expect(pdf).toHaveBeenCalledExactlyOnceWith(fixture, companyId, true);
  });

  it.each([
    { ...fixture, id: companyId },
    { ...fixture, organizationId: companyId },
    { ...fixture, role: 'observer' },
    { ...fixture, organizationType: 'observer' },
  ] as const)('refuses a changed identity before producing either attachment', async (other) => {
    const identity = catalogDownloadContext(other);
    const results = await Promise.all([
      fetch(`${root}/companies/${companyId}/pdf`, { headers: { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: identity } }),
      fetch(root + '/exports', exportRequest(identity)),
    ]);
    for (const result of results) {
      expect(result.status).toBe(409);
      expect(result.headers.get('content-disposition')).toBeNull();
      expect(await result.json()).toMatchObject({ code: 'catalog_context_changed' });
    }
    expect(pdf).not.toHaveBeenCalled();
    expect(exportCatalog).not.toHaveBeenCalled();
  });

  // OPR-14, GEN-08: the export dialog's counts obey the same optional browser-identity precondition as the export.
  const previewRequest = (context: string | undefined, body: unknown = { region: ['KZ-ATY'], surveyed: true }) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(context ? { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: context } : {}) },
    body: JSON.stringify(body),
  });

  it('OPR-14: previews the export to a bound session, preserving callers without the header like the export', async () => {
    for (const context of [catalogDownloadContext(fixture), undefined]) {
      previewCatalog.mockClear();
      const result = await fetch(root + '/exports/preview', previewRequest(context));
      expect(result.status).toBe(201);
      expect(await result.json()).toEqual({ fixture: 'preview' });
      expect(previewCatalog).toHaveBeenCalledExactlyOnceWith(
        fixture,
        expect.objectContaining({ region: ['KZ-ATY'], surveyed: true }),
      );
    }
  });

  it.each([
    { ...fixture, id: companyId },
    { ...fixture, organizationId: companyId },
    { ...fixture, role: 'observer' },
    { ...fixture, organizationType: 'observer' },
  ] as const)('OPR-14, GEN-08: refuses the export preview to a changed identity', async (other) => {
    const result = await fetch(root + '/exports/preview', previewRequest(catalogDownloadContext(other)));
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'catalog_context_changed' });
    expect(previewCatalog).not.toHaveBeenCalled();
  });

  it('OPR-14, GEN-08: checks the preview context before the filters, as the export does', async () => {
    const invalid = { sort: 'unknown' };
    const stale = await fetch(
      root + '/exports/preview',
      previewRequest(catalogDownloadContext({ ...fixture, id: companyId }), invalid),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'catalog_context_changed' });
    const rejected = await fetch(root + '/exports/preview', previewRequest(catalogDownloadContext(fixture), invalid));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: 'validation' });
    expect(previewCatalog).not.toHaveBeenCalled();
  });

  it('binds the rows, regions and company reads to the same authorized browser identity', async () => {
    const paths = [root + '/search', root.replace(/\/catalog$/, '/dashboard'), `${root}/companies/${companyId}`];
    const header = (actor: AuthUser) => ({
      headers: { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: catalogDownloadContext(actor) },
    });
    for (const path of paths) {
      const refused = await fetch(path, header({ ...fixture, role: 'observer', organizationType: 'observer' }));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: 'catalog_context_changed' });
    }
    expect(readCatalog).not.toHaveBeenCalled();
    for (const path of paths) {
      const result = await fetch(path, header(fixture));
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ fixture: true });
    }
    expect(readCatalog).toHaveBeenCalledTimes(3);
  });
});
