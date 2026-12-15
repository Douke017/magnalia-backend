import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  AUTH_REPOSITORY_PORT,
  type IAuthRepository,
} from './ports/auth-repository.port.js';
import {
  IDENTITY_PROVIDER_PORT,
  IdentityProviderUnavailableError,
  type IIdentityProvider,
  InvalidIdentityError,
} from './ports/identity-provider.port.js';
import type {
  AuthCallbackInput,
  AuthCallbackOutcome,
  AuthStartResult,
  AuthenticatedTeacher,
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

  async startSignIn(): Promise<AuthStartResult> {
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const stateTtlMs = this.config.oauthStateTtlSeconds * 1000;
    const expiresAtIso = new Date(Date.now() + stateTtlMs).toISOString();

    await this.authRepository.createOAuthState(state, nonce, expiresAtIso);

    const redirectUrl = this.identityProvider.buildAuthorizationUrl({
      state,
      nonce,
      allowedDomain: this.config.allowedEmailDomain,
    });

    return { redirectUrl, state, stateTtlMs };
  }

  async completeSignIn(
    input: AuthCallbackInput,
  ): Promise<AuthCallbackOutcome> {
    if (input.providerError) {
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
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_or_missing_state',
      };
    }

    const stateConsumedAtIso = new Date().toISOString();
    const consumedState = await this.authRepository.consumeOAuthState(
      input.state,
      stateConsumedAtIso,
    );
    if (!consumedState) {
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
      if (error instanceof IdentityProviderUnavailableError) {
        return {
          ok: false,
          kind: 'provider_unavailable',
          reasonCode: error.reasonCode,
        };
      }
      if (error instanceof InvalidIdentityError) {
        return {
          ok: false,
          kind: 'invalid_identity',
          reasonCode: error.reasonCode,
        };
      }
      return {
        ok: false,
        kind: 'provider_unavailable',
        reasonCode: 'identity_provider_unexpected_error',
      };
    }

    if (!identity.emailVerified) {
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'email_not_verified',
      };
    }

    const emailDomain = identity.email.split('@')[1]?.toLowerCase();
    const hostedDomain = identity.hostedDomain?.trim().toLowerCase();

    if (!hostedDomain) {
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
      return {
        ok: false,
        kind: 'forbidden_domain',
        reasonCode: 'domain_not_allowed',
      };
    }

    const sessionToken = randomBytes(32).toString('base64url');
    const newSessionTokenHash = this.hashSessionToken(sessionToken);
    const sessionMaxAgeMs = this.config.sessionTtlHours * 60 * 60 * 1000;
    const nowIso = new Date().toISOString();
    const expiresAtIso = new Date(Date.now() + sessionMaxAgeMs).toISOString();
    const existingSessionTokenHash = input.existingSessionToken
      ? this.hashSessionToken(input.existingSessionToken)
      : undefined;

    const commitResult = await this.authRepository.confirmTeacherSignIn({
      universityEmail: identity.email,
      googleSub: identity.subject,
      existingSessionTokenHash,
      newSessionId: randomUUID(),
      newSessionTokenHash,
      nowIso,
      expiresAtIso,
    });

    if (!commitResult.ok) {
      if (commitResult.reason === 'teacher_authorization_missing') {
        return {
          ok: false,
          kind: 'teacher_access_denied',
          reasonCode: commitResult.reason,
        };
      }
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: commitResult.reason,
      };
    }

    return {
      ok: true,
      session: { sessionToken, sessionMaxAgeMs },
    };
  }

  async validateSession(
    rawSessionToken: string | undefined,
  ): Promise<AuthenticatedTeacher | null> {
    if (!rawSessionToken || rawSessionToken.trim().length === 0) {
      return null;
    }

    const tokenHash = this.hashSessionToken(rawSessionToken);
    const activeSession = await this.authRepository.findActiveSessionByTokenHash(
      tokenHash,
      new Date().toISOString(),
    );
    if (!activeSession) {
      return null;
    }

    return {
      id: activeSession.teacherId,
      sessionTokenHash: tokenHash,
    };
  }

  async isSessionActive(teacher: AuthenticatedTeacher): Promise<boolean> {
    return (await this.authRepository.findActiveSessionByTokenHash(
      teacher.sessionTokenHash, new Date().toISOString(),
    ))?.teacherId === teacher.id;
  }

  async closeSession(sessionTokenHash: string): Promise<void> {
    await this.authRepository.revokeSessionByTokenHash(
      sessionTokenHash,
      new Date().toISOString(),
    );
  }

  private hashSessionToken(rawToken: string): string {
    return createHmac('sha256', this.config.sessionSecret)
      .update(rawToken)
      .digest('hex');
  }
}
