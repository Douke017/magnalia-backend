import { vi } from 'vitest';
import type { AppConfig } from '../../../config/app.config.js';
import {
  IdentityProviderUnavailableError,
  InvalidIdentityError,
} from '../application/ports/identity-provider.port.js';
import { GoogleOidcAdapter } from './google-oidc.adapter.js';

describe('GoogleOidcAdapter (infraestructura)', () => {
  const googleConfig: AppConfig = {
    nodeEnv: 'test',
    port: 3000,
    databasePath: ':memory:',
    allowedEmailDomain: 'ucb.edu.bo',
    googleClientId: '0000-ficticio.apps.googleusercontent.com',
    googleClientSecret: 'GOCSPX-ficticio',
    googleRedirectUri: 'http://localhost:3000/api/auth/google/callback',
    sessionSecret: 'secreto-ficticio',
    sessionCookieSecure: false,
    sessionTtlHours: 12,
    oauthStateTtlSeconds: 300,
    swaggerEnabled: false,
  };

  const futureExp = (): number => Math.floor(Date.now() / 1000) + 3600;

  it('genera URL de autorizacion de Google con state, nonce, scope openid y dominio institucional', () => {
    const adapter = new GoogleOidcAdapter(googleConfig);
    const url = new URL(
      adapter.buildAuthorizationUrl({
        state: 'estado-prueba',
        nonce: 'nonce-prueba',
        allowedDomain: 'ucb.edu.bo',
      }),
    );

    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe(googleConfig.googleClientId);
    expect(url.searchParams.get('state')).toBe('estado-prueba');
    expect(url.searchParams.get('nonce')).toBe('nonce-prueba');
    expect(url.searchParams.get('hd')).toBe('ucb.edu.bo');
    expect(url.searchParams.get('scope')).toContain('openid');
  });

  it('verifica emisor, audiencia, vigencia, nonce y devuelve la identidad normalizada con hd', async () => {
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
    );

    expect(verified).toEqual({
      subject: 'google-sub-123',
      email: 'ana.martinez@ucb.edu.bo',
      emailVerified: true,
      hostedDomain: 'ucb.edu.bo',
      fullName: 'Ana Martínez',
    });
  });

  it('rechaza con InvalidIdentityError cuando el nonce, emisor, audiencia o vigencia son invalidos', async () => {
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

  it('clasifica caidas de red o errores 5xx de Google como IdentityProviderUnavailableError y no como identidad invalida', async () => {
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
  });
});
