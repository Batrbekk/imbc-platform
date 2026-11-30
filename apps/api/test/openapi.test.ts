import { ALLOWED_FILE_TYPES, catalogFilterSchema, lpsSourceResolutionWriteSchema } from '@imbc/contracts';
import { NestFactory } from '@nestjs/core';
import type { OpenAPIObject, OperationObject, ParameterObject, ResponseObject } from '@nestjs/swagger';
import { beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { HTTP_PREFIX } from '../src/common/http.js';
import { createOpenApiDocument } from '../src/common/openapi.js';

const pull = '/api/v1/pull/catalog';
let document: OpenAPIObject;

beforeAll(async () => {
  const app = await NestFactory.create(AppModule, { preview: true, logger: false, abortOnError: false });
  app.setGlobalPrefix(HTTP_PREFIX);
  document = createOpenApiDocument(app, 'custom-session');
});

function response(operation: OperationObject | undefined, code: number): ResponseObject {
  const value = operation?.responses[code];
  if (!value || '$ref' in value) throw new Error(`Missing response ${code}`);
  return value;
}

describe('OpenAPI 3.1: staff LPS source evidence', () => {
  const evidence = '/api/v1/lps/entries/{id}/source-evidence';
  const history = `${evidence}/{rowId}/resolutions`;

  it('publishes precisely the three staff operations with cookie security, private caching, and real statuses', () => {
    expect(document.openapi).toBe('3.1.0');
    // Owner decision 30.11.2026 (delta v1.4): the operator reads the same source rows read-only through its own route.
    expect(Object.keys(document.paths).filter(path => path.startsWith('/api/v1/lps/') && path.includes('/source-evidence')).sort())
      .toEqual([evidence, history, '/api/v1/lps/operator/projects/{id}/source-evidence']);
    expect(Object.keys(document.paths[evidence] ?? {})).toEqual(['get']);
    expect(Object.keys(document.paths[history] ?? {}).sort()).toEqual(['get', 'post']);
    expect(document.components?.securitySchemes?.cookie).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'custom-session' });

    for (const [operation, paths, success] of [
      [document.paths[evidence]?.get, ['id'], 200],
      [document.paths[history]?.get, ['id', 'rowId'], 200],
      [document.paths[history]?.post, ['id', 'rowId'], 201],
    ] as const) {
      expect(operation?.security).toEqual([{ cookie: [] }]);
      expect(operation?.description).toContain('IMBC SME, administrator, or general director');
      const params = operation?.parameters?.filter((parameter): parameter is ParameterObject => !('$ref' in parameter));
      const pathParams = params?.filter(param => param.in === 'path');
      expect(pathParams?.map(({ name }) => name).sort()).toEqual(paths);
      for (const param of pathParams ?? []) expect(param).toMatchObject({ required: true, schema: { type: 'string', format: 'uuid' } });
      const codes = [400, 401, 403, 404, ...(success === 201 ? [409, 413] : []), 503];
      expect(Object.keys(operation?.responses ?? {}).map(Number).sort()).toEqual([success, ...codes]);
      for (const code of [success, ...codes]) {
        const reply = response(operation, code);
        expect(reply.headers?.['Cache-Control']).toEqual({ schema: { type: 'string', enum: ['no-store'] } });
        expect(reply.content?.[code === success ? 'application/json' : 'application/problem+json']?.schema).toBeDefined();
      }
    }
  });

  it('includes bounded paging and the original-cell, accepted-plan, and chronological receipt shapes', () => {
    for (const path of [evidence, history]) {
      const params = document.paths[path]?.get?.parameters?.filter((parameter): parameter is ParameterObject => !('$ref' in parameter));
      const query = params?.filter(param => param.in === 'query').sort((a, b) => a.name.localeCompare(b.name));
      expect(query).toEqual([
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } },
        { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 2_147_483_647, default: 0 } },
      ]);
    }
    expect(response(document.paths[evidence]?.get, 200).content?.['application/json']?.schema).toMatchObject({
      additionalProperties: false,
      properties: { items: { items: { properties: {
        raw: { properties: { cells: { items: { properties: {
          formula: { type: ['string', 'null'] }, hyperlink: { type: ['string', 'null'] }, numericLexical: { type: ['string', 'null'] },
        } } } } },
        acceptedPlan: { properties: { outcome: { enum: ['imported', 'flagged'] } } },
        currentResolution: { anyOf: [expect.objectContaining({ required: expect.arrayContaining(['recordedBy', 'supersedesId']) }), { type: 'null' }] },
      } } } },
    });
    const historyOperation = document.paths[history]?.get;
    expect(historyOperation?.description).toContain('newest revision first');
    const receipt = response(document.paths[history]?.post, 201).content?.['application/json']?.schema;
    expect(receipt).toMatchObject({
      required: ['id', 'revision', 'supersedesId', 'decision', 'recordedBy', 'recordedAt'],
      additionalProperties: false,
      properties: {
        recordedBy: { format: 'uuid' }, recordedAt: { format: 'date-time' },
        decision: { type: 'string', minLength: 1, maxLength: 10_000 },
      },
    });
    expect(response(historyOperation, 200).content?.['application/json']?.schema).toMatchObject({
      required: expect.arrayContaining(['entryId', 'rowId', 'offset', 'limit', 'total', 'items']),
      properties: { items: { type: 'array', items: receipt } },
    });
  });

  it('documents the required actor binding, same-origin checks, idempotent retry and conflicts', () => {
    const append = document.paths[history]?.post;
    const body = append?.requestBody;
    if (!body || '$ref' in body) throw new Error('Missing source resolution request body');
    expect(body.required).toBe(true);
    expect(body.content['application/json']?.schema).toMatchObject({
      additionalProperties: false,
      required: ['expectedAccountId', 'expectedOrganizationId', 'expectedRole', 'operationKey', 'supersedesId', 'decision'],
      properties: {
        expectedAccountId: { type: 'string', format: 'uuid' }, expectedOrganizationId: { type: 'string', format: 'uuid' },
        expectedRole: { enum: ['expert', 'administrator', 'director'] },
        operationKey: { type: 'string', format: 'uuid' },
        supersedesId: { anyOf: [expect.objectContaining({ type: 'string', format: 'uuid' }), { type: 'null' }] },
        decision: { type: 'string' },
      },
    });
    for (const name of ['Origin', 'Referer']) expect(append?.parameters).toContainEqual(expect.objectContaining({
      name, in: 'header', required: false,
      description: expect.stringContaining('same-origin Origin or Referer'),
    }));
    expect(append?.description).toContain('same operationKey returns the original receipt');
    expect(response(append, 403).description).toContain('lps_evidence_session_changed, bad_origin');
    expect(response(append, 409).description).toContain('lps_evidence_conflict, lps_evidence_operation_reused');
    expect(response(append, 413).content?.['application/problem+json']?.schema).toMatchObject({
      required: expect.arrayContaining(['code']),
      properties: { code: { type: 'string', const: 'request_too_large' } },
    });
  });

  it('does not apply stored-decision length to a padded request accepted by the live contract', () => {
    const decision = 'a'.repeat(10_000);
    const padded = ` ${decision} \n`;
    expect(padded.length).toBeGreaterThan(10_000);
    expect(lpsSourceResolutionWriteSchema.parse({
      expectedAccountId: '00000000-0000-4000-8000-000000000001',
      expectedOrganizationId: '00000000-0000-4000-8000-000000000002',
      operationKey: '00000000-0000-4000-8000-000000000003',
      expectedRole: 'expert', supersedesId: null, decision: padded,
    }).decision).toBe(decision);

    const body = document.paths[history]?.post?.requestBody;
    const schema = body && !('$ref' in body) && body.content['application/json']?.schema;
    const input = schema && !('$ref' in schema) && schema.properties?.decision;
    expect(input).toMatchObject({ type: 'string', description: expect.stringMatching(/After trimming.*10,000 UTF-16 code units/) });
    expect(input).not.toHaveProperty('minLength');
    expect(input).not.toHaveProperty('maxLength');
  });
});

describe('OpenAPI 3.1: Operator Pull API', () => {
  it('uses the issued Bearer credential on all Pull methods and keeps the browser cookie separate', () => {
    expect(document.openapi).toBe('3.1.0');
    expect(document.components?.securitySchemes).toMatchObject({
      cookie: { type: 'apiKey', in: 'cookie', name: 'custom-session' },
      operatorPullKey: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque' },
    });
    const file = document.paths[`${pull}/files/{id}/content`];
    const operations = [document.paths[pull]?.get, document.paths[`${pull}/{id}`]?.get, file?.get, file?.head];
    for (const operation of operations) expect(operation?.security).toEqual([{ operatorPullKey: [] }]);
    expect(document.paths['/api/v1/admin/pull-api/{organizationId}']?.post?.security ?? [])
      .not.toContainEqual({ operatorPullKey: [] });
  });

  it('describes every search parameter, including CSV and boolish values, and returns complete company cards', () => {
    const search = document.paths[pull]?.get;
    const parameters = search?.parameters?.filter((parameter): parameter is ParameterObject => !('$ref' in parameter));
    expect(parameters?.map(({ name }) => name).sort()).toEqual(Object.keys(catalogFilterSchema.shape).sort());
    expect(parameters?.find(({ name }) => name === 'work')).toMatchObject({
      in: 'query', description: expect.stringContaining('returns 403'), schema: { type: 'array', items: { enum: ['cooperation', 'visits', 'notes'] } },
    });
    expect(parameters?.find(({ name }) => name === 'adata')).toMatchObject({ in: 'query', description: expect.stringContaining('returns 403') });
    expect(parameters?.find(({ name }) => name === 'tier')).toMatchObject({
      in: 'query', style: 'form', explode: false, schema: { type: 'array', items: { enum: ['tier_1', 'tier_2', 'tier_3'] } },
    });
    expect(parameters?.find(({ name }) => name === 'surveyed')?.schema)
      .toEqual({ type: 'string', enum: ['true', 'false', '1', '0'] });
    expect(parameters?.find(({ name }) => name === 'pageSize')?.schema)
      .toMatchObject({ type: 'integer', minimum: 1, maximum: 100, default: 25 });
    const schemas = document.components?.schemas;
    expect(response(search, 200).content?.['application/json']?.schema)
      .toEqual({ $ref: '#/components/schemas/OperatorPullPage' });
    expect(schemas?.OperatorPullPage).toMatchObject({
      additionalProperties: false,
      properties: { contractVersion: { const: 2 }, items: { items: { $ref: '#/components/schemas/OperatorPullCompany' } } },
    });
    const detail = document.paths[`${pull}/{id}`]?.get;
    expect(response(detail, 200).content?.['application/json']?.schema)
      .toEqual({ $ref: '#/components/schemas/OperatorPullCompany' });
    expect(schemas?.OperatorPullCompany).toMatchObject({
      additionalProperties: false, properties: { verifiedSections: expect.any(Object) },
    });
    expect(response(detail, 404).content?.['application/problem+json']?.schema)
      .toEqual({ $ref: '#/components/schemas/OperatorPullProblem' });
  });

  it('publishes GET binary types and headers and a bodyless HEAD for the same versions and statuses', () => {
    const { get, head } = document.paths[`${pull}/files/{id}/content`] ?? {};
    expect(get?.parameters).toContainEqual(expect.objectContaining({
      name: 'version', in: 'query', required: false, schema: { type: 'string', pattern: '^[1-9]\\d{0,8}$' },
    }));
    const getResponse = response(get, 200);
    expect(Object.keys(getResponse.content ?? {}).sort()).toEqual(Object.keys(ALLOWED_FILE_TYPES).sort());
    expect(Object.keys(getResponse.headers ?? {}).sort()).toEqual(['Content-Disposition', 'Content-Length']);
    expect(response(head, 200).headers).toEqual(getResponse.headers);
    expect(head?.parameters).toEqual(get?.parameters);
    expect(head?.operationId).not.toBe(get?.operationId);
    for (const code of [200, 400, 401, 403, 404, 409, 503]) {
      expect(response(head, code).content).toBeUndefined();
      if (code !== 200) expect(response(get, code).content).toHaveProperty(['application/problem+json']);
    }
    expect(get?.responses[206]).toBeUndefined();
  });
});
