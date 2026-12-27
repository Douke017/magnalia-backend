import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { API_PREFIX } from '../constants/app.constants.js';
import type {
  CodedApiErrorDto,
  ApiErrorCode,
  RosterRowErrorDto,
} from '../dto/coded-api-error.dto.js';
import { SafeLogger } from '../logging/safe-logger.js';

const LEGACY_SECTION_DETAIL_PATTERN = new RegExp(
  `^/${API_PREFIX}/paralelos/[^/]+/?$`,
);

function normalizeRequestPath(rawPath: string): string {
  const withoutQuery = rawPath.split('?')[0] ?? '/';
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

function resolveRouteTemplate(request: Request): string {
  const routeObj = request.route as { path?: unknown } | undefined;
  if (typeof routeObj?.path === 'string') {
    return `${request.baseUrl}${routeObj.path}`;
  }
  return 'ruta_no_resuelta';
}

function isLegacyV01Route(method: string, rawPath: string): boolean {
  const upperMethod = method.toUpperCase();
  const path = normalizeRequestPath(rawPath);

  if (
    upperMethod === 'GET' &&
    (path === `/${API_PREFIX}/auth/google` ||
      path === `/${API_PREFIX}/auth/google/callback` ||
      path === `/${API_PREFIX}/paralelos` ||
      LEGACY_SECTION_DETAIL_PATTERN.test(path))
  ) {
    return true;
  }

  return upperMethod === 'POST' && path === `/${API_PREFIX}/auth/logout`;
}

/**
 * Fallback error codes apply to HTTP infrastructure failures before the
 * controller, including the session guard, validation pipes, and Multer limits.
 */
function defaultInfraCodeForStatus(
  statusCode: number,
): ApiErrorCode | undefined {
  switch (statusCode) {
    case HttpStatus.BAD_REQUEST:
      return 'SOLICITUD_INVALIDA';
    case HttpStatus.UNAUTHORIZED:
      return 'SESION_REQUERIDA';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'ARCHIVO_GRANDE';
    case HttpStatus.UNSUPPORTED_MEDIA_TYPE:
      return 'TIPO_ARCHIVO_INVALIDO';
    default:
      return undefined;
  }
}

function extractMessageFromRawResponse(
  rawResponse: string | object,
  fallbackMessage: string,
): string {
  if (typeof rawResponse === 'string') {
    return rawResponse.slice(0, 240);
  }
  if ('message' in rawResponse) {
    const extracted = (rawResponse as { message: unknown }).message;
    if (Array.isArray(extracted)) {
      return extracted.join('; ').slice(0, 240);
    }
    if (typeof extracted === 'string') {
      return extracted.slice(0, 240);
    }
  }
  return fallbackMessage.slice(0, 240);
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const rawResponse = exception.getResponse();
      const message = extractMessageFromRawResponse(
        rawResponse,
        exception.message,
      );

      if (isLegacyV01Route(request.method, request.path)) {
        response.status(statusCode).json({
          statusCode,
          message,
        });
        return;
      }

      const rawObject =
        typeof rawResponse === 'object' && rawResponse !== null
          ? (rawResponse as Partial<CodedApiErrorDto>)
          : undefined;
      const code = rawObject?.codigo ?? defaultInfraCodeForStatus(statusCode);
      const rows: RosterRowErrorDto[] | undefined = Array.isArray(
        rawObject?.filas,
      )
        ? rawObject.filas
        : undefined;

      const body: Record<string, unknown> = { statusCode, message };
      if (code) {
        body['codigo'] = code;
      }
      if (rows) {
        body['filas'] = rows;
      }

      if (rawObject && 'paso' in rawObject && Number.isSafeInteger(rawObject.paso)) {
        body['paso'] = rawObject.paso;
      }
      if (
        rawObject && statusCode === HttpStatus.CONFLICT &&
        'rubricaHashActual' in rawObject &&
        (rawObject.rubricaHashActual === null ||
          (typeof rawObject.rubricaHashActual === 'string' && /^[a-f0-9]{64}$/u.test(rawObject.rubricaHashActual)))
      ) {
        body['rubricaHashActual'] = rawObject.rubricaHashActual;
      }
      if (rawObject && 'referenciaVersion' in rawObject && typeof rawObject.referenciaVersion === 'string') {
        body['referenciaVersion'] = rawObject.referenciaVersion;
      }
      response.status(statusCode).json(body);
      return;
    }

    SafeLogger.error({
      operation: `${request.method} ${resolveRouteTemplate(request)}`,
      event: 'unhandled_internal_error',
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      reason: 'unexpected_error',
    });

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Error interno del servidor.',
    });
  }
}
