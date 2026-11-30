import {
  forecastAdminDecisionInputSchema,
  forecastAdminIssueCellSchema,
  forecastAdminPreviewSchema,
  forecastAdminPublishInputSchema,
  forecastAdminReviewerSchema,
  forecastAdminReviewQuerySchema,
  forecastAdminReviewRowsSchema,
  forecastAdminVersionsQuerySchema,
  forecastAdminVersionsSchema,
  forecastCanonicalResolutionLineSchema,
  forecastCorrectionEvidenceSchema,
  forecastCorrectionOptionsSchema,
  forecastCorrectionOptionQuerySchema,
  forecastCorrectionRecheckInputSchema,
  forecastCorrectionRowNumberSchema,
  forecastSourceIssueFieldSchema,
  forecastVersionIdSchema,
  type ForecastAdminReviewRows,
} from '@imbc/contracts';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import type { AuthContext, AuthUser } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { ForecastPublicationService } from './forecast-publication.service.js';

const issueCellProjection = z.object({ ...forecastAdminIssueCellSchema.shape,
  correctionDefaults: z.object({ blank: z.boolean() }).optional(),
});
const negativeEvidence = z.object({
  canonicalLine: z.object({ version: z.literal(1), line: forecastCanonicalResolutionLineSchema }),
});
const reviewer = (actor: AuthUser) => ({
  expectedAccountId: actor.id,
  expectedOrganizationId: actor.organizationId,
});
const unavailable = () =>
  new ProblemException(503, 'forecast_review_unavailable', 'Проверка прогноза пока недоступна.');

function response<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw unavailable();
  return result.data;
}

function bindReview(actor: AuthUser, expected: { expectedAccountId: string; expectedOrganizationId: string }): void {
  if (expected.expectedAccountId !== actor.id || expected.expectedOrganizationId !== actor.organizationId)
    throw new ProblemException(409, 'forecast_reviewer_changed', 'Сеанс изменился. Обновите проверку прогноза.');
}

function reviewRowsResponse(
  versionId: string,
  actor: AuthUser,
  page: Awaited<ReturnType<ForecastPublicationService['reviewRows']>>,
  pageSize: number,
): ForecastAdminReviewRows {
  const last = page.rows.at(-1)?.rowNumber;
  const scope = {
    versionId,
    reviewer: reviewer(actor),
    nextAfterRow: last !== undefined && last < 1_048_576 && page.rows.length === pageSize ? last : null,
  };
  if (page.kind === 'eligible')
    return response(forecastAdminReviewRowsSchema, {
      ...scope,
      kind: page.kind,
      rows: page.rows.map(({ sourceId: _sourceId, ...line }) => line),
    });
  return response(forecastAdminReviewRowsSchema, {
    ...scope,
    kind: page.kind,
    rows: page.rows.map((row) => {
      let negativeAcceptanceLine = null;
      const issues = row.issues.map((issue) => {
        const field = response(forecastSourceIssueFieldSchema, issue.field);
        const cell = issue.sourceValues?.[field];
        if (
          row.decision === null &&
          row.issues.length === 1 &&
          issue.resolvedAt === null &&
          field === 'total_quantity' &&
          issue.problem === 'negative_quantity'
        ) {
          const evidence = negativeEvidence.safeParse(cell);
          if (evidence.success) negativeAcceptanceLine = evidence.data.canonicalLine.line;
        }
        const original = cell == null ? null : response(issueCellProjection, cell);
        return {
          field,
          problem: issue.problem,
          resolvedAt: issue.resolvedAt,
          // Reveal only the reported A:J cell, never its stored arbitrary keys or evidence blob.
          sourceCell: original && !original.correctionDefaults?.blank ? { kind: original.kind, value: original.value } : null,
        };
      });
      return { rowNumber: row.rowNumber, decision: row.decision, issues, negativeAcceptanceLine };
    }),
  });
}

@ApiTags('Forecast administration')
@CanInClass('forecast.manage', 'f_forecast')
@Controller('v1/admin/forecast/versions')
export class ForecastAdministrationController {
  constructor(private readonly editions: ForecastPublicationService) {}

  @Get()
  async versions(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    const input = parseOrThrow(forecastAdminVersionsQuerySchema, query);
    bindReview(auth.user, input);
    const page = await this.editions.listVersions(auth.user, input.before, input.size, auditIp(req));
    return response(forecastAdminVersionsSchema, { ...page, reviewer: reviewer(auth.user) });
  }

  @Get(':versionId/rows')
  async rows(@Auth() auth: AuthContext, @Param('versionId') id: string, @Query() query: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    const { expectedAccountId, expectedOrganizationId, ...input } = parseOrThrow(forecastAdminReviewQuerySchema, query);
    bindReview(auth.user, { expectedAccountId, expectedOrganizationId });
    const page = await this.editions.reviewRows(auth.user, versionId, input, auditIp(req));
    return reviewRowsResponse(versionId, auth.user, page, input.size);
  }

  @Get(':versionId/preview')
  async preview(@Auth() auth: AuthContext, @Param('versionId') id: string, @Query() query: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    bindReview(auth.user, parseOrThrow(forecastAdminReviewerSchema, query));
    const preview = await this.editions.versionDetail(auth.user, versionId, auditIp(req));
    return response(forecastAdminPreviewSchema, { ...preview, reviewer: reviewer(auth.user) });
  }

  @Get(':versionId/rows/:rowNumber/correction')
  async correctionEvidence(@Auth() auth: AuthContext, @Param('versionId') id: string,
    @Param('rowNumber') row: string, @Query() query: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    const rowNumber = parseOrThrow(forecastCorrectionRowNumberSchema, row);
    bindReview(auth.user, parseOrThrow(forecastAdminReviewerSchema, query));
    const material = await this.editions.correctionEvidence(auth.user, versionId, rowNumber, auditIp(req));
    return response(forecastCorrectionEvidenceSchema, { ...material, rowNumber, versionId, reviewer: reviewer(auth.user) });
  }

  @Post(':versionId/rows/:rowNumber/correction/recheck')
  @HttpCode(200)
  async recheckCorrection(@Auth() auth: AuthContext, @Param('versionId') id: string,
    @Param('rowNumber') row: string, @Body() body: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    const rowNumber = parseOrThrow(forecastCorrectionRowNumberSchema, row);
    const input = parseOrThrow(forecastCorrectionRecheckInputSchema, body);
    bindReview(auth.user, input);
    const material = await this.editions.correctionEvidence(auth.user, versionId, rowNumber, auditIp(req), input.selection);
    return response(forecastCorrectionEvidenceSchema, { ...material, rowNumber, versionId, reviewer: reviewer(auth.user) });
  }

  @Get(':versionId/correction-options')
  async correctionOptions(@Auth() auth: AuthContext, @Param('versionId') id: string, @Query() query: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    const input = parseOrThrow(forecastCorrectionOptionQuerySchema, query);
    bindReview(auth.user, input);
    const material = await this.editions.correctionOptions(auth.user, versionId, input, auditIp(req));
    return response(forecastCorrectionOptionsSchema, { ...material, versionId, kind: input.kind, parent: input.parent ?? null,
      reviewer: reviewer(auth.user) });
  }

  @Post(':versionId/decisions')
  @HttpCode(200)
  decide(@Auth() auth: AuthContext, @Param('versionId') id: string, @Body() body: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    const { expectedAccountId, expectedOrganizationId, ...input } = parseOrThrow(
      forecastAdminDecisionInputSchema,
      body,
    );
    bindReview(auth.user, { expectedAccountId, expectedOrganizationId });
    if (input.kind === 'correct') {
      const { confirmedClearKpved, ...choice } = input;
      return this.editions.decideRow(auth.user, versionId, choice, auditIp(req), confirmedClearKpved === true);
    }
    return this.editions.decideRow(auth.user, versionId, input, auditIp(req));
  }

  @Post(':versionId/publish')
  @HttpCode(200)
  publish(@Auth() auth: AuthContext, @Param('versionId') id: string, @Body() body: unknown, @Req() req: Request) {
    const versionId = parseOrThrow(forecastVersionIdSchema, id);
    const { expectedAccountId, expectedOrganizationId, ...input } = parseOrThrow(forecastAdminPublishInputSchema, body);
    bindReview(auth.user, { expectedAccountId, expectedOrganizationId });
    return this.editions.publish(auth.user, versionId, input, auditIp(req));
  }
}

// SME-06: the old class is reused by historical migration rehearsals. Only the expert route is mounted in the current API.
@Controller('v1/imbc/forecast/versions')
@CanInClass('forecast.publish', 'f_forecast')
export class ExpertForecastAdministrationController extends ForecastAdministrationController {
  constructor(service: ForecastPublicationService) { super(service); }
}
