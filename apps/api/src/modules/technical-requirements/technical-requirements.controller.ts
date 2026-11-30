import {
  technicalRequirementsAdminPageQuerySchema,
  technicalRequirementsCreateInputSchema,
  technicalRequirementsIdSchema,
  technicalRequirementsKindSchema,
  technicalRequirementsReferenceInputSchema,
  technicalRequirementsRemoveInputSchema,
  technicalRequirementsRenameInputSchema,
  technicalRequirementsRetireInputSchema,
  technicalRequirementsUploadFormSchema,
} from '@imbc/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { acceptUpload, uploadInterceptor } from '../files/upload.js';
import { TechnicalRequirementsService } from './technical-requirements.service.js';

const productId = (value: unknown) => parseOrThrow(technicalRequirementsIdSchema, value);
const kind = (value: unknown) => parseOrThrow(technicalRequirementsKindSchema, value);

@Injectable()
export class TechnicalRequirementsUploadGuard implements CanActivate {
  constructor(private readonly requirements: TechnicalRequirementsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (!req.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
    kind(req.params.kind);
    await this.requirements.authorizeUpload(req.auth.user, productId(req.params.productId), auditIp(req));
    return true;
  }
}

@ApiTags('Technical requirements administration')
@CanInClass('forecast.manage', 'f_forecast')
@Controller('v1/admin/technical-requirements/products')
export class TechnicalRequirementsController {
  constructor(private readonly requirements: TechnicalRequirementsService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.requirements.list(
      auth.user,
      parseOrThrow(technicalRequirementsAdminPageQuerySchema, query),
      auditIp(req),
    );
  }

  @Get(':productId')
  detail(@Auth() auth: AuthContext, @Param('productId') id: string, @Query() query: unknown, @Req() req: Request) {
    return this.requirements.detail(
      auth.user,
      productId(id),
      parseOrThrow(technicalRequirementsAdminPageQuerySchema, query),
      auditIp(req),
    );
  }

  @Post()
  @HttpCode(201)
  create(@Auth() auth: AuthContext, @Body() body: unknown, @Req() req: Request) {
    return this.requirements.changeProduct(
      auth.user,
      null,
      {
        ...parseOrThrow(technicalRequirementsCreateInputSchema, body),
        kind: 'create',
      },
      auditIp(req),
    );
  }

  @Post(':productId/rename')
  @HttpCode(200)
  rename(@Auth() auth: AuthContext, @Param('productId') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.requirements.changeProduct(
      auth.user,
      productId(id),
      {
        ...parseOrThrow(technicalRequirementsRenameInputSchema, body),
        kind: 'rename',
      },
      auditIp(req),
    );
  }

  @Post(':productId/retire')
  @HttpCode(200)
  @ApiBody({
    schema: {
      type: 'object',
      required: [
        'expectedAccountId',
        'expectedOrganizationId',
        'expectedProductLabel',
        'expectedStrFileId',
        'expectedKtreFileId',
      ],
      properties: {
        expectedAccountId: { type: 'string', format: 'uuid' },
        expectedOrganizationId: { type: 'string', format: 'uuid' },
        expectedProductLabel: { type: 'string' },
        expectedStrFileId: { type: 'string', format: 'uuid', nullable: true, description: 'Current STR row or null' },
        expectedKtreFileId: { type: 'string', format: 'uuid', nullable: true, description: 'Current KTRE row or null' },
      },
    },
  })
  retire(@Auth() auth: AuthContext, @Param('productId') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.requirements.changeProduct(
      auth.user,
      productId(id),
      {
        ...parseOrThrow(technicalRequirementsRetireInputSchema, body),
        kind: 'retire',
      },
      auditIp(req),
    );
  }

  @Post(':productId/files/:kind/upload')
  @HttpCode(200)
  @UseGuards(TechnicalRequirementsUploadGuard)
  @UseInterceptors(uploadInterceptor())
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'expectedAccountId', 'expectedOrganizationId', 'expectedCurrentFileId', 'statement'],
      properties: {
        file: { type: 'string', format: 'binary' },
        expectedAccountId: { type: 'string', format: 'uuid' },
        expectedOrganizationId: { type: 'string', format: 'uuid' },
        expectedCurrentFileId: { type: 'string', description: 'Current document UUID or none' },
        statement: { type: 'string' },
      },
    },
  })
  async upload(
    @Auth() auth: AuthContext,
    @Param('productId') id: string,
    @Param('kind') type: string,
    @Body() body: unknown,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    const input = parseOrThrow(technicalRequirementsUploadFormSchema, body);
    return this.requirements.upload(
      auth.user,
      productId(id),
      kind(type),
      input,
      await acceptUpload(file),
      auditIp(req),
    );
  }

  @Post(':productId/files/:kind/reference')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Attach a registered PDF that has never been attached to technical requirements',
    description: 'A document object recorded in retained history cannot be attached again, even with another version.',
  })
  reference(
    @Auth() auth: AuthContext,
    @Param('productId') id: string,
    @Param('kind') type: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    return this.requirements.reference(
      auth.user,
      productId(id),
      kind(type),
      parseOrThrow(technicalRequirementsReferenceInputSchema, body),
      auditIp(req),
    );
  }

  @Post(':productId/files/:kind/remove')
  @HttpCode(200)
  remove(
    @Auth() auth: AuthContext,
    @Param('productId') id: string,
    @Param('kind') type: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    return this.requirements.remove(
      auth.user,
      productId(id),
      kind(type),
      parseOrThrow(technicalRequirementsRemoveInputSchema, body),
      auditIp(req),
    );
  }
}

// SME-06: the old class is reused by historical migration rehearsals. Only the expert route is mounted in the current API.
@Controller('v1/imbc/technical-requirements/products')
@CanInClass('forecast.publish', 'f_forecast')
export class ExpertTechnicalRequirementsController extends TechnicalRequirementsController {
  constructor(service: TechnicalRequirementsService) { super(service); }
}
