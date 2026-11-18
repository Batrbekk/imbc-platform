import {
  technicalRequirementsIdSchema,
  technicalRequirementsPageQuerySchema,
  TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER,
} from '@imbc/contracts';
import { Body, Controller, HttpCode, Inject, Logger, Param, Post, Req, Res } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { isInitialNdaPending, SessionService } from '../auth/session.service.js';
import {
  isViewerLockWait,
  requirementsViewerProblem,
  TechnicalRequirementsViewerService,
} from './technical-requirements-viewer.service.js';

@ApiTags('Manufacturer technical requirements')
@Controller('v1/technical-requirements')
export class TechnicalRequirementsViewerController {
  private readonly logger = new Logger(TechnicalRequirementsViewerController.name);

  constructor(
    private readonly viewer: TechnicalRequirementsViewerService,
    private readonly sessions: SessionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private sameSession(original: AuthContext, current: AuthContext): boolean {
    return !(
      current.sessionId !== original.sessionId ||
      current.user.id !== original.user.id ||
      current.user.organizationId !== original.user.organizationId ||
      current.user.role !== 'manufacturer' ||
      current.user.organizationType !== 'manufacturer' ||
      !current.mfaPassed ||
      !current.responsibilityAccepted ||
      isInitialNdaPending(current)
    );
  }

  @Post(':productId/documents/:documentId/page')
  @HttpCode(200)
  @CanInClass('forecast.read', 'f_forecast')
  @ApiProduces('image/png', 'application/problem+json')
  async page(
    @Auth() auth: AuthContext,
    @Param('productId') productId: string,
    @Param('documentId') documentId: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const request = {
      ...parseOrThrow(technicalRequirementsPageQuerySchema, body),
      productId: parseOrThrow(technicalRequirementsIdSchema, productId),
      documentId: parseOrThrow(technicalRequirementsIdSchema, documentId),
    };
    const abort = new AbortController();
    const cancel = () => abort.abort();
    req.once('aborted', cancel);
    res.once('close', cancel);
    if (req.aborted || res.destroyed) cancel();
    const ip = auditIp(req);
    const changed = () => requirementsViewerProblem(auth.user, 'technical_requirements_session_changed', 401);
    let release: (() => void) | undefined;
    let committed = false;
    try {
      const image = await this.viewer.render(auth.user, request, ip, abort.signal);
      release = image.release;
      const cookie: unknown = req.cookies?.[this.env.SESSION_COOKIE_NAME];
      const sent = await this.sessions.withCurrentSession(
        typeof cookie === 'string' ? cookie : undefined, auth, async (current, tx, unexpired) => {
          if (!this.sameSession(auth, current)) throw changed();
          await this.viewer.confirm(current.user, image, ip, tx);
          if (!unexpired()) throw changed();
          if (abort.signal.aborted || res.destroyed) {
            throw requirementsViewerProblem(auth.user, 'technical_requirements_viewer_busy', 503);
          }
          res.setHeader('Cache-Control', 'private, no-store');
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER, image.pages);
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Content-Length', image.png.length);
          // Commit the response synchronously while the session, policy and exact publication are locked.
          const writeDeadline = setTimeout(() => {
            res.destroy();
            completeWrite();
          }, 8000);
          writeDeadline.unref();
          const completeWrite = () => {
            clearTimeout(writeDeadline);
            res.removeListener('finish', completeWrite);
            res.removeListener('close', completeWrite);
            image.release();
          };
          res.once('finish', completeWrite);
          res.once('close', completeWrite);
          committed = true;
          res.status(200).end(image.png);
          return true;
        },
      );
      if (!sent) throw changed();
    } catch (error) {
      if (res.headersSent) {
        this.logger.warn('Page authority handoff transaction closed after response commitment');
        return;
      }
      if (isViewerLockWait(error)) throw requirementsViewerProblem(auth.user, 'technical_requirements_viewer_busy', 503);
      if (release) await this.viewer.auditDeniedHandoff(error, auth.user, ip);
      throw error;
    } finally {
      if (!committed) release?.();
      req.removeListener('aborted', cancel);
      res.removeListener('close', cancel);
    }
  }
}
