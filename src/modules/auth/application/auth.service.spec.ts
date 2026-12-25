import { Test, TestingModule } from '@nestjs/testing';
import {
  APP_CONFIG_KEY,
  validateAppEnv,
} from '../../../config/app.config.js';
import { DatabaseService } from '../../../database/database.service.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../../../database/seed.js';
import {
  createIsolatedPostgresDatabase,
  type IsolatedPostgresDatabase,
  TEST_POSTGRES_URL,
} from '../../../../test/helpers/postgres-test-db.js';
import { AuthPostgresRepository } from '../infrastructure/auth.postgres.repository.js';
import { AuthService } from './auth.service.js';
import { AUTH_REPOSITORY_PORT } from './ports/auth-repository.port.js';
import {
  type AuthorizationRequestParams,
  IDENTITY_PROVIDER_PORT,
  IdentityProviderUnavailableError,
  type IIdentityProvider,
  InvalidIdentityError,
} from './ports/identity-provider.port.js';
import type { VerifiedIdentity } from './types/auth.types.js';

class StubIdentityProvider implements IIdentityProvider {
  buildAuthorizationUrl(params: AuthorizationRequestParams): string {
    const query = new URLSearchParams({
      state: params.state,
      ...(params.codeChallenge ? { code_challenge: params.codeChallenge } : {}),
    });
    return `https://idp.test.local/authorize?${query.toString()}`;
  }

  exchangeCodeAndVerifyIdentity(
    code: string,
    expectedNonce: string,
    codeVerifier?: string,
  ): Promise<VerifiedIdentity> {
    if (!expectedNonce || !codeVerifier) {
      return Promise.reject(new InvalidIdentityError('missing_nonce'));
    }
    if (code === 'unavailable') {
      return Promise.reject(
        new IdentityProviderUnavailableError('google_oidc_unavailable'),
      );
    }
    if (code === 'invalid') {
      return Promise.reject(new InvalidIdentityError('invalid_token'));
    }

    const [rawEmail, explicitSub] = code.split('|');
    const email = rawEmail!.toLowerCase();
    return Promise.resolve({
      subject: explicitSub ?? `sub-${email}`,
      email,
      emailVerified: true,
      hostedDomain: email.split('@')[1],
    });
  }
}

describe.runIf(Boolean(TEST_POSTGRES_URL))(
  'AuthService atomicity, Google subject conflicts, and provider availability (PostgreSQL)',
  () => {
    let pgDb: IsolatedPostgresDatabase;
    let moduleRef: TestingModule;
    let authService: AuthService;
    let databaseService: DatabaseService;

    beforeEach(async () => {
      pgDb = await createIsolatedPostgresDatabase();

      const testConfig = validateAppEnv({
        NODE_ENV: 'test',
        PORT: '3000',
        DATABASE_URL: pgDb.databaseUrl,
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        GOOGLE_CLIENT_ID: '0000-test.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'GOCSPX-test',
        GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
        SESSION_SECRET: 'secreto-atomic-test',
        SESSION_COOKIE_SECURE: 'false',
        SWAGGER_ENABLED: 'false',
        S3_ENDPOINT: 'http://localhost:9000',
        S3_BUCKET: 'magnalia-privado',
        S3_ACCESS_KEY_ID: 'minio-test',
        S3_SECRET_ACCESS_KEY: 'minio-test',
      });

      moduleRef = await Test.createTestingModule({
        providers: [
          { provide: APP_CONFIG_KEY, useValue: testConfig },
          DatabaseService,
          { provide: AUTH_REPOSITORY_PORT, useClass: AuthPostgresRepository },
          { provide: IDENTITY_PROVIDER_PORT, useClass: StubIdentityProvider },
          AuthService,
        ],
      }).compile();

      databaseService = moduleRef.get(DatabaseService);
      await seedDemoData(databaseService.sql);
      authService = moduleRef.get(AuthService);
    });

    afterEach(async () => {
      await moduleRef.close();
      await pgDb.close();
    });

    it('rolls back linking, revocation, and creation if session storage fails and allows a fresh sign-in', async () => {
      const start1 = await authService.startSignIn();
      const login1 = await authService.completeSignIn({
        code: SEED_EMAILS.teacherOne,
        state: start1.state,
        cookieState: start1.cookieState,
      });
      expect(login1.ok).toBe(true);
      if (!login1.ok) throw new Error('Se esperaba ingreso exitoso del docente 1.');
      const tokenTeacherOne = login1.session.sessionToken;
      expect((await authService.validateSession(tokenTeacherOne))?.id).toBe(
        SEED_IDS.people.teacherOne,
      );

      await pgDb.pool.query(`
        CREATE FUNCTION fail_new_session_insert_fn() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'simulated_session_insert_failure';
        END;
        $$;
        CREATE TRIGGER fail_new_session_insert
        BEFORE INSERT ON sesion
        FOR EACH ROW EXECUTE FUNCTION fail_new_session_insert_fn();
      `);

      const start2 = await authService.startSignIn();
      await expect(
        authService.completeSignIn({
          code: SEED_EMAILS.teacherTwo,
          state: start2.state,
          cookieState: start2.cookieState,
          existingSessionToken: tokenTeacherOne,
        }),
      ).rejects.toThrow(/simulated_session_insert_failure/);

      expect((await authService.validateSession(tokenTeacherOne))?.id).toBe(
        SEED_IDS.people.teacherOne,
      );

      const teacherTwoRow = (await databaseService.sql
        .prepare('SELECT google_sub FROM persona WHERE id = ?')
        .get(SEED_IDS.people.teacherTwo)) as { google_sub: string | null };
      expect(teacherTwoRow.google_sub).toBeNull();

      await pgDb.pool.query('DROP TRIGGER fail_new_session_insert ON sesion;');

      const start3 = await authService.startSignIn();
      const login2 = await authService.completeSignIn({
        code: SEED_EMAILS.teacherTwo,
        state: start3.state,
        cookieState: start3.cookieState,
        existingSessionToken: tokenTeacherOne,
      });

      expect(login2.ok).toBe(true);
      if (!login2.ok) throw new Error('Se esperaba ingreso exitoso del docente 2 tras reintento.');

      expect(await authService.validateSession(tokenTeacherOne)).toBeNull();
      expect((await authService.validateSession(login2.session.sessionToken))?.id).toBe(
        SEED_IDS.people.teacherTwo,
      );
    });

    it('rejects a Google subject already linked to another teacher and preserves the earlier session', async () => {
      const sharedSub = 'google-sub-compartido-001';

      const start1 = await authService.startSignIn();
      const login1 = await authService.completeSignIn({
        code: `${SEED_EMAILS.teacherOne}|${sharedSub}`,
        state: start1.state,
        cookieState: start1.cookieState,
      });
      expect(login1.ok).toBe(true);
      if (!login1.ok) throw new Error('Se esperaba ingreso exitoso del docente 1.');
      const tokenTeacherOne = login1.session.sessionToken;

      const start2 = await authService.startSignIn();
      const conflictOutcome = await authService.completeSignIn({
        code: `${SEED_EMAILS.teacherTwo}|${sharedSub}`,
        state: start2.state,
        cookieState: start2.cookieState,
        existingSessionToken: tokenTeacherOne,
      });

      expect(conflictOutcome).toEqual({
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'identity_subject_mismatch',
      });

      expect((await authService.validateSession(tokenTeacherOne))?.id).toBe(
        SEED_IDS.people.teacherOne,
      );
    });

    it('distinguishes transient provider unavailability from an invalid identity', async () => {
      const startUnavailable = await authService.startSignIn();
      const unavailableOutcome = await authService.completeSignIn({
        code: 'unavailable',
        state: startUnavailable.state,
        cookieState: startUnavailable.cookieState,
      });
      expect(unavailableOutcome).toEqual({
        ok: false,
        kind: 'provider_unavailable',
        reasonCode: 'google_oidc_unavailable',
      });

      const startInvalid = await authService.startSignIn();
      const invalidOutcome = await authService.completeSignIn({
        code: 'invalid',
        state: startInvalid.state,
        cookieState: startInvalid.cookieState,
      });
      expect(invalidOutcome).toEqual({
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_token',
      });

      const tamperedOutcome = await authService.completeSignIn({
        code: SEED_EMAILS.teacherOne,
        state: startInvalid.state,
        cookieState: `${startInvalid.cookieState}tampered`,
      });
      expect(tamperedOutcome).toEqual({
        ok: false,
        kind: 'invalid_identity',
        reasonCode: 'invalid_or_missing_state',
      });
    });
  },
);
