import { ALLOWED_FILE_TYPES, catalogFilterSchema } from '@imbc/contracts';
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
    expect(parameters?.find(({ name }) => name === 'tier')).toMatchObject({
      in: 'query', style: 'form', explode: false, schema: { type: 'array', items: { enum: ['tier_1', 'tier_2'] } },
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
