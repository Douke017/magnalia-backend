import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { SafeLogger } from '../logging/safe-logger.js';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const rawResponse = exception.getResponse();
      let message = exception.message;

      if (typeof rawResponse === 'string') {
        message = rawResponse;
      } else if (
        typeof rawResponse === 'object' &&
        rawResponse !== null &&
        'message' in rawResponse
      ) {
        const extracted = (rawResponse as { message: unknown }).message;
        if (Array.isArray(extracted)) {
          message = extracted.join('; ');
        } else if (typeof extracted === 'string') {
          message = extracted;
        }
      }

      response.status(statusCode).json({
        statusCode,
        message,
      });
      return;
    }

    const sanitizedPath = request.path.split('?')[0] ?? '/';
    SafeLogger.error({
      operacion: `${request.method} ${sanitizedPath}`,
      evento: 'error_interno_no_controlado',
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      motivo: 'unexpected_error',
    });

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Error interno del servidor.',
    });
  }
}
