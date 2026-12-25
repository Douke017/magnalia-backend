import { randomUUID } from 'node:crypto';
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
import { AuthPostgresRepository } from './auth.postgres.repository.js';

describe.runIf(Boolean(TEST_POSTGRES_URL))(
  'AuthPostgresRepository case-insensitive index and sign-in transaction',
  () => {
    let pgDb: IsolatedPostgresDatabase;
    let moduleRef: TestingModule;
    let repository: AuthPostgresRepository;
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
        SESSION_SECRET: 'secreto-repo-test',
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
          AuthPostgresRepository,
        ],
      }).compile();

      databaseService = moduleRef.get(DatabaseService);
      await seedDemoData(databaseService.sql);
      repository = moduleRef.get(AuthPostgresRepository);
    });

    afterEach(async () => {
      await moduleRef.close();
      await pgDb.close();
    });

    it('accepts case variants during sign-in using normalized email matching', async () => {
      const nowIso = new Date().toISOString();
      const expiresAtIso = new Date(Date.now() + 3600_000).toISOString();

      const upperResult = await repository.confirmTeacherSignIn({
        universityEmail: SEED_EMAILS.teacherOne.toUpperCase(),
        googleSub: 'sub-ana-001',
        newSessionId: randomUUID(),
        newSessionTokenHash: 'hash-upper-1',
        nowIso,
        expiresAtIso,
      });
      expect(upperResult).toEqual({
        ok: true,
        teacherId: SEED_IDS.people.teacherOne,
      });

      const mixedResult = await repository.confirmTeacherSignIn({
        universityEmail: 'AnA.MaRtInEz@UcB.eDu.Bo',
        googleSub: 'sub-ana-001',
        existingSessionTokenHash: 'hash-upper-1',
        newSessionId: randomUUID(),
        newSessionTokenHash: 'hash-upper-2',
        nowIso,
        expiresAtIso,
      });
      expect(mixedResult).toEqual({
        ok: true,
        teacherId: SEED_IDS.people.teacherOne,
      });
    });

    it('prunes expired sessions automatically during teacher sign-in', async () => {
      const expiredIso = new Date(Date.now() - 60_000).toISOString();
      const futureIso = new Date(Date.now() + 3600_000).toISOString();
      const nowIso = new Date().toISOString();

      await databaseService.sql
        .prepare(
          `INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
           VALUES (?, 'expired-token-hash', ?, ?, ?, NULL)`,
        )
        .run(
          randomUUID(),
          SEED_IDS.people.teacherTwo,
          expiredIso,
          expiredIso,
        );

      const signIn = await repository.confirmTeacherSignIn({
        universityEmail: SEED_EMAILS.teacherOne,
        googleSub: 'sub-ana-prune',
        newSessionId: randomUUID(),
        newSessionTokenHash: 'active-token-hash',
        nowIso,
        expiresAtIso: futureIso,
      });
      expect(signIn.ok).toBe(true);

      const remaining = (await databaseService.sql
        .prepare('SELECT token_hash FROM sesion ORDER BY token_hash')
        .all()) as Array<{ token_hash: string }>;
      expect(remaining).toEqual([{ token_hash: 'active-token-hash' }]);
    });
  },
);
