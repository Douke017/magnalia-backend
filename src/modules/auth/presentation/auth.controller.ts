import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiFoundResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  HTTP_ERROR_MESSAGES,
  OAUTH_STATE_COOKIE_NAME,
  ROUTES_PUBLIC_REDIRECT,
  SESSION_COOKIE_NAME,
  SESSION_SECURITY_SCHEME_NAME,
} from '../../../common/constants/app.constants.js';
import { ApiErrorDto } from '../../../common/dto/api-error.dto.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import { AuthService } from '../application/auth.service.js';
import type {
  AuthCallbackFailureKind,
  AuthenticatedTeacher,
} from '../application/types/auth.types.js';
import { CurrentTeacher } from './decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from './guards/teacher-auth.guard.js';

interface CallbackFailureHttpTranslation {
  readonly statusCode: number;
  readonly event: string;
  readonly createException: () => Error;
}

const CALLBACK_FAILURE_TRANSLATIONS: Record<
  AuthCallbackFailureKind,
  CallbackFailureHttpTranslation
> = {
  invalid_identity: {
    statusCode: HttpStatus.UNAUTHORIZED,
    event: 'identity_rejected',
    createException: () =>
      new UnauthorizedException(HTTP_ERROR_MESSAGES.IDENTITY_INVALID),
  },
  provider_unavailable: {
    // Keep 401 until the shared API contract includes 503.
    statusCode: HttpStatus.UNAUTHORIZED,
    event: 'provider_unavailable',
    createException: () =>
      new UnauthorizedException(HTTP_ERROR_MESSAGES.IDENTITY_INVALID),
  },
  forbidden_domain: {
    statusCode: HttpStatus.FORBIDDEN,
    event: 'access_denied',
    createException: () =>
      new ForbiddenException(HTTP_ERROR_MESSAGES.DOMAIN_NOT_ALLOWED),
  },
  teacher_access_denied: {
    statusCode: HttpStatus.FORBIDDEN,
    event: 'access_denied',
    createException: () =>
      new ForbiddenException(HTTP_ERROR_MESSAGES.TEACHER_ACCESS_DENIED),
  },
};

const OAUTH_STATE_QUERY_REGEX = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_OAUTH_CODE_LENGTH = 2048;
const MAX_OAUTH_ERROR_LENGTH = 128;

function extractOptionalScalarQuery(
  query: Record<string, unknown>,
  key: string,
  maxLength: number,
  pattern?: RegExp,
): { readonly valid: true; readonly value: string | undefined } | { readonly valid: false } {
  const raw = query[key];
  if (raw === undefined) {
    return { valid: true, value: undefined };
  }
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLength) {
    return { valid: false };
  }
  if (pattern && !pattern.test(raw)) {
    return { valid: false };
  }
  return { valid: true, value: raw };
}

@ApiTags('Autenticacion')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(APP_CONFIG_KEY) private readonly config: AppConfig,
  ) {}

  @Get('google')
  @ApiOperation({
    operationId: 'AuthController_iniciarGoogle',
    summary: 'Iniciar ingreso institucional con Google',
    description:
      'Inicia el flujo OpenID Connect generando estado en el servidor y redirige al navegador hacia Google.',
  })
  @ApiFoundResponse({
    description: 'Redireccion al proveedor de identidad institucional.',
    headers: {
      Location: {
        description: 'URL de autorizacion del proveedor de identidad.',
        schema: { type: 'string' },
      },
      'Set-Cookie': {
        description:
          'Cookie temporal HttpOnly para verificar el estado del flujo de ingreso.',
        schema: { type: 'string' },
      },
    },
  })
  async startGoogle(@Res() response: Response): Promise<void> {
    const result = await this.authService.startSignIn();

    response.cookie(OAUTH_STATE_COOKIE_NAME, result.cookieState, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: GOOGLE_OAUTH_CALLBACK_PATH,
      maxAge: result.stateTtlMs,
    });

    SafeLogger.info({
      operation: 'GET /api/auth/google',
      event: 'sign_in_started',
      statusCode: HttpStatus.FOUND,
      provider: 'google',
    });

    response.redirect(HttpStatus.FOUND, result.redirectUrl);
  }

  @Get('google/callback')
  @ApiOperation({
    operationId: 'AuthController_completarGoogle',
    summary: 'Completar ingreso institucional con Google',
    description:
      'Verifica el estado del flujo y la identidad recibida, comprueba el dominio institucional acreditado por Google y la autorizacion docente, crea la sesion y redirige a Mis paralelos.',
  })
  @ApiQuery({
    name: 'code',
    required: false,
    type: String,
    description: 'Codigo de autorizacion emitido por el proveedor de identidad.',
  })
  @ApiQuery({
    name: 'state',
    required: false,
    type: String,
    description: 'Estado generado por el servidor al iniciar el ingreso.',
  })
  @ApiQuery({
    name: 'error',
    required: false,
    type: String,
    description:
      'Codigo de error devuelto por el proveedor en caso de cancelacion o fallo.',
  })
  @ApiFoundResponse({
    description:
      'Ingreso docente exitoso. Establece la cookie HttpOnly sesion_docente y redirige a /paralelos.',
    headers: {
      Location: {
        description:
          'Destino /paralelos de la PWA (mismo origen por cookie HttpOnly; si CORS_ORIGIN esta activo, redirige al origen externo con fragmento #sesion=).',
        schema: {
          type: 'string',
          example: ROUTES_PUBLIC_REDIRECT.SECTIONS_HOME,
        },
      },
      'Set-Cookie': {
        description:
          'Cookie sesion_docente con identificador opaco, HttpOnly, SameSite=Lax y Secure en HTTPS.',
        schema: {
          type: 'string',
          example: 'sesion_docente=<opaco>; Path=/; HttpOnly; SameSite=Lax',
        },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description:
      'Respuesta de identidad invalida, estado inconsistente o correo no verificado.',
    type: ApiErrorDto,
    example: {
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.IDENTITY_INVALID,
    },
  })
  @ApiForbiddenResponse({
    description:
      'Identidad valida sin dominio institucional acreditado admitido o sin autorizacion docente.',
    type: ApiErrorDto,
    example: {
      statusCode: 403,
      message: HTTP_ERROR_MESSAGES.TEACHER_ACCESS_DENIED,
    },
  })
  async completeGoogle(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const cookieState =
      typeof cookies?.[OAUTH_STATE_COOKIE_NAME] === 'string'
        ? cookies[OAUTH_STATE_COOKIE_NAME]
        : undefined;
    const existingSessionToken =
      typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? cookies[SESSION_COOKIE_NAME]
        : undefined;

    response.clearCookie(OAUTH_STATE_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: GOOGLE_OAUTH_CALLBACK_PATH,
    });

    const rawQuery = request.query as Record<string, unknown>;
    const parsedCode = extractOptionalScalarQuery(
      rawQuery,
      'code',
      MAX_OAUTH_CODE_LENGTH,
    );
    const parsedState = extractOptionalScalarQuery(
      rawQuery,
      'state',
      128,
      OAUTH_STATE_QUERY_REGEX,
    );
    const parsedError = extractOptionalScalarQuery(
      rawQuery,
      'error',
      MAX_OAUTH_ERROR_LENGTH,
    );

    if (!parsedCode.valid || !parsedState.valid || !parsedError.valid) {
      SafeLogger.warn({
        operation: 'GET /api/auth/google/callback',
        event: 'identity_rejected',
        statusCode: HttpStatus.UNAUTHORIZED,
        reason: 'invalid_callback_query',
      });
      throw new UnauthorizedException(HTTP_ERROR_MESSAGES.IDENTITY_INVALID);
    }

    const outcome = await this.authService.completeSignIn({
      code: parsedCode.value,
      state: parsedState.value,
      cookieState,
      providerError: parsedError.value,
      existingSessionToken,
    });

    if (!outcome.ok) {
      const translation = CALLBACK_FAILURE_TRANSLATIONS[outcome.kind];
      SafeLogger.warn({
        operation: 'GET /api/auth/google/callback',
        event: translation.event,
        statusCode: translation.statusCode,
        reason: outcome.reasonCode,
      });
      throw translation.createException();
    }

    response.cookie(SESSION_COOKIE_NAME, outcome.session.sessionToken, {
      httpOnly: true,
      sameSite: this.config.sessionCookieSameSite,
      secure: this.config.sessionCookieSecure,
      path: '/',
      maxAge: outcome.session.sessionMaxAgeMs,
    });

    SafeLogger.info({
      operation: 'GET /api/auth/google/callback',
      event: 'teacher_session_created',
      statusCode: HttpStatus.FOUND,
      provider: 'google',
    });

    const redirectTarget = this.config.corsOrigin
      ? `${new URL(
          ROUTES_PUBLIC_REDIRECT.SECTIONS_HOME,
          this.config.corsOrigin,
        ).toString()}#sesion=${encodeURIComponent(outcome.session.sessionToken)}`
      : ROUTES_PUBLIC_REDIRECT.SECTIONS_HOME;

    response.redirect(HttpStatus.FOUND, redirectTarget);
  }

  @Post('logout')
  @UseGuards(TeacherAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
  @ApiBearerAuth('sesion_docente_bearer')
  @ApiOperation({
    operationId: 'AuthController_cerrarSesion',
    summary: 'Cerrar sesion docente',
    description:
      'Revoca la sesion activa en el servidor y expira la cookie sesion_docente.',
  })
  @ApiNoContentResponse({
    description: 'Sesion revocada correctamente y cookie expirada.',
    headers: {
      'Set-Cookie': {
        description: 'Expiracion de la cookie sesion_docente.',
        schema: {
          type: 'string',
          example:
            'sesion_docente=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax',
        },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description: 'No existe una sesion docente valida.',
    type: ApiErrorDto,
    example: {
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.SESION_REQUERIDA,
    },
  })
  async closeSession(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.closeSession(teacher.sessionTokenHash);

    response.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: this.config.sessionCookieSameSite,
      secure: this.config.sessionCookieSecure,
      path: '/',
    });

    SafeLogger.info({
      operation: 'POST /api/auth/logout',
      event: 'teacher_session_revoked',
      statusCode: HttpStatus.NO_CONTENT,
    });
  }
}
