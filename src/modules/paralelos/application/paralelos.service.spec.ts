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
import { ParalelosSqliteRepository } from '../infrastructure/paralelos.sqlite.repository.js';
import { ParalelosService } from './paralelos.service.js';
import { PARALELOS_REPOSITORY_PORT } from './ports/paralelos-repository.port.js';

describe('ParalelosService (capa de aplicacion + repositorio SQLite real)', () => {
  let tempDir: string;
  let moduleRef: TestingModule;
  let service: ParalelosService;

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
          provide: PARALELOS_REPOSITORY_PORT,
          useClass: ParalelosSqliteRepository,
        },
        ParalelosService,
      ],
    }).compile();

    const dbService = moduleRef.get(DatabaseService);
    runMigrations(dbService.getConnection());
    seedDemoData(dbService.getConnection());

    service = moduleRef.get(ParalelosService);
  });

  afterEach(async () => {
    await moduleRef.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('devuelve exactamente Calculo A, Calculo B y Algebra A para el primer docente', () => {
    const asignaciones = service.listarAsignaciones(
      SEED_IDS.personas.docenteUno,
    );

    expect(asignaciones).toHaveLength(3);
    expect(asignaciones).toEqual([
      {
        id: SEED_IDS.paralelos.calculoA,
        designacion: 'Paralelo 1',
        materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
        semestre: { periodo: '1-2026' },
      },
      {
        id: SEED_IDS.paralelos.calculoB,
        designacion: 'Paralelo 2',
        materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
        semestre: { periodo: '1-2026' },
      },
      {
        id: SEED_IDS.paralelos.algebraA,
        designacion: 'Paralelo 1',
        materia: { codigo: 'MAT-102', nombre: 'Álgebra Lineal' },
        semestre: { periodo: '1-2026' },
      },
    ]);

    const ids = new Set(asignaciones.map((p) => p.id));
    expect(ids.size).toBe(3);
    expect(ids.has(SEED_IDS.paralelos.calculoC)).toBe(false);
  });

  it('devuelve el detalle de un paralelo propio del docente', () => {
    const detalle = service.obtenerDetalle(
      SEED_IDS.personas.docenteUno,
      SEED_IDS.paralelos.calculoB,
    );

    expect(detalle).toEqual({
      id: SEED_IDS.paralelos.calculoB,
      designacion: 'Paralelo 2',
      materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
      semestre: { periodo: '1-2026' },
    });
  });

  it('devuelve ausencia (null) tanto para Calculo C (ajeno) como para un UUID inexistente', () => {
    const inexistenteId = '99999999-9999-4999-8999-999999999999';

    const ajeno = service.obtenerDetalle(
      SEED_IDS.personas.docenteUno,
      SEED_IDS.paralelos.calculoC,
    );
    const inexistente = service.obtenerDetalle(
      SEED_IDS.personas.docenteUno,
      inexistenteId,
    );

    expect(ajeno).toBeNull();
    expect(inexistente).toBeNull();
  });

  it('devuelve unicamente Calculo C para el segundo docente y lista vacia para docente sin asignaciones', () => {
    const delSegundo = service.listarAsignaciones(
      SEED_IDS.personas.docenteDos,
    );
    expect(delSegundo).toHaveLength(1);
    expect(delSegundo[0]?.id).toBe(SEED_IDS.paralelos.calculoC);
    expect(delSegundo[0]?.designacion).toBe('Paralelo 3');

    const sinAsignaciones = service.listarAsignaciones(
      SEED_IDS.personas.docenteSinAsignaciones,
    );
    expect(sinAsignaciones).toEqual([]);
  });
});
