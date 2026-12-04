import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PERFILES_ACCESO } from '../../../common/constants/app.constants.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  AUTH_REPOSITORY_PORT,
  type IAuthRepository,
} from './ports/auth-repository.port.js';
import {
  IDENTITY_PROVIDER_PORT,
  type IIdentityProvider,
  InvalidIdentityError,
} from './ports/identity-provider.port.js';
import type {
  AuthCallbackInput,
  AuthCallbackOutcome,
  AuthStartResult,
  AuthenticatedDocente,
} from './types/auth.types.js';

function safeStringEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG_KEY) private readonly config: AppConfig,
    @Inject(IDENTITY_PROVIDER_PORT)
    private readonly identityProvider: IIdentityProvider,
    @Inject(AUTH_REPOSITORY_PORT)
    private readonly authRepository: IAuthRepository,
  ) {}

  iniciarIngreso(): AuthStartResult {
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const stateTtlMs = this.config.oauthStateTtlSeconds * 1000;
    const expiraEnIso = new Date(Date.now() + stateTtlMs).toISOString();

    this.authRepository.crearEstadoOauth(state, nonce, expiraEnIso);

    const redirectUrl = this.identityProvider.buildAuthorizationUrl({
      state,
      nonce,
      allowedDomain: this.config.allowedEmailDomain,
    });

    SafeLogger.info({
      operacion: 'GET /api/auth/google',
      evento: 'ingreso_iniciado',
      statusCode: 302,
      proveedor: 'google',
    });

    return { redirectUrl, state, stateTtlMs };
  }

  async completarIngreso(
    input: AuthCallbackInput,
  ): Promise<AuthCallbackOutcome> {
    if (input.providerError) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'identidad_rechazada',
        statusCode: 401,
        motivo: 'provider_returned_error',
      });
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'provider_returned_error',
      };
    }

    if (
      !input.code ||
      !input.state ||
      !input.cookieState ||
      !safeStringEquals(input.state, input.cookieState)
    ) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'identidad_rechazada',
        statusCode: 401,
        motivo: 'invalid_or_missing_state',
      });
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_or_missing_state',
      };
    }

    const nowIso = new Date().toISOString();
    const consumedState = this.authRepository.consumirEstadoOauth(
      input.state,
      nowIso,
    );
    if (!consumedState) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'identidad_rechazada',
        statusCode: 401,
        motivo: 'state_expired_or_reused',
      });
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'state_expired_or_reused',
      };
    }

    let identity;
    try {
      identity = await this.identityProvider.exchangeCodeAndVerifyIdentity(
        input.code,
        consumedState.nonce,
      );
    } catch (error) {
      const reasonCode =
        error instanceof InvalidIdentityError
          ? error.reasonCode
          : 'identity_provider_error';
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'identidad_rechazada',
        statusCode: 401,
        motivo: reasonCode,
      });
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode,
      };
    }

    if (!identity.emailVerified) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'identidad_rechazada',
        statusCode: 401,
        motivo: 'email_not_verified',
      });
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'email_not_verified',
      };
    }

    const emailDomain = identity.email.split('@')[1]?.toLowerCase();
    const hostedDomain = identity.hostedDomain?.trim().toLowerCase();

    if (!hostedDomain) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'acceso_denegado',
        statusCode: 403,
        motivo: 'hosted_domain_missing',
      });
      return {
        ok: false,
        kind: 'forbidden_domain',
        reasonCode: 'hosted_domain_missing',
      };
    }

    if (
      hostedDomain !== this.config.allowedEmailDomain ||
      emailDomain !== this.config.allowedEmailDomain
    ) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'acceso_denegado',
        statusCode: 403,
        motivo: 'domain_not_allowed',
      });
      return {
        ok: false,
        kind: 'forbidden_domain',
        reasonCode: 'domain_not_allowed',
      };
    }

    const persona = this.authRepository.buscarPersonaPorCorreo(identity.email);
    if (!persona || persona.perfilAcceso !== PERFILES_ACCESO.DOCENTE) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'acceso_denegado',
        statusCode: 403,
        motivo: 'docente_authorization_missing',
      });
      return {
        ok: false,
        kind: 'forbidden_docente',
        reasonCode: 'docente_authorization_missing',
      };
    }

    if (persona.googleSub === null) {
      this.authRepository.vincularGoogleSub(persona.id, identity.subject);
    } else if (persona.googleSub !== identity.subject) {
      SafeLogger.warn({
        operacion: 'GET /api/auth/google/callback',
        evento: 'identidad_rechazada',
        statusCode: 401,
        motivo: 'identity_subject_mismatch',
      });
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'identity_subject_mismatch',
      };
    }

    if (input.existingSessionToken) {
      const oldHash = this.hashSessionToken(input.existingSessionToken);
      this.authRepository.revocarSesionPorTokenHash(oldHash, nowIso);
    }

    const sessionToken = randomBytes(32).toString('base64url');
    const tokenHash = this.hashSessionToken(sessionToken);
    const sessionMaxAgeMs = this.config.sessionTtlHours * 60 * 60 * 1000;
    const expiraEnIso = new Date(Date.now() + sessionMaxAgeMs).toISOString();

    this.authRepository.crearSesion(
      randomUUID(),
      tokenHash,
      persona.id,
      expiraEnIso,
    );

    SafeLogger.info({
      operacion: 'GET /api/auth/google/callback',
      evento: 'sesion_docente_creada',
      statusCode: 302,
      proveedor: 'google',
    });

    return {
      ok: true,
      session: { sessionToken, sessionMaxAgeMs },
    };
  }

  validarSesion(
    rawSessionToken: string | undefined,
  ): AuthenticatedDocente | null {
    if (!rawSessionToken || rawSessionToken.trim().length === 0) {
      return null;
    }

    const tokenHash = this.hashSessionToken(rawSessionToken);
    const activeSession = this.authRepository.buscarSesionActivaPorTokenHash(
      tokenHash,
      new Date().toISOString(),
    );
    if (!activeSession) {
      return null;
    }

    return {
      id: activeSession.docenteId,
      sesionTokenHash: tokenHash,
    };
  }

  cerrarSesion(sesionTokenHash: string): void {
    this.authRepository.revocarSesionPorTokenHash(
      sesionTokenHash,
      new Date().toISOString(),
    );

    SafeLogger.info({
      operacion: 'POST /api/auth/logout',
      evento: 'sesion_docente_revocada',
      statusCode: 204,
    });
  }

  private hashSessionToken(rawToken: string): string {
    return createHmac('sha256', this.config.sessionSecret)
      .update(rawToken)
      .digest('hex');
  }
}
