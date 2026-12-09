import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { APP_CONFIG_KEY, type AppConfig, validateAppEnv } from '../config/app.config.js';
import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import {
  DATABASE_PATH_BLANK_ERROR,
  resolveDatabasePath,
} from './resolve-database-path.js';
import { seedDemoData } from './seed.js';

describe('Resolucion compartida de DATABASE_PATH (CLI y NestJS)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-db-path-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('interpreta comentarios en linea en .env exactamente igual que NestJS y sin requerir credenciales de Google en los CLI', async () => {
    const envPath = join(tempDir, '.env');
    const targetDb = join(tempDir, 'oferta.sqlite');

    writeFileSync(
      envPath,
      `DATABASE_PATH=${targetDb.replaceAll('\\', '/')} # piloto\n`,
      'utf8',
    );

    const cliResolved = resolveDatabasePath({
      env: {},
      envFilePath: envPath,
    });
    expect(cliResolved).toBe(targetDb.replaceAll('\\', '/'));

    const db = openSqliteDatabase(cliResolved);
    try {
      runMigrations(db);
      seedDemoData(db);
    } finally {
      db.close();
    }

    writeFileSync(
      envPath,
      [
        `DATABASE_PATH=${targetDb.replaceAll('\\', '/')} # piloto`,
        'ALLOWED_EMAIL_DOMAIN=ucb.edu.bo',
        'SESSION_SECRET=secreto-ficticio',
        'GOOGLE_CLIENT_ID=id-ficticio',
        'GOOGLE_CLIENT_SECRET=secreto-google-ficticio',
        'GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback',
        'S3_ENDPOINT=http://localhost:9000',
        'S3_BUCKET=magnalia-privado',
        'S3_ACCESS_KEY_ID=minio-test',
        'S3_SECRET_ACCESS_KEY=minio-test',
      ].join('\n'),
      'utf8',
    );

    const originalDbEnv = process.env['DATABASE_PATH'];
    delete process.env['DATABASE_PATH'];
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: envPath,
            ignoreEnvVars: true,
          }),
        ],
        providers: [
          {
            provide: APP_CONFIG_KEY,
            useFactory: (): AppConfig => validateAppEnv(process.env),
          },
        ],
      }).compile();

      const nestConfig = moduleRef.get<AppConfig>(APP_CONFIG_KEY);
      expect(nestConfig.databasePath).toBe(cliResolved);
      await moduleRef.close();
    } finally {
      if (originalDbEnv !== undefined) {
        process.env['DATABASE_PATH'] = originalDbEnv;
      } else {
        delete process.env['DATABASE_PATH'];
      }
      delete process.env['ALLOWED_EMAIL_DOMAIN'];
      delete process.env['SESSION_SECRET'];
      delete process.env['GOOGLE_CLIENT_ID'];
      delete process.env['GOOGLE_CLIENT_SECRET'];
      delete process.env['GOOGLE_REDIRECT_URI'];
      delete process.env['S3_ENDPOINT'];
      delete process.env['S3_BUCKET'];
      delete process.env['S3_ACCESS_KEY_ID'];
      delete process.env['S3_SECRET_ACCESS_KEY'];
    }
  });

  it('rechaza DATABASE_PATH compuesto por espacios con el mismo diagnostico en CLI y NestJS incluso si .env tiene una ruta valida', () => {
    const envPath = join(tempDir, '.env');
    writeFileSync(envPath, 'DATABASE_PATH=./oferta-piloto.sqlite\n', 'utf8');

    expect(() =>
      resolveDatabasePath({
        env: { DATABASE_PATH: '   ' },
        envFilePath: envPath,
      }),
    ).toThrow(DATABASE_PATH_BLANK_ERROR);

    expect(() =>
      validateAppEnv({
        DATABASE_PATH: '   ',
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        SESSION_SECRET: 'secreto-ficticio',
        GOOGLE_CLIENT_ID: 'id-ficticio',
        GOOGLE_CLIENT_SECRET: 'secreto-google-ficticio',
        GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
      }),
    ).toThrow(DATABASE_PATH_BLANK_ERROR);

    // Tambien rechaza DATABASE_PATH compuesto por espacios dentro de .env
    writeFileSync(envPath, 'DATABASE_PATH="   "\n', 'utf8');
    expect(() =>
      resolveDatabasePath({
        env: {},
        envFilePath: envPath,
      }),
    ).toThrow(DATABASE_PATH_BLANK_ERROR);
  });
});
