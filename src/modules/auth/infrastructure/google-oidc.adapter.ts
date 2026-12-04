import { Inject, Injectable } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  type AuthorizationRequestParams,
  type IIdentityProvider,
  InvalidIdentityError,
} from '../application/ports/identity-provider.port.js';
import type { VerifiedIdentity } from '../application/types/auth.types.js';

const GOOGLE_VALID_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);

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
    });
  }

  async exchangeCodeAndVerifyIdentity(
    code: string,
    expectedNonce: string,
  ): Promise<VerifiedIdentity> {
    try {
      const tokenResponse = await this.oauthClient.getToken(code);
      const idToken = tokenResponse.tokens.id_token;
      if (!idToken) {
        throw new InvalidIdentityError('missing_id_token');
      }

      const ticket = await this.oauthClient.verifyIdToken({
        idToken,
        audience: this.clientId,
      });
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
      if (error instanceof InvalidIdentityError) {
        throw error;
      }
      throw new InvalidIdentityError('google_oidc_verification_failed');
    }
  }
}
