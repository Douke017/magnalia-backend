import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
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
  AuthenticatedDocente,
} from '../application/types/auth.types.js';
import { DocenteActual } from './decorators/docente-actual.decorator.js';
import { DocenteAuthGuard } from './guards/docente-auth.guard.js';

interface CallbackFailureHttpTranslation {
  readonly statusCode: number;
  readonly evento: string;
  readonly createException: () => Error;
}

const CALLBACK_FAILURE_TRANSLATIONS: Record<
  AuthCallbackFailureKind,
  CallbackFailureHttpTranslation
> = {
  invalid_identity: {
    statusCode: HttpStatus.UNAUTHORIZED,
    evento: 'identidad_rechazada',
    createException: () =>
      new UnauthorizedException(HTTP_ERROR_MESSAGES.IDENTIDAD_INVALIDA),
  },
  provider_unavailable: {
    // Mantiene 401 mientras el contrato compartido OpenSpec/Angular no incorpore 503.
    statusCode: HttpStatus.UNAUTHORIZED,
    evento: 'proveedor_no_disponible',
    createException: () =>
      new UnauthorizedException(HTTP_ERROR_MESSAGES.IDENTIDAD_INVALIDA),
  },
  forbidden_domain: {
    statusCode: HttpStatus.FORBIDDEN,
    evento: 'acceso_denegado',
    createException: () =>
      new ForbiddenException(HTTP_ERROR_MESSAGES.DOMINIO_NO_ADMITIDO),
  },
  forbidden_docente: {
    statusCode: HttpStatus.FORBIDDEN,
    evento: 'acceso_denegado',
    createException: () =>
      new ForbiddenException(HTTP_ERROR_MESSAGES.ACCESO_DOCENTE_DENEGADO),
  },
};

@ApiTags('Autenticacion')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(APP_CONFIG_KEY) private readonly config: AppConfig,
  ) {}

  @Get('google')
  @ApiOperation({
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
  iniciarGoogle(@Res() response: Response): void {
    const result = this.authService.iniciarIngreso();

    response.cookie(OAUTH_STATE_COOKIE_NAME, result.state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/api/auth/google/callback',
      maxAge: result.stateTtlMs,
    });

    SafeLogger.info({
      operacion: 'GET /api/auth/google',
      evento: 'ingreso_iniciado',
      statusCode: HttpStatus.FOUND,
      proveedor: 'google',
    });

    response.redirect(HttpStatus.FOUND, result.redirectUrl);
  }

  @Get('google/callback')
  @ApiOperation({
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
        description: 'Ruta relativa de destino en la PWA (/paralelos).',
        schema: {
          type: 'string',
          example: ROUTES_PUBLIC_REDIRECT.PARALELOS_HOME,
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
      message: HTTP_ERROR_MESSAGES.IDENTIDAD_INVALIDA,
    },
  })
  @ApiForbiddenResponse({
    description:
      'Identidad valida sin dominio institucional acreditado admitido o sin autorizacion docente.',
    type: ApiErrorDto,
    example: {
      statusCode: 403,
      message: HTTP_ERROR_MESSAGES.ACCESO_DOCENTE_DENEGADO,
    },
  })
  async completarGoogle(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') providerError: string | undefined,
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
      path: '/api/auth/google/callback',
    });

    const outcome = await this.authService.completarIngreso({
      code,
      state,
      cookieState,
      providerError,
      existingSessionToken,
    });

    if (!outcome.ok) {
      const translation = CALLBACK_FAILURE_TRANSLATIONS[outcome.kind];
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: translation.evento,
        statusCode: translation.statusCode,
        motivo: outcome.reasonCode,
      });
      throw translation.createException();
    }

    response.cookie(SESSION_COOKIE_NAME, outcome.session.sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/',
      maxAge: outcome.session.sessionMaxAgeMs,
    });

    SafeLogger.info({
      operacion: 'GET /api/auth/google/callback',
      evento: 'sesion_docente_creada',
      statusCode: HttpStatus.FOUND,
      proveedor: 'google',
    });

    response.redirect(
      HttpStatus.FOUND,
      ROUTES_PUBLIC_REDIRECT.PARALELOS_HOME,
    );
  }

  @Post('logout')
  @UseGuards(DocenteAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
  @ApiOperation({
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
  cerrarSesion(
    @DocenteActual() docente: AuthenticatedDocente,
    @Res({ passthrough: true }) response: Response,
  ): void {
    this.authService.cerrarSesion(docente.sesionTokenHash);

    response.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/',
    });

    SafeLogger.info({
      operacion: 'POST /api/auth/logout',
      evento: 'sesion_docente_revocada',
      statusCode: HttpStatus.NO_CONTENT,
    });
  }
}
