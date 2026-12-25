import { Inject, Injectable } from '@nestjs/common';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { withProviderDeadline } from '../../../common/async/provider-deadline.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  type AuthorizationRequestParams,
  IdentityProviderUnavailableError,
  type IIdentityProvider,
  InvalidIdentityError,
} from '../application/ports/identity-provider.port.js';
import type { VerifiedIdentity } from '../application/types/auth.types.js';

const GOOGLE_VALID_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function isTransientProviderError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    status?: unknown;
    name?: unknown;
    cause?: unknown;
    response?: { status?: unknown };
  };

  if (
    typeof candidate.code === 'string' &&
    TRANSIENT_NETWORK_CODES.has(candidate.code)
  ) {
    return true;
  }

  if (
    candidate.name === 'AbortError' ||
    candidate.name === 'FetchError' ||
    candidate.name === 'TimeoutError'
  ) {
    return true;
  }

  const httpStatus =
    typeof candidate.response?.status === 'number'
      ? candidate.response.status
      : typeof candidate.status === 'number'
        ? candidate.status
        : undefined;

  if (
    httpStatus !== undefined &&
    (httpStatus === 429 || httpStatus >= 500)
  ) {
    return true;
  }

  if (candidate.cause && candidate.cause !== error) {
    return isTransientProviderError(candidate.cause);
  }

  return false;
}

const GOOGLE_OIDC_TIMEOUT_MS = 15_000;

@Injectable()
export class GoogleOidcAdapter implements IIdentityProvider {
  private readonly oauthClient: OAuth2Client;
  private readonly clientId: string;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.clientId = config.googleClientId;
    this.oauthClient = new OAuth2Client(
      config.googleClientId,
      config.googleClientSecret,
      config.googleRedirectUri,
    );
  }

  buildAuthorizationUrl(params: AuthorizationRequestParams): string {
    return this.oauthClient.generateAuthUrl({
      access_type: 'online',
      scope: ['openid', 'email', 'profile'],
      state: params.state,
      nonce: params.nonce,
      hd: params.allowedDomain,
      prompt: 'select_account',
      ...(params.codeChallenge
        ? {
            code_challenge: params.codeChallenge,
            code_challenge_method: CodeChallengeMethod.S256,
          }
        : {}),
    });
  }

  async exchangeCodeAndVerifyIdentity(
    code: string,
    expectedNonce: string,
    codeVerifier?: string,
  ): Promise<VerifiedIdentity> {
    try {
      const tokenResponse = await withProviderDeadline(
        GOOGLE_OIDC_TIMEOUT_MS,
        () =>
          codeVerifier
            ? this.oauthClient.getToken({ code, codeVerifier })
            : this.oauthClient.getToken(code),
      );
      const idToken = tokenResponse.tokens.id_token;
      if (!idToken) {
        throw new InvalidIdentityError('missing_id_token');
      }

      const ticket = await withProviderDeadline(GOOGLE_OIDC_TIMEOUT_MS, () =>
        this.oauthClient.verifyIdToken({
          idToken,
          audience: this.clientId,
        }),
      );
      const payload = ticket.getPayload();
      if (!payload) {
        throw new InvalidIdentityError('missing_token_payload');
      }

      if (!payload.iss || !GOOGLE_VALID_ISSUERS.has(payload.iss)) {
        throw new InvalidIdentityError('invalid_issuer');
      }

      if (payload.aud !== this.clientId) {
        throw new InvalidIdentityError('invalid_audience');
      }

      if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
        throw new InvalidIdentityError('token_expired');
      }

      if (!payload.nonce || payload.nonce !== expectedNonce) {
        throw new InvalidIdentityError('invalid_nonce');
      }

      if (!payload.sub || !payload.email) {
        throw new InvalidIdentityError('missing_identity_claims');
      }

      return {
        subject: payload.sub,
        email: payload.email.toLowerCase(),
        emailVerified: payload.email_verified === true,
        hostedDomain: payload.hd?.toLowerCase(),
        fullName: payload.name,
      };
    } catch (error) {
      if (
        error instanceof InvalidIdentityError ||
        error instanceof IdentityProviderUnavailableError
      ) {
        throw error;
      }
      if (isTransientProviderError(error)) {
        throw new IdentityProviderUnavailableError('google_oidc_unavailable');
      }
      throw new InvalidIdentityError('google_oidc_verification_failed');
    }
  }
}
