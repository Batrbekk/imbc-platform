import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER } from '@imbc/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ProblemException } from '../src/common/problem.js';
import type { Env } from '../src/config/env.js';
import type { Database } from '../src/database/database.module.js';
import type { AuthContext, AuthUser } from '../src/modules/auth/auth.types.js';
import type { SessionService } from '../src/modules/auth/session.service.js';
import {
  type ManufacturerTechnicalRequirementsService,
  type TechnicalRequirementsRenderBinding,
} from '../src/modules/technical-requirements/technical-requirements-manufacturer.service.js';
import { TechnicalRequirementsViewerController } from '../src/modules/technical-requirements/technical-requirements-viewer.controller.js';
import { TechnicalRequirementsViewerService } from '../src/modules/technical-requirements/technical-requirements-viewer.service.js';
import { startHttp } from './support/http.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { startRequirementsRenderer, syntheticRequirementsPng } from './support/requirements-renderer.js';

const id = (tail: number) => `00000000-0000-4000-8000-${String(tail).padStart(12, '0')}`;
const actor: AuthUser = {
  id: id(10),
  organizationId: id(20),
  organizationType: 'manufacturer',
  role: 'manufacturer',
  locale: 'en',
  email: 'viewer@test.local',
  fullName: null,
};
const pageQuery = { expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, page: 1, zoom: 'fit' };
const path = `/api/v1/technical-requirements/${id(50)}/documents/${id(70)}/page`;
const storageKey = 'synthetic-registered-pdf';
const bucket = 'synthetic-files';
const pdf = await readFile(new URL('./fixtures/files/sample.pdf', import.meta.url));

async function mountedViewer() {
  const storage = new MemoryObjectStorage();
  await storage.put(bucket, storageKey, pdf, 'application/pdf');
  const binding: TechnicalRequirementsRenderBinding = {
    accountId: actor.id, organizationId: actor.organizationId, profileId: id(30), ndaVersionId: id(40),
    productId: id(50), ownerId: id(60), documentId: id(70), kind: 'str', fileObjectId: id(80), fileVersionId: id(90),
    byteSize: pdf.length, checksum: createHash('sha256').update(pdf).digest('hex'),
  };
  const rendererVisits = vi.fn();
  const auth = { authorizeRender: vi.fn().mockResolvedValue(binding), confirmRenderBinding: vi.fn(), auditDeniedHandoff: vi.fn() };
  const actors: Record<string, AuthUser> = { 'browser-viewer': actor };
  const resolve = vi.fn(async (token: string | undefined): Promise<AuthContext | null> => {
    const user = token ? actors[token] : undefined;
    return user ? { sessionId: id(100), mfaPassed: true, responsibilityAccepted: true, user } : null;
  });
  let unexpired = true;
  const database = { execute: vi.fn().mockResolvedValue({ rows: [{ key: storageKey }] }) } as unknown as Database;
  const heldSession: Pick<SessionService, 'resolve' | 'withCurrentSession'> = {
    resolve,
    async withCurrentSession(token, _original, use) {
      const current = await resolve(token);
      return current ? use(current, database, () => unexpired) : null;
    },
  };
  let beforeRenderReply = () => {};
  const server = await startRequirementsRenderer((path, value) => {
    rendererVisits(path, value);
    beforeRenderReply();
  });
  try {
    const viewer = new TechnicalRequirementsViewerService(
      auth as unknown as ManufacturerTechnicalRequirementsService,
      database,
      storage,
      { S3_BUCKET_FILES: bucket, TECHNICAL_REQUIREMENTS_RENDERER_SOCKET: server.socket } as Env,
    );
    const http = await startHttp({
      controllers: [TechnicalRequirementsViewerController],
      providers: [{ provide: TechnicalRequirementsViewerService, useValue: viewer }],
      sessions: heldSession,
    });
    return {
      storage, actors, auth, rendererVisits,
      expire: () => { unexpired = false; },
      onRender: (callback: () => void) => { beforeRenderReply = callback; },
      send: (request: Record<string, unknown> = pageQuery, origin = 'https://imbc.example.kz') =>
        fetch(`${http.base}${path}`, {
          method: 'POST',
          headers: { cookie: 'imbc-session=browser-viewer', origin, 'content-type': 'application/json' },
          body: JSON.stringify(request),
        }),
      close: async () => {
        await http.close();
        await server.close();
      },
    };
  } catch (error) {
    await server.close();
    throw error;
  }
}

describe('manufacturer technical requirements page over mounted HTTP', () => {
  it('authorizes a pinned document, verifies its registered bytes, and delivers only a private canonical raster', async () => {
    const viewer = await mountedViewer();
    try {
      const blocked = await viewer.send(pageQuery, 'https://unrelated.test');
      expect(blocked.status).toBe(403);
      await blocked.arrayBuffer();
      const invalid = await viewer.send({ ...pageQuery, page: 501 });
      expect(invalid.status).toBe(400);
      await invalid.arrayBuffer();
      expect(viewer.rendererVisits).not.toHaveBeenCalled();

      const image = await viewer.send();
      expect(image.status).toBe(200);
      expect(image.headers.get('content-type')).toBe('image/png');
      expect(image.headers.get('cache-control')).toBe('private, no-store');
      expect(image.headers.get('x-content-type-options')).toBe('nosniff');
      expect(image.headers.get('content-disposition')).toBeNull();
      expect(image.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBe('3');
      expect(Buffer.from(await image.arrayBuffer())).toEqual(syntheticRequirementsPng(false));
      expect(viewer.rendererVisits).toHaveBeenCalledExactlyOnceWith('/v1/pages/1/fit', pdf);
      expect(viewer.auth.confirmRenderBinding).toHaveBeenCalledExactlyOnceWith(
        actor, expect.objectContaining({ fileVersionId: id(90), ndaVersionId: id(40) }), expect.anything(), expect.anything(),
      );

      await viewer.storage.put(bucket, storageKey, Buffer.from('only synthetic invalid data'), 'application/pdf');
      const corrupt = await viewer.send();
      expect(corrupt.status).toBe(422);
      expect(await corrupt.json()).toMatchObject({ code: 'technical_requirements_page_unavailable' });
      expect(viewer.rendererVisits).toHaveBeenCalledTimes(1);
    } finally {
      await viewer.close();
    }
  });

  it.each(['revoked during rendering', 'replaced during rendering', 'expired during the final policy check', 'new NDA'])(
    'does not release a page after the original authority changes: %s',
    async (change) => {
      const viewer = await mountedViewer();
      try {
        if (change === 'revoked during rendering') {
          viewer.onRender(() => { delete viewer.actors['browser-viewer']; });
        } else if (change === 'replaced during rendering') {
          viewer.onRender(() => { viewer.actors['browser-viewer'] = { ...actor, id: id(11) }; });
        } else if (change === 'expired during the final policy check') {
          viewer.auth.confirmRenderBinding.mockImplementationOnce(viewer.expire);
        } else {
          viewer.auth.confirmRenderBinding.mockRejectedValueOnce(new ProblemException(403, 'nda_acceptance_required', 'Current NDA changed'));
        }
        const response = await viewer.send();
        expect(viewer.rendererVisits).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(change === 'new NDA' ? 403 : 401);
        expect(response.headers.get('content-type')).toContain('application/problem+json');
        expect(response.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER)).toBeNull();
        expect(await response.json()).toMatchObject({
          code: change === 'new NDA' ? 'nda_acceptance_required' : 'technical_requirements_session_changed',
        });
      } finally {
        await viewer.close();
      }
    },
  );
});
