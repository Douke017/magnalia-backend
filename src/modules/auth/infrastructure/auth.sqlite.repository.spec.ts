import { randomUUID } from 'node:crypto';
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
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../../../database/seed.js';
import { AuthSqliteRepository } from './auth.sqlite.repository.js';

describe('AuthSqliteRepository (indice COLLATE NOCASE y camino real confirmarIngresoDocente)', () => {
  let tempDir: string;
  let moduleRef: TestingModule;
  let repository: AuthSqliteRepository;
  let databaseService: DatabaseService;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-auth-repo-'));
    const databasePath = join(tempDir, 'auth-repo.sqlite');

    const testConfig = validateAppEnv({
      NODE_ENV: 'test',
      PORT: '3000',
      DATABASE_PATH: databasePath,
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
        AuthSqliteRepository,
      ],
    }).compile();

    databaseService = moduleRef.get(DatabaseService);
    runMigrations(databaseService.getConnection());
    seedDemoData(databaseService.getConnection());

    repository = moduleRef.get(AuthSqliteRepository);
  });

  afterEach(async () => {
    await moduleRef.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('usa el indice unico de correo_universitario (SEARCH persona USING INDEX) y confirma ingresos con variantes en mayusculas', () => {
    const db = databaseService.getConnection();
    const planRows = db
      .prepare(
        `
        EXPLAIN QUERY PLAN
        SELECT id, correo_universitario, nombre_completo, perfil_acceso, google_sub
        FROM persona
        WHERE correo_universitario = ?
        LIMIT 1
        `,
      )
      .all(SEED_EMAILS.docenteUno) as Array<{ detail: string }>;

    const planText = planRows.map((row) => row.detail).join('\n');
    expect(planText).toMatch(/SEARCH persona USING INDEX/i);
    expect(planText).not.toMatch(/SCAN persona/i);

    const nowIso = new Date().toISOString();
    const expiresAtIso = new Date(Date.now() + 3600_000).toISOString();

    const upperResult = repository.confirmarIngresoDocente({
      correoUniversitario: SEED_EMAILS.docenteUno.toUpperCase(),
      googleSub: 'sub-ana-001',
      newSessionId: randomUUID(),
      newSessionTokenHash: 'hash-upper-1',
      nowIso,
      expiresAtIso,
    });
    expect(upperResult).toEqual({
      ok: true,
      docenteId: SEED_IDS.personas.docenteUno,
    });

    const mixedResult = repository.confirmarIngresoDocente({
      correoUniversitario: 'AnA.MaRtInEz@UcB.eDu.Bo',
      googleSub: 'sub-ana-001',
      existingSessionTokenHash: 'hash-upper-1',
      newSessionId: randomUUID(),
      newSessionTokenHash: 'hash-upper-2',
      nowIso,
      expiresAtIso,
    });
    expect(mixedResult).toEqual({
      ok: true,
      docenteId: SEED_IDS.personas.docenteUno,
    });
  });

  it('depura estados OAuth vencidos al crear uno nuevo y consume atomicamente una sola vez con UPDATE RETURNING', () => {
    const expiredIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 300_000).toISOString();
    const nowIso = new Date().toISOString();

    repository.crearEstadoOauth('estado-expirado', 'nonce-exp', expiredIso);
    repository.crearEstadoOauth('estado-vigente', 'nonce-ok', futureIso);

    const remaining = databaseService
      .getConnection()
      .prepare('SELECT estado FROM oauth_estado ORDER BY estado')
      .all() as Array<{ estado: string }>;
    expect(remaining).toEqual([{ estado: 'estado-vigente' }]);

    expect(repository.consumirEstadoOauth('estado-vigente', nowIso)).toEqual({
      nonce: 'nonce-ok',
    });
    expect(repository.consumirEstadoOauth('estado-vigente', nowIso)).toBeNull();
  });
});
