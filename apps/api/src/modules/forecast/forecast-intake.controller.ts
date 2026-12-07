import {
  LOCALES,
  forecastBookReferencesCommandSchema,
  expertForecastBookReferencesCommandSchema,
  forecastBookReferencesSchema,
  forecastIntakeAliasBytes,
  forecastIntakeApprovalCommandSchema,
  forecastIntakeApprovalReceiptSchema,
  forecastIntakeReviewCommandSchema,
  forecastIntakeReviewSchema,
  forecastIntakeStageCommandSchema,
  forecastIntakeStageReceiptSchema,
} from '@imbc/contracts';
import { Body, Controller, HttpCode, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import type { AuthContext, AuthUser } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { acceptUpload, uploadInterceptor } from '../files/upload.js';
import { UploadSlots } from '../files/upload-slots.js';
import { ForecastIntakeService } from './forecast-intake.service.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// A workbook can require substantial memory after decompression. Share the normal
// upload cap and hold one intake slot through the last parser/database step.
const intakeTransport = uploadInterceptor({
  fields: 1,
  fieldSize: forecastIntakeAliasBytes + 1024,
  processingSlots: new UploadSlots({ process: 1, account: 1 }),
});
const multipart = z.strictObject({ input: z.string().min(1) });

function command<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const { input } = parseOrThrow(multipart, body);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new ProblemException(400, 'forecast_intake_input_invalid', 'Параметры импорта не прочитаны.');
  }
  return parseOrThrow(schema, parsed);
}

const reviewer = (actor: AuthUser) => ({
  expectedAccountId: actor.id,
  expectedOrganizationId: actor.organizationId,
});
function bindReview(actor: AuthUser, expectedAccountId: string, expectedOrganizationId: string) {
  if (actor.id !== expectedAccountId || actor.organizationId !== expectedOrganizationId)
    throw new ProblemException(409, 'forecast_reviewer_changed', 'Сеанс изменился. Откройте импорт заново.');
}
async function workbook(file: Express.Multer.File | undefined) {
  const uploaded = await acceptUpload(file);
  if (uploaded.mediaType !== XLSX)
    throw new ProblemException(415, 'invalid_forecast_xlsx', 'Загрузите книгу в формате XLSX.');
  return uploaded.bytes;
}
function response<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new ProblemException(503, 'forecast_review_unavailable', 'Проверка прогноза пока недоступна.');
  return parsed.data;
}

@ApiTags('Forecast administration')
@ApiConsumes('multipart/form-data')
@CanInClass('forecast.manage', 'f_forecast')
@UseInterceptors(intakeTransport)
@Controller('v1/admin/forecast/intake')
export class ForecastIntakeController {
  constructor(private readonly intake: ForecastIntakeService) {}

  /** FC-10, решение IMBC 01.12.2026: справочники утверждённой книги заводятся из неё самой. */
  @Post('references')
  @HttpCode(200)
  async references(@Auth() auth: AuthContext, @Body() body: unknown, @UploadedFile() file: Express.Multer.File | undefined, @Req() request: Request) {
    const { expectedAccountId, expectedOrganizationId, ...input } = command(auth.user.role === 'expert' ? expertForecastBookReferencesCommandSchema : forecastBookReferencesCommandSchema, body);
    bindReview(auth.user, expectedAccountId, expectedOrganizationId);
    const prepared = await this.intake.prepareBookReferences(auth.user, await workbook(file), input, auditIp(request));
    return response(forecastBookReferencesSchema, { ...prepared, reviewer: reviewer(auth.user) });
  }

  @Post('review')
  @HttpCode(200)
  async review(@Auth() auth: AuthContext, @Body() body: unknown, @UploadedFile() file: Express.Multer.File | undefined, @Req() request: Request) {
    const { expectedAccountId, expectedOrganizationId, ...input } = command(forecastIntakeReviewCommandSchema, body);
    bindReview(auth.user, expectedAccountId, expectedOrganizationId);
    const {
      preview, sensitiveTerms, classificationLabels, sourceSha256, horizonEndYear, referenceSha256, sourceRows, draftRows, withheldRows, issueCount,
    } = await this.intake.reviewPreparation(auth.user, await workbook(file), input, auditIp(request));
    return response(forecastIntakeReviewSchema, {
      reviewer: reviewer(auth.user), sourceSha256, horizonEndYear, referenceSha256, sourceRows, draftRows, withheldRows, issueCount,
      // FC-05: row numbers and found words only, for the IMBC specialist in either import form.
      sensitiveTerms,
      ...(request.get('x-imbc-forecast-preview') === '1' ? {preview} : {}),
      classificationLabels: classificationLabels.map(({ names, ...label }) => ({
        ...label,
        names: Object.fromEntries(LOCALES.flatMap(locale => typeof names[locale] === 'string' ? [[locale, names[locale]]] : [])),
      })),
    });
  }

  @Post('approve')
  @HttpCode(200)
  async approve(@Auth() auth: AuthContext, @Body() body: unknown, @UploadedFile() file: Express.Multer.File | undefined, @Req() request: Request) {
    const { expectedAccountId, expectedOrganizationId, ...input } = command(forecastIntakeApprovalCommandSchema, body);
    bindReview(auth.user, expectedAccountId, expectedOrganizationId);
    const approved = await this.intake.approvePreparation(auth.user, await workbook(file), input, auditIp(request));
    return response(forecastIntakeApprovalReceiptSchema, {
      ...approved, reviewer: reviewer(auth.user), approvedAt: new Date(approved.approvedAt).toISOString(),
    });
  }

  @Post('stage')
  @HttpCode(200)
  async stage(@Auth() auth: AuthContext, @Body() body: unknown, @UploadedFile() file: Express.Multer.File | undefined, @Req() request: Request) {
    const { expectedAccountId, expectedOrganizationId, ...input } = command(forecastIntakeStageCommandSchema, body);
    bindReview(auth.user, expectedAccountId, expectedOrganizationId);
    const staged = await this.intake.stage(auth.user, await workbook(file), input, auditIp(request));
    return response(forecastIntakeStageReceiptSchema, { ...staged, reviewer: reviewer(auth.user) });
  }
}

// SME-06, P1-10: the base class is the administrator's route (forecast.manage, 0124); this one is the SME's.
@Controller('v1/imbc/forecast/intake')
@CanInClass('forecast.publish', 'f_forecast')
export class ExpertForecastIntakeController extends ForecastIntakeController {
  constructor(service: ForecastIntakeService) { super(service); }
}
