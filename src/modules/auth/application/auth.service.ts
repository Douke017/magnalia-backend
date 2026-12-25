import {
  createCipheriv,
  createDecipheriv,
  createHash,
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

interface SealedOAuthStatePayload {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly expiresAtMs: number;
}

const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;

function safeStringEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}

function deriveOAuthCookieKey(secret: string): Buffer {
  return createHash('sha256')
    .update('magnalia-oauth-cookie-v1:')
    .update(secret, 'utf8')
    .digest();
}

function buildPkceChallenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

function isSealedOAuthStatePayload(
  value: unknown,
): value is SealedOAuthStatePayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['state'] === 'string' &&
    candidate['state'].length >= 16 &&
    typeof candidate['nonce'] === 'string' &&
    candidate['nonce'].length >= 16 &&
    typeof candidate['codeVerifier'] === 'string' &&
    candidate['codeVerifier'].length >= 32 &&
    typeof candidate['expiresAtMs'] === 'number' &&
    Number.isFinite(candidate['expiresAtMs'])
  );
}

@Injectable()
export class AuthService {
  private readonly oauthCookieKey: Buffer;

  constructor(
    @Inject(APP_CONFIG_KEY) private readonly config: AppConfig,
    @Inject(IDENTITY_PROVIDER_PORT)
    private readonly identityProvider: IIdentityProvider,
    @Inject(AUTH_REPOSITORY_PORT)
    private readonly authRepository: IAuthRepository,
  ) {
    this.oauthCookieKey = deriveOAuthCookieKey(this.config.sessionSecret);
  }

  async startSignIn(): Promise<AuthStartResult> {
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = buildPkceChallenge(codeVerifier);
    const stateTtlMs = this.config.oauthStateTtlSeconds * 1000;
    const expiresAtMs = Date.now() + stateTtlMs;

    const cookieState = this.sealOAuthState({
      state,
      nonce,
      codeVerifier,
      expiresAtMs,
    });

    const redirectUrl = this.identityProvider.buildAuthorizationUrl({
      state,
      nonce,
      allowedDomain: this.config.allowedEmailDomain,
      codeChallenge,
    });

    return await Promise.resolve({
      redirectUrl,
      state,
      cookieState,
      stateTtlMs,
    });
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

    if (!input.code || !input.state || !input.cookieState) {
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_or_missing_state',
      };
    }

    const unsealed = this.unsealOAuthState(input.cookieState);
    if (!unsealed) {
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_or_missing_state',
      };
    }

    if (!safeStringEquals(input.state, unsealed.state)) {
      return {
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_or_missing_state',
      };
    }

    if (unsealed.expiresAtMs <= Date.now()) {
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
        unsealed.nonce,
        unsealed.codeVerifier,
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
    return (
      (
        await this.authRepository.findActiveSessionByTokenHash(
          teacher.sessionTokenHash,
          new Date().toISOString(),
        )
      )?.teacherId === teacher.id
    );
  }

  async closeSession(sessionTokenHash: string): Promise<void> {
    await this.authRepository.revokeSessionByTokenHash(
      sessionTokenHash,
      new Date().toISOString(),
    );
  }

  private sealOAuthState(payload: SealedOAuthStatePayload): string {
    const iv = randomBytes(AES_GCM_IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.oauthCookieKey, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${encrypted.toString('base64url')}.${authTag.toString('base64url')}`;
  }

  private unsealOAuthState(token: string): SealedOAuthStatePayload | null {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }
    const [ivPart, cipherPart, tagPart] = parts;
    if (!ivPart || !cipherPart || !tagPart) {
      return null;
    }
    try {
      const iv = Buffer.from(ivPart, 'base64url');
      const encrypted = Buffer.from(cipherPart, 'base64url');
      const authTag = Buffer.from(tagPart, 'base64url');
      if (
        iv.length !== AES_GCM_IV_BYTES ||
        authTag.length !== AES_GCM_TAG_BYTES ||
        encrypted.length === 0
      ) {
        return null;
      }
      const decipher = createDecipheriv('aes-256-gcm', this.oauthCookieKey, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([
        decipher.update(encrypted),
        decipher.final(),
      ]).toString('utf8');
      const parsed: unknown = JSON.parse(decrypted);
      return isSealedOAuthStatePayload(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private hashSessionToken(rawToken: string): string {
    return createHmac('sha256', this.config.sessionSecret)
      .update(rawToken)
      .digest('hex');
  }
}
