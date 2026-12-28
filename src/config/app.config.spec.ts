import { validateAppEnv } from './app.config.js';

describe('validateAppEnv', () => {
  const baseValidEnv = {
    NODE_ENV: 'development',
    PORT: '3100',
    DATABASE_URL: 'postgresql://magnalia:magnalia-local@127.0.0.1:5432/magnalia',
    ALLOWED_EMAIL_DOMAIN: 'UCB.EDU.BO',
    SESSION_SECRET: 'secreto-ficticio-de-al-menos-32-caracteres-ok',
    GOOGLE_CLIENT_ID: '0000-ficticio.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'GOCSPX-ficticio',
    GOOGLE_REDIRECT_URI: 'http://localhost:3100/api/auth/google/callback',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'magnalia-privado',
    S3_ACCESS_KEY_ID: 'minio-user-test',
    S3_SECRET_ACCESS_KEY: 'minio-secret-test',
  };

  it('selects the comparator independently while preserving reference fallback', () => {
    const env = { ...baseValidEnv, REFERENCE_SOLVER_MODEL: 'gemini-helium' };
    expect(validateAppEnv(env)).toMatchObject({
      geminiComparatorModel: 'gemini-helium', geminiComparatorThinkingLevel: 'high',
    });
    expect(validateAppEnv({ ...env, GEMINI_COMPARATOR_MODEL: 'gemini-3-flash-preview',
      GEMINI_COMPARATOR_THINKING_LEVEL: ' LOW ' })).toMatchObject({
      geminiComparatorModel: 'gemini-3-flash-preview', geminiComparatorThinkingLevel: 'low',
      referenceSolverModel: 'gemini-helium', geminiTranscriptionModel: 'gemini-helium',
    });
    expect(() => validateAppEnv({ ...env, GEMINI_COMPARATOR_THINKING_LEVEL: 'off' }))
      .toThrow(/GEMINI_COMPARATOR_THINKING_LEVEL/);
  });

  it('keeps transcription reasoning independent from the reference solver', () => {
    expect(validateAppEnv(baseValidEnv).geminiTranscriptionThinkingLevel).toBeUndefined();
    const env = {
      ...baseValidEnv,
      REFERENCE_SOLVER_MODEL: 'gemini-helium',
      GEMINI_TRANSCRIPTION_MODEL: 'gemini-3-flash-preview',
      GEMINI_TRANSCRIPTION_THINKING_LEVEL: ' MINIMAL ',
    };
    expect(validateAppEnv(env)).toMatchObject({
      referenceSolverModel: 'gemini-helium',
      geminiTranscriptionModel: 'gemini-3-flash-preview',
      geminiTranscriptionThinkingLevel: 'minimal',
    });
    expect(() =>
      validateAppEnv({ ...env, GEMINI_TRANSCRIPTION_THINKING_LEVEL: 'disabled' }),
    ).toThrow(/GEMINI_TRANSCRIPTION_THINKING_LEVEL/);
  });

  it('limits concurrent page calls per booklet', () => {
    expect(validateAppEnv(baseValidEnv).transcriptionConcurrency).toBe(2);
    for (const value of ['1', '3']) {
      expect(validateAppEnv({ ...baseValidEnv, TRANSCRIPTION_CONCURRENCY: value }).transcriptionConcurrency).toBe(Number(value));
    }
    for (const value of ['0', '4', '1.5']) {
      expect(() => validateAppEnv({ ...baseValidEnv, TRANSCRIPTION_CONCURRENCY: value })).toThrow(/TRANSCRIPTION_CONCURRENCY/);
    }
  });

  it('accepts valid HTTP development settings with SESSION_COOKIE_SECURE=false', () => {
    const config = validateAppEnv({
      ...baseValidEnv,
      SESSION_COOKIE_SECURE: 'false',
    });

    expect(config.port).toBe(3100);
    expect(config.databaseUrl).toBe(
      'postgresql://magnalia:magnalia-local@127.0.0.1:5432/magnalia',
    );
    expect(config.allowedEmailDomain).toBe('ucb.edu.bo');
    expect(config.sessionCookieSecure).toBe(false);
    expect(config.swaggerEnabled).toBe(true);
  });

  it('rejects SESSION_COOKIE_SECURE=false in production or for an HTTPS callback', () => {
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

  it('fails startup when a required Google credential is missing without disclosing other secrets', () => {
    const secretPresent = 'SECRETO_CONFIDENCIAL_NO_MOSTRAR_999';
    const clientIdPresent = 'CLIENT_ID_CONFIDENCIAL_NO_MOSTRAR_888';

    let caughtError: Error | undefined;
    try {
      validateAppEnv({
        NODE_ENV: 'production',
        PORT: '3000',
        DATABASE_URL: 'postgresql://magnalia:magnalia-local@127.0.0.1:5432/magnalia',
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

  it('rejects invalid PORT and NODE_ENV values', () => {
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

  it('requires an absolute GOOGLE_REDIRECT_URI and HTTPS or development loopback', () => {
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

  it('validates required S3/MinIO settings without disclosing secrets', () => {
    const valid = validateAppEnv(baseValidEnv);
    expect(valid.s3Endpoint).toBe('http://localhost:9000');
    expect(valid.s3Bucket).toBe('magnalia-privado');
    expect(valid.s3ForcePathStyle).toBe(true);
    expect(valid.referenceSolverModel).toBe('gemini-4-hydrogen');
    expect(valid.referenceMaxAttempts).toBe(3);
    expect(valid.workerLeaseSeconds).toBe(120);
    expect(valid.s3PutTimeoutMs).toBe(60_000);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        S3_PUT_TIMEOUT_MS: '120000',
        PENDING_OBJECT_RECONCILE_AGE_SECONDS: '60',
      }),
    ).toThrow(/S3_PUT_TIMEOUT_MS/);

    const s3Secret = 'S3_SECRET_CONFIDENCIAL_12345';
    let s3Error: Error | undefined;
    try {
      validateAppEnv({
        ...baseValidEnv,
        S3_ENDPOINT: undefined,
        S3_BUCKET: undefined,
        S3_ACCESS_KEY_ID: undefined,
        S3_SECRET_ACCESS_KEY: s3Secret,
      });
    } catch (error) {
      s3Error = error as Error;
    }
    expect(s3Error?.message).toContain('S3_ENDPOINT');
    expect(s3Error?.message).toContain('S3_BUCKET');
    expect(s3Error?.message).toContain('S3_ACCESS_KEY_ID');
    expect(s3Error?.message).not.toContain(s3Secret);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        S3_ENDPOINT: 'ftp://invalido.local',
      }),
    ).toThrow(/S3_ENDPOINT/);
  });

  it('requires SESSION_SECRET of at least 32 characters in production and validates centralized optional env vars', () => {
    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        GOOGLE_REDIRECT_URI:
          'https://piloto.ucb.edu.bo/api/auth/google/callback',
        SESSION_COOKIE_SECURE: 'true',
        SESSION_SECRET: 'demasiado-corto',
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      validateAppEnv({
        ...baseValidEnv,
        NODE_ENV: 'production',
        GOOGLE_REDIRECT_URI:
          'https://piloto.ucb.edu.bo/api/auth/google/callback',
        SESSION_COOKIE_SECURE: 'true',
        PGSSLMODE: 'no-verify',
      }),
    ).toThrow(/PGSSLMODE/);

    const custom = validateAppEnv({
      ...baseValidEnv,
      PG_POOL_MAX: '12',
      PGSSLMODE: 'verify-full',
      TRUST_PROXY: 'false',
      GEMINI_TRANSCRIPTION_MODEL: 'gemini-4-flash',
      TYPST_BIN: '/usr/local/bin/typst',
    });
    expect(custom.pgPoolMax).toBe(12);
    expect(custom.pgSslMode).toBe('verify-full');
    expect(custom.trustProxy).toBe(false);
    expect(custom.geminiTranscriptionModel).toBe('gemini-4-flash');
    expect(custom.typstBin).toBe('/usr/local/bin/typst');
  });
});
