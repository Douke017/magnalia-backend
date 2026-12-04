import { validateAppEnv } from './app.config.js';

describe('validateAppEnv', () => {
  it('acepta configuracion valida completa de Google OpenID Connect', () => {
    const config = validateAppEnv({
      NODE_ENV: 'test',
      PORT: '3100',
      DATABASE_PATH: './tmp/test.sqlite',
      ALLOWED_EMAIL_DOMAIN: 'UCB.EDU.BO',
      SESSION_SECRET: 'secreto-ficticio-test',
      GOOGLE_CLIENT_ID: '0000-ficticio.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-ficticio',
      GOOGLE_REDIRECT_URI: 'http://localhost:3100/api/auth/google/callback',
    });

    expect(config.port).toBe(3100);
    expect(config.databasePath).toBe('./tmp/test.sqlite');
    expect(config.allowedEmailDomain).toBe('ucb.edu.bo');
    expect(config.googleClientId).toBe(
      '0000-ficticio.apps.googleusercontent.com',
    );
    expect(config.swaggerEnabled).toBe(true);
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
        PORT: 'abc',
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        SESSION_SECRET: 'secreto',
        GOOGLE_CLIENT_ID: 'id',
        GOOGLE_CLIENT_SECRET: 'secret',
        GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
      }),
    ).toThrow(/PORT/);

    expect(() =>
      validateAppEnv({
        NODE_ENV: 'otro',
        PORT: '3000',
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        SESSION_SECRET: 'secreto',
        GOOGLE_CLIENT_ID: 'id',
        GOOGLE_CLIENT_SECRET: 'secret',
        GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
      }),
    ).toThrow(/NODE_ENV/);
  });
});
