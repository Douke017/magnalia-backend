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
import type { AuthenticatedTeacher } from '../../application/types/auth.types.js';

export interface TeacherRequest extends Request {
  currentTeacher?: AuthenticatedTeacher;
}

@Injectable()
export class TeacherAuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TeacherRequest>();
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const cookieToken =
      typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? cookies[SESSION_COOKIE_NAME]
        : undefined;
    const authHeader = request.headers.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    const querySession =
      request.method === 'GET' &&
      request.path.endsWith('/eventos') &&
      typeof request.query?.['sesion'] === 'string'
        ? request.query['sesion'].trim()
        : undefined;
    const rawToken = cookieToken || bearerToken || querySession || undefined;

    const teacher = await this.authService.validateSession(rawToken);
    if (!teacher) {
      const routeObj = request.route as { path?: unknown } | undefined;
      const routeTemplate =
        typeof routeObj?.path === 'string'
          ? `${request.baseUrl}${routeObj.path}`
          : 'sesion_docente';
      SafeLogger.warn({
        operation: `${request.method} ${routeTemplate}`,
        event: 'invalid_session',
        statusCode: 401,
        reason: 'missing_or_invalid_session',
      });
      throw new UnauthorizedException(HTTP_ERROR_MESSAGES.SESION_REQUERIDA);
    }

    request.currentTeacher = teacher;
    return true;
  }
}
