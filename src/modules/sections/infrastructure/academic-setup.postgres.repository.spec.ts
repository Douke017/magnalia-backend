import { Test, TestingModule } from '@nestjs/testing';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { normalizeComparisonKey } from '../../../common/validation/academic-normalization.js';
import {
  APP_CONFIG_KEY,
  validateAppEnv,
} from '../../../config/app.config.js';
import { authorizeTeacher } from '../../../database/authorize-teacher.cli.js';
import { DatabaseService } from '../../../database/database.service.js';
import { SEED_IDS, seedDemoData } from '../../../database/seed.js';
import {
  createIsolatedPostgresDatabase,
  type IsolatedPostgresDatabase,
  TEST_POSTGRES_URL,
} from '../../../../test/helpers/postgres-test-db.js';
import { AcademicSetupPostgresRepository } from './academic-setup.postgres.repository.js';

describe.runIf(Boolean(TEST_POSTGRES_URL))(
  'AcademicSetupPostgresRepository concurrency under READ COMMITTED and CLI student role protection',
  () => {
    let pgDb: IsolatedPostgresDatabase;
    let moduleRef: TestingModule;
    let repository: AcademicSetupPostgresRepository;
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
        SESSION_SECRET: 'secreto-concurrency-test',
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
          AcademicSetupPostgresRepository,
        ],
      }).compile();

      databaseService = moduleRef.get(DatabaseService);
      await seedDemoData(databaseService.sql);
      repository = moduleRef.get(AcademicSetupPostgresRepository);
    });

    afterEach(async () => {
      await moduleRef.close();
      await pgDb.close();
    });

    it('handles concurrent getOrCreateSection calls for a new subject and section without 23505 errors', async () => {
      const input = {
        teacherId: SEED_IDS.people.teacherOne,
        termId: SEED_IDS.terms.current,
        subjectCodeNorm: 'IOO-202',
        cleanSubjectName: 'Investigación Operativa II',
        subjectNameNorm: normalizeComparisonKey('Investigación Operativa II'),
        cleanDesignation: 'Paralelo 1',
        designationNorm: normalizeComparisonKey('Paralelo 1'),
      };

      const [first, second] = await Promise.all([
        repository.getOrCreateSection(input),
        repository.getOrCreateSection(input),
      ]);

      expect(first.id).toBe(second.id);
      expect(first.materia.codigo).toBe('IOO-202');
    });

    it('handles concurrent applyImportRoster calls across distinct sections for the same new student without 23505 errors', async () => {
      const sharedRows = [
        {
          rowNumber: 2,
          cleanName: 'Camila Flores',
          nameNorm: 'camila flores',
          emailNorm: 'camila.flores@ucb.edu.bo',
        },
      ];

      const [outcomeA, outcomeC] = await Promise.all([
        repository.applyImportRoster(
          SEED_IDS.people.teacherOne,
          SEED_IDS.sections.calculusA,
          sharedRows,
          [],
        ),
        repository.applyImportRoster(
          SEED_IDS.people.teacherTwo,
          SEED_IDS.sections.calculusC,
          sharedRows,
          [],
        ),
      ]);

      expect(outcomeA).toEqual({ creadas: 1, existentes: 0 });
      expect(outcomeC).toEqual({ creadas: 1, existentes: 0 });

      const prevDatabaseUrl = process.env['DATABASE_URL'];
      const prevDomain = process.env['ALLOWED_EMAIL_DOMAIN'];
      process.env['DATABASE_URL'] = pgDb.databaseUrl;
      process.env['ALLOWED_EMAIL_DOMAIN'] = 'ucb.edu.bo';
      try {
        await expect(
          authorizeTeacher(['camila.flores@ucb.edu.bo', 'Camila Flores']),
        ).rejects.toThrow(/estudiante/i);
      } finally {
        if (prevDatabaseUrl === undefined) delete process.env['DATABASE_URL'];
        else process.env['DATABASE_URL'] = prevDatabaseUrl;
        if (prevDomain === undefined) delete process.env['ALLOWED_EMAIL_DOMAIN'];
        else process.env['ALLOWED_EMAIL_DOMAIN'] = prevDomain;
      }
    });
  },
);
