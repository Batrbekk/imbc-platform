import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject, type OperationObject } from '@nestjs/swagger';
import { HTTP_PREFIX } from './http.js';
import { PULL_BEARER_SCHEME, PULL_FILE_PATH, pullOpenApiSchemas } from '../modules/catalog/catalog-pull.openapi.js';

export function createOpenApiDocument(app: INestApplication, sessionCookie: string): OpenAPIObject {
  const document = SwaggerModule.createDocument(app, new DocumentBuilder()
    .setTitle('IMBC Platform API')
    .setDescription('REST /api/v1 — errors use RFC 9457 (application/problem+json).')
    .setVersion('0.1.0')
    .addCookieAuth(sessionCookie)
    .addSecurity(PULL_BEARER_SCHEME, {
      type: 'http', scheme: 'bearer', bearerFormat: 'opaque',
      description: 'The organization API key issued to an operator by an IMBC administrator. A web session is not accepted.',
    })
    .setOpenAPIVersion('3.1.0')
    .build(),
  );
  document.components ??= {};
  document.components.schemas = { ...document.components.schemas, ...pullOpenApiSchemas };

  // Express dispatches HEAD to the existing GET handler. It verifies the same
  // version without sending a body; Swagger only discovers explicit decorators.
  const file = document.paths[`/${HTTP_PREFIX}/${PULL_FILE_PATH}`];
  if (!file?.get) throw new Error('Operator Pull API file route is missing from OpenAPI');
  const headResponses: OperationObject['responses'] = {};
  for (const [status, response] of Object.entries(file.get.responses)) {
    if (!response) continue;
    if ('$ref' in response) {
      headResponses[status] = response;
    } else {
      const { content: _body, ...metadata } = response;
      headResponses[status] = metadata;
    }
  }
  file.head = {
    ...file.get,
    operationId: `${file.get.operationId}_head`,
    summary: 'Check an authorized file version and its response headers',
    description: 'Applies the same access, version and integrity checks as GET and returns no response body.',
    responses: headResponses,
  };
  return document;
}
