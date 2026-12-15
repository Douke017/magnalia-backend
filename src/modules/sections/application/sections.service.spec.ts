import { Test, TestingModule } from '@nestjs/testing';
import {
  APP_CONFIG_KEY,
  validateAppEnv,
} from '../../../config/app.config.js';
import { DatabaseService } from '../../../database/database.service.js';
import { SEED_IDS, seedDemoData } from '../../../database/seed.js';
import {
  createIsolatedPostgresDatabase,
  type IsolatedPostgresDatabase,
  TEST_POSTGRES_URL,
} from '../../../../test/helpers/postgres-test-db.js';
import { SectionsPostgresRepository } from '../infrastructure/sections.postgres.repository.js';
import { SectionsService } from './sections.service.js';
import { SECTIONS_REPOSITORY_PORT } from './ports/sections-repository.port.js';

describe.runIf(Boolean(TEST_POSTGRES_URL))(
  'SectionsService with PostgreSQL repository',
  () => {
    let pgDb: IsolatedPostgresDatabase;
    let moduleRef: TestingModule;
    let service: SectionsService;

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
        SESSION_SECRET: 'test-secret',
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
          {
            provide: SECTIONS_REPOSITORY_PORT,
            useClass: SectionsPostgresRepository,
          },
          SectionsService,
        ],
      }).compile();

      const dbService = moduleRef.get(DatabaseService);
      await seedDemoData(dbService.sql);
      service = moduleRef.get(SectionsService);
    });

    afterEach(async () => {
      await moduleRef.close();
      await pgDb.close();
    });

    it('returns exactly the assigned calculus and algebra sections for the first teacher', async () => {
      const assignments = await service.listAssignments(SEED_IDS.people.teacherOne);

      expect(assignments).toHaveLength(3);
      expect(assignments).toEqual([
        {
          id: SEED_IDS.sections.calculusA,
          designacion: 'Paralelo 1',
          materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
          semestre: { periodo: '1-2026' },
        },
        {
          id: SEED_IDS.sections.calculusB,
          designacion: 'Paralelo 2',
          materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
          semestre: { periodo: '1-2026' },
        },
        {
          id: SEED_IDS.sections.algebraA,
          designacion: 'Paralelo 1',
          materia: { codigo: 'MAT-102', nombre: 'Álgebra Lineal' },
          semestre: { periodo: '1-2026' },
        },
      ]);
    });

    it('returns the detail of a section owned by the teacher and null for foreign/missing sections', async () => {
      const detail = await service.getDetail(
        SEED_IDS.people.teacherOne,
        SEED_IDS.sections.calculusB,
      );
      expect(detail).toEqual({
        id: SEED_IDS.sections.calculusB,
        designacion: 'Paralelo 2',
        materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
        semestre: { periodo: '1-2026' },
      });

      expect(
        await service.getDetail(SEED_IDS.people.teacherOne, SEED_IDS.sections.calculusC),
      ).toBeNull();
      expect(
        await service.getDetail(
          SEED_IDS.people.teacherOne,
          '99999999-9999-4999-8999-999999999999',
        ),
      ).toBeNull();
    });
  },
);
