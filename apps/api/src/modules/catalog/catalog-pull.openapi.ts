import { applyDecorators } from '@nestjs/common';
import { ApiQuery, ApiResponse, type SchemaObject } from '@nestjs/swagger';
import { ALLOWED_FILE_TYPES, catalogFilterSchema, catalogPublicCompanySchema, catalogPullPageSchema, fileContentQuerySchema } from '@imbc/contracts';
import { z } from 'zod';

export const PULL_BEARER_SCHEME = 'operatorPullKey';
export const PULL_FILE_PATH = 'v1/pull/catalog/files/{id}/content';

const companyName = 'OperatorPullCompany';
const pageName = 'OperatorPullPage';
const problemName = 'OperatorPullProblem';
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): SchemaObject {
  const { $schema: _dialect, ...shape } = z.toJSONSchema(schema, { io });
  return shape as SchemaObject;
}

// The shared catalog read schema normalizes some strings and UUIDs. Its input
// describes the same wire types and bounds without the in-memory transforms.
const company = jsonSchema(catalogPublicCompanySchema, 'input');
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
    errors: { type: 'array', items: { type: 'object', required: ['path', 'message'], properties: {
      path: { type: 'string' }, message: { type: 'string' },
    } } },
  },
};
const page = jsonSchema(catalogPullPageSchema, 'input');
export const pullOpenApiSchemas = {
  [companyName]: company,
  [pageName]: { ...page, properties: { ...page.properties,
    items: { type: 'array', items: ref(companyName) },
  } } satisfies SchemaObject,
  [problemName]: problem,
};

const filters = jsonSchema(catalogFilterSchema, 'output').properties ?? {};
export const pullSearchQuery = () => applyDecorators(...Object.entries(filters).map(([name, schema]) =>
  name === 'work'
    ? ApiQuery({ name, required: false, style: 'form', explode: false, schema,
        description: 'Personal activity is available only to a signed-in operator in the portal. Supplying this filter with a Pull API key returns 403; it never exposes personal activity.' })
    : name === 'adata'
    // «Проверка Adata» (delta v1.4, 30.11.2026) is a portal catalogue filter; the Pull API does not offer the DD result.
    ? ApiQuery({ name, required: false, schema,
        description: 'The due diligence (Adata) filter is available only in the signed-in portal catalogue. Supplying it with a Pull API key returns 403.' })
    : 'type' in schema && schema.type === 'array'
    ? ApiQuery({ name, schema, required: false, style: 'form', explode: false,
        description: 'Comma-separated values; repeated parameters are also accepted. Values within this filter are ORed.' })
    : 'type' in schema && schema.type === 'boolean'
      ? ApiQuery({ name, required: false, schema: { type: 'string', enum: ['true', 'false', '1', '0'] } })
      : ApiQuery({ name, schema, required: false }),
));

export const pullVersionQuery = () => ApiQuery({
  name: 'version',
  required: false,
  schema: jsonSchema(fileContentQuerySchema, 'input').properties?.version,
  description: 'Omit to select the latest version available in the verified catalog.',
});

export const pullPageResponse = () => ApiResponse({
  status: 200, description: 'Page of verified company cards visible to the operator.',
  content: { 'application/json': { schema: ref(pageName) } },
});
export const pullCompanyResponse = () => ApiResponse({
  status: 200, description: 'Verified company card with fields allowed by the current operator policy.',
  content: { 'application/json': { schema: ref(companyName) } },
});
export const pullFileResponse = () => ApiResponse({
  status: 200, description: 'Authorized bytes for the specified file version.',
  headers: {
    'Content-Length': { schema: { type: 'integer', minimum: 0 } },
    'Content-Disposition': { schema: { type: 'string' }, description: 'Attachment with its verified filename.' },
  },
  content: Object.fromEntries(Object.keys(ALLOWED_FILE_TYPES).map(type =>
    [type, { schema: { type: 'string', format: 'binary' } }])),
});

function pullProblem(status: number, description: string) {
  return ApiResponse({ status, description,
    content: { 'application/problem+json': { schema: ref(problemName) } },
  });
}
export const pullCommonProblems = () => applyDecorators(
  pullProblem(400, 'Invalid path parameter or filter.'),
  pullProblem(401, 'Missing, invalid, expired or revoked operator API key.'),
  pullProblem(403, 'Current operator policy does not allow Pull API or catalog access.'),
);
export const pullNotFound = (description: string) => pullProblem(404, description);
export const pullFileProblems = () => applyDecorators(
  pullNotFound('File or requested version is unavailable to this operator.'),
  pullProblem(409, 'The selected file content is missing, unverified or corrupt.'),
  pullProblem(503, 'Object storage is unavailable.'),
);
