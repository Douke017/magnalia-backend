import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import {
  APP_CONFIG_KEY,
  validateAppEnv,
} from '../../../config/app.config.js';
import { DatabaseService } from '../../../database/database.service.js';
import { runMigrations } from '../../../database/migrator.js';
import { SEED_IDS, seedDemoData } from '../../../database/seed.js';
import { SectionsSqliteRepository } from '../infrastructure/sections.sqlite.repository.js';
import { SectionsService } from './sections.service.js';
import { SECTIONS_REPOSITORY_PORT } from './ports/sections-repository.port.js';

describe('SectionsService with a real SQLite repository', () => {
  let tempDir: string;
  let moduleRef: TestingModule;
  let service: SectionsService;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-paralelos-test-'));
    const databasePath = join(tempDir, 'test.sqlite');

    const testConfig = validateAppEnv({
      NODE_ENV: 'test',
      PORT: '3000',
      DATABASE_PATH: databasePath,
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
          useClass: SectionsSqliteRepository,
        },
        SectionsService,
      ],
    }).compile();

    const dbService = moduleRef.get(DatabaseService);
    runMigrations(dbService.getConnection());
    seedDemoData(dbService.getConnection());

    service = moduleRef.get(SectionsService);
  });

  afterEach(async () => {
    await moduleRef.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns exactly the assigned calculus and algebra sections for the first teacher', () => {
    const assignments = service.listAssignments(
      SEED_IDS.people.teacherOne,
    );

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

    const ids = new Set(assignments.map((p) => p.id));
    expect(ids.size).toBe(3);
    expect(ids.has(SEED_IDS.sections.calculusC)).toBe(false);
  });

  it('returns the detail of a section owned by the teacher', () => {
    const detail = service.getDetail(
      SEED_IDS.people.teacherOne,
      SEED_IDS.sections.calculusB,
    );

    expect(detail).toEqual({
      id: SEED_IDS.sections.calculusB,
      designacion: 'Paralelo 2',
      materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
      semestre: { periodo: '1-2026' },
    });
  });

  it('returns null for both a section owned by another teacher and a nonexistent UUID', () => {
    const nonexistentId = '99999999-9999-4999-8999-999999999999';

    const foreign = service.getDetail(
      SEED_IDS.people.teacherOne,
      SEED_IDS.sections.calculusC,
    );
    const nonexistent = service.getDetail(
      SEED_IDS.people.teacherOne,
      nonexistentId,
    );

    expect(foreign).toBeNull();
    expect(nonexistent).toBeNull();
  });

  it('returns only the assigned calculus section for the second teacher and an empty list for an unassigned teacher', () => {
    const forSecondTeacher = service.listAssignments(
      SEED_IDS.people.teacherTwo,
    );
    expect(forSecondTeacher).toHaveLength(1);
    expect(forSecondTeacher[0]?.id).toBe(SEED_IDS.sections.calculusC);
    expect(forSecondTeacher[0]?.designacion).toBe('Paralelo 3');

    const withoutAssignments = service.listAssignments(
      SEED_IDS.people.teacherWithoutAssignments,
    );
    expect(withoutAssignments).toEqual([]);
  });
});
