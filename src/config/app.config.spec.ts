import { validateAppEnv } from './app.config.js';

describe('validateAppEnv', () => {
  const baseValidEnv = {
    NODE_ENV: 'development',
    PORT: '3100',
    DATABASE_PATH: './tmp/test.sqlite',
    ALLOWED_EMAIL_DOMAIN: 'UCB.EDU.BO',
    SESSION_SECRET: 'secreto-ficticio-test',
    GOOGLE_CLIENT_ID: '0000-ficticio.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'GOCSPX-ficticio',
    GOOGLE_REDIRECT_URI: 'http://localhost:3100/api/auth/google/callback',
  };

  it('acepta configuracion valida en desarrollo HTTP con SESSION_COOKIE_SECURE=false', () => {
    const config = validateAppEnv({
      ...baseValidEnv,
      SESSION_COOKIE_SECURE: 'false',
    });

    expect(config.port).toBe(3100);
    expect(config.databasePath).toBe('./tmp/test.sqlite');
    expect(config.allowedEmailDomain).toBe('ucb.edu.bo');
    expect(config.sessionCookieSecure).toBe(false);
    expect(config.swaggerEnabled).toBe(true);
  });

  it('rechaza SESSION_COOKIE_SECURE=false en produccion o cuando el callback usa HTTPS', () => {
    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        GOOGLE_REDIRECT_URI:
          'https://piloto.ucb.edu.bo/api/auth/google/callback',
        SESSION_COOKIE_SECURE: 'false',
      }),
    ).toThrow(/SESSION_COOKIE_SECURE/);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'development',
        GOOGLE_REDIRECT_URI:
          'https://piloto.ucb.edu.bo/api/auth/google/callback',
        SESSION_COOKIE_SECURE: 'false',
      }),
    ).toThrow(/SESSION_COOKIE_SECURE/);

    const httpsDefault = validateAppEnv({
      ...baseValidEnv,
      NODE_ENV: 'development',
      GOOGLE_REDIRECT_URI: 'https://piloto.ucb.edu.bo/api/auth/google/callback',
    });
    expect(httpsDefault.sessionCookieSecure).toBe(true);
  });

  it('falla en arranque si falta una credencial obligatoria de Google sin exponer otros secretos', () => {
    const secretPresent = 'SECRETO_CONFIDENCIAL_NO_MOSTRAR_999';
    const clientIdPresent = 'CLIENT_ID_CONFIDENCIAL_NO_MOSTRAR_888';

    let caughtError: Error | undefined;
    try {
      validateAppEnv({
        NODE_ENV: 'production',
        PORT: '3000',
        DATABASE_PATH: './data/prod.sqlite',
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        SESSION_SECRET: secretPresent,
        GOOGLE_CLIENT_ID: clientIdPresent,
        GOOGLE_REDIRECT_URI:
          'https://piloto.ucb.edu.bo/api/auth/google/callback',
      });
    } catch (error) {
      caughtError = error as Error;
    }

    expect(caughtError).toBeDefined();
    expect(caughtError?.message).toContain('GOOGLE_CLIENT_SECRET');
    expect(caughtError?.message).not.toContain(secretPresent);
    expect(caughtError?.message).not.toContain(clientIdPresent);
  });

  it('rechaza valores invalidos para PORT y NODE_ENV', () => {
    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        PORT: 'abc',
      }),
    ).toThrow(/PORT/);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'otro',
      }),
    ).toThrow(/NODE_ENV/);
  });

  it('valida GOOGLE_REDIRECT_URI como URL absoluta y exige HTTPS en produccion o loopback en desarrollo', () => {
    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        GOOGLE_REDIRECT_URI: 'no-es-una-url',
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI/);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        SESSION_COOKIE_SECURE: 'true',
        GOOGLE_REDIRECT_URI: 'http://piloto.ucb.edu.bo/api/auth/google/callback',
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI/);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'development',
        GOOGLE_REDIRECT_URI: 'http://externo.ejemplo.com/api/auth/google/callback',
      }),
    ).toThrow(/GOOGLE_REDIRECT_URI/);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        SESSION_COOKIE_SECURE: 'true',
        GOOGLE_REDIRECT_URI: 'https://example.edu/callback',
      }),
    ).toThrow(/\/api\/auth\/google\/callback/);
  });
});
