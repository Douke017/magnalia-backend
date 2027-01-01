import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import {
  SESSION_COOKIE_NAME,
  SESSION_SECURITY_SCHEME_NAME,
} from '../common/constants/app.constants.js';

export const OPENAPI_CONTRACT_VERSION = '0.13.0';

export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Plataforma Docente UCB · API Académica')
    .setDescription(
      'Contrato HTTP de la primera entrega: ingreso institucional con Google OpenID Connect, sesion revocable por cookie y consulta de paralelos asignados.',
    )
    .setVersion(OPENAPI_CONTRACT_VERSION)
    .addCookieAuth(
      SESSION_COOKIE_NAME,
      {
        type: 'apiKey',
        in: 'cookie',
        name: SESSION_COOKIE_NAME,
        description:
          'Cookie HttpOnly de sesion docente con identificador opaco validado en el servidor.',
      },
      SESSION_SECURITY_SCHEME_NAME,
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        description:
          'Token opaco de sesion docente enviado en cabecera Authorization para despliegues entre origenes (nunca en URL).',
      },
      'sesion_docente_bearer',
    )
    .build();

  return SwaggerModule.createDocument(app, swaggerConfig);
}

export function serializeOpenApiDocument(document: OpenAPIObject): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
