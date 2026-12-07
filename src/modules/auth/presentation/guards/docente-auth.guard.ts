import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  HTTP_ERROR_MESSAGES,
  SESSION_COOKIE_NAME,
} from '../../../../common/constants/app.constants.js';
import { SafeLogger } from '../../../../common/logging/safe-logger.js';
import { AuthService } from '../../application/auth.service.js';
import type { AuthenticatedDocente } from '../../application/types/auth.types.js';

export interface RequestConDocente extends Request {
  docenteActual?: AuthenticatedDocente;
}

@Injectable()
export class DocenteAuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestConDocente>();
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const rawToken =
      typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? cookies[SESSION_COOKIE_NAME]
        : undefined;

    const docente = this.authService.validarSesion(rawToken);
    if (!docente) {
      const routeObj = request.route as { path?: unknown } | undefined;
      const routeTemplate =
        typeof routeObj?.path === 'string'
          ? `${request.baseUrl}${routeObj.path}`
          : 'sesion_docente';
      SafeLogger.warn({
        operacion: `${request.method} ${routeTemplate}`,
        evento: 'sesion_no_valida',
        statusCode: 401,
        motivo: 'missing_or_invalid_session',
      });
      throw new UnauthorizedException(HTTP_ERROR_MESSAGES.SESION_REQUERIDA);
    }

    request.docenteActual = docente;
    return true;
  }
}
