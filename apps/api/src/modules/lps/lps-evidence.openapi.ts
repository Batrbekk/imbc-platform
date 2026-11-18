import {
  lpsEvidencePageSchema,
  lpsEvidenceQuerySchema,
  lpsSourceResolutionPageSchema,
  lpsSourceResolutionSchema,
  lpsSourceResolutionWriteSchema,
  lpsUuidSchema,
} from '@imbc/contracts';
import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, type SchemaObject } from '@nestjs/swagger';
import { z } from 'zod';

function wireSchema(schema: z.ZodType): SchemaObject {
  // The input view strips in-memory transforms (e.g. UUID normalization).
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, { io: 'input' });
  return json as SchemaObject;
}

const uuid = wireSchema(lpsUuidSchema);
const pagination = wireSchema(lpsEvidenceQuerySchema).properties ?? {};
const privateHeaders = { 'Cache-Control': { schema: { type: 'string', enum: ['no-store'] } } };
const problem: SchemaObject = {
  type: 'object',
  required: ['type', 'title', 'status', 'instance', 'code'],
  properties: {
    type: { type: 'string', format: 'uri-reference' },
    title: { type: 'string' },
    status: { type: 'integer' },
    instance: { type: 'string', format: 'uri-reference' },
    code: { type: 'string' },
    detail: { type: 'string' },
    errors: {
      type: 'array',
      items: { type: 'object', required: ['path', 'message'], properties: {
        path: { type: 'string' }, message: { type: 'string' },
      } },
    },
  },
};
const write = wireSchema(lpsSourceResolutionWriteSchema);
const writeRequest: SchemaObject = {
  ...write,
  properties: {
    ...write.properties,
    expectedAccountId: { ...uuid, description: 'Account ID of the IMBC staff editor who prepared the decision.' },
    expectedOrganizationId: { ...uuid, description: 'Organization ID of the same editor.' },
    expectedRole: { ...write.properties?.expectedRole, description: 'Current staff role of the same editor.' },
    operationKey: { ...uuid, description: 'Reuse this UUID only when retrying the identical request.' },
    supersedesId: { ...write.properties?.supersedesId, description: 'Current resolution ID, or null if there is no resolution.' },
    decision: {
      // JSON Schema length applies before normalization; the runtime checks the trimmed string.
      type: 'string',
      description: 'Plain text. After trimming surrounding whitespace, the decision must contain 1 to 10,000 UTF-16 code units and no NUL.',
    },
  },
};
const staff = 'Requires a signed-in IMBC SME, administrator, or general director with current LPS access.';
const csrf = 'A session-cookie request must send a same-origin Origin or Referer. If both are sent, Origin takes precedence.';
const denied = 'Current LPS permission or a session gate refused access';
const gateCodes = 'forbidden, responsibility_required, initial_nda_required';

const error = (status: number, description: string, code?: string) => ApiResponse({
  status, description, headers: privateHeaders,
  content: { 'application/problem+json': {
    schema: code ? { ...problem, properties: { ...problem.properties, code: { type: 'string', const: code } } } : problem,
  } },
});
const success = (status: number, schema: z.ZodType, description: string) => ApiResponse({
  status, description, headers: privateHeaders,
  content: { 'application/json': { schema: wireSchema(schema) } },
});
const common = (row: boolean, appending = false) => [
  ApiCookieAuth(),
  ApiParam({ name: 'id', required: true, schema: uuid, description: 'LPS entry UUID.' }),
  ...(row ? [ApiParam({ name: 'rowId', required: true, schema: uuid, description: 'Linked original source row UUID.' })] : []),
  error(400, appending ? 'Invalid path UUID or decision body (validation).' : 'Invalid path UUID or pagination query (validation).'),
  error(401, 'No live session, or second-factor verification is still required (unauthenticated, mfa_required).'),
  error(403, appending
    ? `${denied}, the editor differs from the session actor, or the same-origin check failed (${gateCodes}, lps_evidence_session_changed, bad_origin).`
    : `${denied} (${gateCodes}).`),
  error(404, row ? 'The live entry or its linked source row is unavailable (lps_evidence_missing).'
    : 'The live LPS entry is unavailable (lps_evidence_missing).'),
  error(503, 'The service timed out waiting for a database lock or statement; retry later (busy).'),
];

export function lpsSourceReadApi(history = false) {
  return applyDecorators(
    ApiOperation({
      summary: history ? 'Read the history of decisions for a linked LPS source row' : 'Read the original source evidence for an LPS entry',
      description: `${staff} ${history
        ? 'Results are ordered newest revision first.'
        : 'Only linked, accepted import evidence is returned. Source cell formulas, hyperlinks and comments are inert text.'} Only offset and limit query parameters are accepted.`,
    }),
    ...common(history),
    ...Object.entries(pagination).map(([name, schema]) => ApiQuery({ name, schema, required: false })),
    history ? success(200, lpsSourceResolutionPageSchema, 'Page of immutable resolution receipts.')
      : success(200, lpsEvidencePageSchema, 'Page of original source rows, accepted plans and current resolutions.'),
  );
}

export function lpsSourceAppendApi() {
  return applyDecorators(
    ApiOperation({
      summary: 'Append a decision for a linked LPS source row',
      description: [
        staff,
        csrf,
        'The expected account, organization and role must match the current authenticated editor.',
        'Send the current supersedesId (null for the first decision).',
        'Retrying the identical request with the same operationKey returns the original receipt without creating another revision.',
        'After a conflict, read the current history before attempting another append.',
        'Original evidence and previous decisions are immutable.',
      ].join(' '),
    }),
    ...common(true, true),
    ApiHeader({ name: 'Origin', required: false, schema: { type: 'string', format: 'uri' }, description: csrf }),
    ApiHeader({ name: 'Referer', required: false, schema: { type: 'string', format: 'uri' }, description: csrf }),
    ApiBody({ required: true, schema: writeRequest }),
    success(201, lpsSourceResolutionSchema, 'Receipt for a new revision or the original receipt on identical retry.'),
    error(409, 'The current head changed or this key was used for a different request (lps_evidence_conflict, lps_evidence_operation_reused).'),
    error(413, 'The JSON body exceeded the HTTP size limit.', 'request_too_large'),
  );
}
