import { afterEach, vi } from 'vitest';
import { validateAppEnv } from '../../../config/app.config.js';
import {
  IdentityProviderUnavailableError,
  InvalidIdentityError,
} from '../application/ports/identity-provider.port.js';
import { GoogleOidcAdapter } from './google-oidc.adapter.js';

describe('GoogleOidcAdapter infrastructure', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const googleConfig = validateAppEnv({
    NODE_ENV: 'test',
    PORT: '3000',
    DATABASE_URL:
      'postgresql://magnalia:magnalia-local@127.0.0.1:5432/magnalia',
    ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
    GOOGLE_CLIENT_ID: '0000-ficticio.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'GOCSPX-ficticio',
    GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
    SESSION_SECRET: 'secreto-ficticio',
    SESSION_COOKIE_SECURE: 'false',
    SWAGGER_ENABLED: 'false',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'magnalia-privado',
    S3_ACCESS_KEY_ID: 'minio-test',
    S3_SECRET_ACCESS_KEY: 'minio-test',
  });

  const futureExp = (): number => Math.floor(Date.now() / 1000) + 3600;

  it('builds the Google authorization URL with state, nonce, PKCE S256, openid scope, and the institutional domain', () => {
    const adapter = new GoogleOidcAdapter(googleConfig);
    const url = new URL(
      adapter.buildAuthorizationUrl({
        state: 'estado-prueba',
        nonce: 'nonce-prueba',
        allowedDomain: 'ucb.edu.bo',
        codeChallenge: 'pkce-challenge-s256',
      }),
    );

    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe(googleConfig.googleClientId);
    expect(url.searchParams.get('state')).toBe('estado-prueba');
    expect(url.searchParams.get('nonce')).toBe('nonce-prueba');
    expect(url.searchParams.get('hd')).toBe('ucb.edu.bo');
    expect(url.searchParams.get('scope')).toContain('openid');
    expect(url.searchParams.get('code_challenge')).toBe('pkce-challenge-s256');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('validates issuer, audience, expiry, and nonce and returns the normalized identity with hd', async () => {
    const adapter = new GoogleOidcAdapter(googleConfig);
    const internalClient = (
      adapter as unknown as {
        oauthClient: {
          getToken: (
            code: string | { code: string; codeVerifier?: string },
          ) => Promise<{ tokens: { id_token?: string } }>;
          verifyIdToken: (opts: {
            idToken: string;
            audience: string;
          }) => Promise<{ getPayload: () => Record<string, unknown> }>;
        };
      }
    ).oauthClient;

    const getTokenSpy = vi.spyOn(internalClient, 'getToken').mockResolvedValue({
      tokens: { id_token: 'id-token-simulado' },
    });
    vi.spyOn(internalClient, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        aud: googleConfig.googleClientId,
        exp: futureExp(),
        sub: 'google-sub-123',
        email: 'Ana.Martinez@ucb.edu.bo',
        email_verified: true,
        hd: 'ucb.edu.bo',
        nonce: 'nonce-esperado',
        name: 'Ana Martínez',
      }),
    });

    const verified = await adapter.exchangeCodeAndVerifyIdentity(
      'codigo-prueba',
      'nonce-esperado',
      'pkce-verifier-value',
    );

    expect(getTokenSpy).toHaveBeenCalledWith({
      code: 'codigo-prueba',
      codeVerifier: 'pkce-verifier-value',
    });
    expect(verified).toEqual({
      subject: 'google-sub-123',
      email: 'ana.martinez@ucb.edu.bo',
      emailVerified: true,
      hostedDomain: 'ucb.edu.bo',
      fullName: 'Ana Martínez',
    });
  });

  it('rejects an invalid nonce, issuer, audience, or expiry with InvalidIdentityError', async () => {
    const adapter = new GoogleOidcAdapter(googleConfig);
    const internalClient = (
      adapter as unknown as {
        oauthClient: {
          getToken: (code: string) => Promise<{ tokens: { id_token?: string } }>;
          verifyIdToken: (opts: {
            idToken: string;
            audience: string;
          }) => Promise<{ getPayload: () => Record<string, unknown> }>;
        };
      }
    ).oauthClient;

    vi.spyOn(internalClient, 'getToken').mockResolvedValue({
      tokens: { id_token: 'id-token-simulado' },
    });

    const invalidPayloads: Array<Record<string, unknown>> = [
      {
        iss: 'https://accounts.google.com',
        aud: googleConfig.googleClientId,
        exp: futureExp(),
        sub: 'google-sub-123',
        email: 'ana.martinez@ucb.edu.bo',
        email_verified: true,
        nonce: 'nonce-distinto',
      },
      {
        iss: 'https://emisor-falso.example',
        aud: googleConfig.googleClientId,
        exp: futureExp(),
        sub: 'google-sub-123',
        email: 'ana.martinez@ucb.edu.bo',
        email_verified: true,
        nonce: 'nonce-esperado',
      },
      {
        iss: 'https://accounts.google.com',
        aud: 'otra-audiencia.apps.googleusercontent.com',
        exp: futureExp(),
        sub: 'google-sub-123',
        email: 'ana.martinez@ucb.edu.bo',
        email_verified: true,
        nonce: 'nonce-esperado',
      },
      {
        iss: 'https://accounts.google.com',
        aud: googleConfig.googleClientId,
        exp: Math.floor(Date.now() / 1000) - 60,
        sub: 'google-sub-123',
        email: 'ana.martinez@ucb.edu.bo',
        email_verified: true,
        nonce: 'nonce-esperado',
      },
    ];

    for (const payload of invalidPayloads) {
      vi.spyOn(internalClient, 'verifyIdToken').mockResolvedValueOnce({
        getPayload: () => payload,
      });

      await expect(
        adapter.exchangeCodeAndVerifyIdentity('codigo-prueba', 'nonce-esperado'),
      ).rejects.toBeInstanceOf(InvalidIdentityError);
    }
  });

  it('maps Google network, timeout, and 5xx failures to IdentityProviderUnavailableError', async () => {
    const adapter = new GoogleOidcAdapter(googleConfig);
    const internalClient = (
      adapter as unknown as {
        oauthClient: {
          getToken: (code: string) => Promise<{ tokens: { id_token?: string } }>;
        };
      }
    ).oauthClient;

    const networkErr = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    });
    vi.spyOn(internalClient, 'getToken').mockRejectedValueOnce(networkErr);

    await expect(
      adapter.exchangeCodeAndVerifyIdentity('codigo-prueba', 'nonce-esperado'),
    ).rejects.toBeInstanceOf(IdentityProviderUnavailableError);

    const upstream503 = Object.assign(new Error('Service Unavailable'), {
      response: { status: 503 },
    });
    vi.spyOn(internalClient, 'getToken').mockRejectedValueOnce(upstream503);

    await expect(
      adapter.exchangeCodeAndVerifyIdentity('codigo-prueba', 'nonce-esperado'),
    ).rejects.toBeInstanceOf(IdentityProviderUnavailableError);

    const timeoutErr = new DOMException(
      'Dependency deadline exceeded',
      'TimeoutError',
    );
    vi.spyOn(internalClient, 'getToken').mockRejectedValueOnce(timeoutErr);

    await expect(
      adapter.exchangeCodeAndVerifyIdentity('codigo-prueba', 'nonce-esperado'),
    ).rejects.toBeInstanceOf(IdentityProviderUnavailableError);
  });
});
