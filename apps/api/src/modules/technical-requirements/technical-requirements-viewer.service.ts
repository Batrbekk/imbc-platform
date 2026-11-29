import { request, type IncomingMessage } from 'node:http';
import {
  MAX_FILE_BYTES,
  TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES,
  TECHNICAL_REQUIREMENTS_MAX_PAGES,
  TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER,
  type TechnicalRequirementsZoom,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import type { AuthUser } from '../auth/auth.types.js';
import { FileReadBudget, StoredContentCorrupt, verifyStoredContent } from '../files/file-content.js';
import { OBJECT_STORAGE, ObjectStorageError, type ObjectStorage } from '../files/object-storage.js';
import { canonicalPagePng } from './requirements-page-png.js';
import {
  ManufacturerTechnicalRequirementsService,
  type TechnicalRequirementsRenderBinding,
} from './technical-requirements-manufacturer.service.js';
import type { TechnicalRequirementsReader } from './technical-requirements-session.js';

const dimensions: Record<TechnicalRequirementsZoom, number> = { fit: 900, large: 1350, detail: 2048 };
const readBudget = new FileReadBudget(MAX_FILE_BYTES * 2, 2, 1);

export type RegisteredPdfBinding = Pick<TechnicalRequirementsRenderBinding, 'fileObjectId'|'fileVersionId'|'ownerId'|'byteSize'|'checksum'>;
export type ProtectedPdfPurpose = 'technical_requirements'|'forecast_commodity_pdf';
export interface RequirementsPageInput {
  expectedAccountId: string;
  expectedOrganizationId: string;
  productId: string;
  documentId: string;
  page: number;
  zoom: TechnicalRequirementsZoom;
}

const messages = {
  technical_requirements_viewer_busy: [
    'Просмотрщик временно недоступен. Попробуйте ещё раз.',
    'Қарау құралы уақытша қолжетімсіз. Қайталап көріңіз.',
    'The viewer is temporarily unavailable. Try again.',
  ],
  technical_requirements_page_unavailable: [
    'Не удалось открыть страницу документа.',
    'Құжат бетін ашу мүмкін болмады.',
    'The document page could not be opened.',
  ],
  technical_requirements_page_out_of_range: [
    'Такой страницы в документе нет.',
    'Құжатта бұл бет жоқ.',
    'This page is not in the document.',
  ],
  technical_requirements_session_changed: [
    'Сеанс изменился. Войдите заново.',
    'Сеанс өзгерді. Қайта кіріңіз.',
    'The session changed. Sign in again.',
  ],
} as const;

export function requirementsViewerProblem(actor: AuthUser, code: keyof typeof messages, status: number) {
  return new ProblemException(status, code, messages[code][actor.locale === 'kk' ? 1 : actor.locale === 'en' ? 2 : 0]);
}

export function isViewerLockWait(error: unknown) {
  return lockWaitExceeded(error) || sqlState(error) === '40P01';
}

class RenderUnavailable extends Error {
  constructor(readonly response: number) {
    super('Renderer did not return a usable page');
  }
}

async function sendToRenderer(socketPath: string, pdf: Buffer, target: Pick<RequirementsPageInput,'page'|'zoom'>, signal: AbortSignal) {
  const response = await new Promise<IncomingMessage>((accept, reject) => {
    const call = request(
      {
        socketPath,
        agent: false,
        signal,
        method: 'POST',
        path: `/v1/pages/${target.page}/${target.zoom}`,
        headers: { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length },
      },
      accept,
    );
    call.on('error', reject);
    call.end(pdf);
  });
  try {
    if (response.statusCode !== 200) throw new RenderUnavailable(response.statusCode ?? 503);
    const length = Number(response.headers['content-length']);
    const pages = Number(response.headers[TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER]);
    if (
      response.headers['content-type'] !== 'image/png' ||
      !Number.isSafeInteger(length) ||
      length < 45 ||
      length > TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES ||
      !Number.isSafeInteger(pages) ||
      pages < target.page ||
      pages > TECHNICAL_REQUIREMENTS_MAX_PAGES
    ) {
      throw new RenderUnavailable(422);
    }
    const bytes = Buffer.allocUnsafe(length);
    let offset = 0;
    for await (const part of response) {
      if (signal.aborted || !Buffer.isBuffer(part) || offset + part.length > length) throw new RenderUnavailable(422);
      part.copy(bytes, offset);
      offset += part.length;
    }
    if (offset !== length) throw new RenderUnavailable(422);
    try {
      return { png: await canonicalPagePng(bytes, dimensions[target.zoom]), pages };
    } catch {
      throw new RenderUnavailable(422);
    }
  } finally {
    response.destroy();
  }
}

@Injectable()
export class TechnicalRequirementsViewerService {
  constructor(
    private readonly authority: ManufacturerTechnicalRequirementsService,
    @Inject(DB) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async registeredObject(connection: Database, binding: RegisteredPdfBinding, lock = false, purpose: ProtectedPdfPurpose='technical_requirements') {
    const { rows: [file] } = await connection.execute<{ key: string }>(sql`
      select v.storage_key as key from file_object o join file_version v on v.file_object_id=o.id
      where v.id=${binding.fileVersionId} and o.id=${binding.fileObjectId} and o.organization_id=${binding.ownerId}
        and o.purpose::text=${purpose} and o.data_class='f_forecast' and o.purge_requested_at is null
        and v.detected_media_type='application/pdf' and v.storage_verified_at is not null
        and v.byte_size=${binding.byteSize} and v.checksum=${binding.checksum}
      ${lock ? sql`for share of o,v` : sql.empty()}`);
    return file?.key;
  }

  async render(
    actor: AuthUser, input: RequirementsPageInput, ip: string | null, client: AbortSignal,
    reader: TechnicalRequirementsReader = 'manufacturer',
  ) {
    const { page: _page, zoom: _zoom, ...target } = input;
    const binding = await this.authority.authorizeRender(actor, target, ip, undefined, reader);
    return this.renderRegisteredPdf(actor,input,client,binding,'technical_requirements');
  }

  /** Only callers which have already pinned the exact protected registration may invoke the renderer. */
  async renderRegisteredPdf<T extends RegisteredPdfBinding>(actor:AuthUser,input:Pick<RequirementsPageInput,'page'|'zoom'>,client:AbortSignal,binding:T,purpose:ProtectedPdfPurpose){
    const socket = this.env.TECHNICAL_REQUIREMENTS_RENDERER_SOCKET;
    const busy = () => requirementsViewerProblem(actor, 'technical_requirements_viewer_busy', 503);
    const unavailable = () => requirementsViewerProblem(actor, 'technical_requirements_page_unavailable', 422);
    if (!socket || client.aborted) throw busy();
    let release: (() => void) | undefined;
    let handedOff = false;
    try {
      release = readBudget.acquire(actor.id, binding.byteSize);
      const storageKey = await this.registeredObject(this.db, binding, false, purpose);
      if (!storageKey) throw unavailable();
      const inputPdf = await verifyStoredContent(this.storage, this.env.S3_BUCKET_FILES, storageKey, binding, true, {
        signal: client,
        timeoutMs: 8000,
      });
      if (!inputPdf) throw unavailable();
      const renderSignal = AbortSignal.any([client, AbortSignal.timeout(11_000)]);
      const artifact = await sendToRenderer(socket, inputPdf, input, renderSignal);
      if (renderSignal.aborted) throw busy();
      handedOff = true;
      return { ...artifact, binding, storageKey, release };
    } catch (error) {
      if (error instanceof ProblemException) throw error;
      if (error instanceof RenderUnavailable && error.response === 404)
        throw requirementsViewerProblem(actor, 'technical_requirements_page_out_of_range', 404);
      if (
        (error instanceof RenderUnavailable && error.response === 422) ||
        error instanceof StoredContentCorrupt ||
        (error instanceof ObjectStorageError && error.missing)
      ) {
        throw unavailable();
      }
      throw busy();
    } finally {
      if (!handedOff) release?.();
    }
  }

  async confirm(
    actor: AuthUser,
    result: Awaited<ReturnType<TechnicalRequirementsViewerService['render']>>,
    ip: string | null,
    tx: Database,
  ) {
    await this.authority.confirmRenderBinding(actor, result.binding, ip, tx);
    if (await this.registeredObject(tx, result.binding, true) !== result.storageKey) {
      throw requirementsViewerProblem(actor, 'technical_requirements_page_unavailable', 422);
    }
  }

  auditDeniedHandoff(error: unknown, actor: AuthUser, ip: string | null, reader: TechnicalRequirementsReader = 'manufacturer') {
    return this.authority.auditDeniedHandoff(error, actor, ip, reader);
  }
}
