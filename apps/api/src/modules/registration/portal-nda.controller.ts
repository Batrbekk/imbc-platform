import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  ndaAdminScopeHeaders,
  ndaAdminScopeSchema,
  portalNdaDraftInput,
  portalNdaEditionTexts,
  portalNdaPublish,
  portalNdaRemove,
} from '@imbc/contracts';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { AuditService } from '../../common/audit.service.js';
import { auditIp } from '../../common/audit-ip.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { NdaPublicationService } from './nda-publication.service.js';
import { listDocuments, readDocument, saveDocument, mapNdaError } from './portal-nda-store.js';
const filter = z.strictObject({
  offset: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,5})$/)
    .transform(Number)
    .optional(),
});
function scope(r: Request) {
  return parseOrThrow(ndaAdminScopeSchema, {
    accountId: r.header(ndaAdminScopeHeaders.account),
    organizationId: r.header(ndaAdminScopeHeaders.organization),
  });
}
@Controller('v1/admin/nda/documents')
@Can('forecast.manage')
export class PortalNdaController {
  constructor(
    private readonly nda: NdaPublicationService,
    private readonly audit: AuditService,
  ) {}
  @Get() @Header('Cache-Control', 'private, no-store') list(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
  ) {
    return this.nda.run(a.user, auditIp(r), (tx) => listDocuments(tx, parseOrThrow(filter, q).offset ?? 0), scope(r));
  }
  @Get(':id') @Header('Cache-Control', 'private, no-store') read(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') id: string,
  ) {
    return this.nda.run(a.user, auditIp(r), (tx) => readDocument(tx, parseOrThrow(z.uuid(), id)), scope(r));
  }
  @Put(':id') @Header('Cache-Control', 'private, no-store') save(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') raw: string,
    @Body() body: unknown,
  ) {
    const id = parseOrThrow(z.uuid(), raw),
      d = parseOrThrow(portalNdaDraftInput, body),
      ip = auditIp(r);
    return this.nda
      .run(a.user, ip, (tx) => saveDocument(tx, a.user, id, d, ip, this.audit), scope(r))
      .catch(mapNdaError);
  }
  @Post(':id/publish') @Header('Cache-Control', 'private, no-store') publish(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') raw: string,
    @Body() body: unknown,
  ) {
    const id = parseOrThrow(z.uuid(), raw),
      d = parseOrThrow(portalNdaPublish, body),
      ip = auditIp(r);
    return this.nda
      .run(
        a.user,
        ip,
        async (tx) => {
          const document = await readDocument(tx, id);
          if (!portalNdaEditionTexts.safeParse(document.texts).success)
            throw new ProblemException(422, 'nda_content_invalid', 'Заполните тексты на трёх языках.');
          const v = (
            await tx.execute<{ version_id: string; n: number; created: boolean }>(
              sql`select * from portal_nda_publish(${a.user.id}::uuid,${a.user.organizationId}::uuid,${id}::uuid,${d.revision}::int,${d.previousVersionNumber}::int,${d.operationKey}::uuid)`,
            )
          ).rows[0]!;
          if (v.created)
            await this.audit.record(
              {
                userId: a.user.id,
                organizationId: a.user.organizationId,
                action: 'nda.published',
                objectType: 'nda_version',
                objectId: v.version_id,
                ip,
                diff: { version: v.n, previousVersion: d.previousVersionNumber },
              },
              tx,
            );
          return readDocument(tx, id);
        },
        scope(r),
      )
      .catch(mapNdaError);
  }
  @Delete(':id') @Header('Cache-Control', 'private, no-store') remove(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') raw: string,
    @Body() body: unknown,
  ) {
    const id = parseOrThrow(z.uuid(), raw),
      d = parseOrThrow(portalNdaRemove, body),
      ip = auditIp(r);
    return this.nda
      .run(
        a.user,
        ip,
        async (tx) => {
          await tx.execute(
            sql`select portal_nda_remove(${a.user.id}::uuid,${a.user.organizationId}::uuid,${id}::uuid,${d.revision}::int)`,
          );
          await this.audit.record(
            {
              userId: a.user.id,
              organizationId: a.user.organizationId,
              ip,
              action: 'nda.draft_removed',
              objectType: 'nda_version',
              objectId: id,
              diff: { revision: d.revision },
            },
            tx,
          );
          return { id };
        },
        scope(r),
      )
      .catch(mapNdaError);
  }
}
