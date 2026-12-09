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
import { AuthSqliteRepository } from '../infrastructure/auth.sqlite.repository.js';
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
    return `https://idp.test.local/authorize?state=${params.state}`;
  }

  exchangeCodeAndVerifyIdentity(
    code: string,
    expectedNonce: string,
  ): Promise<VerifiedIdentity> {
    if (!expectedNonce) {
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

    // Formato opcional "email|sub-explicito" para probar colision de google_sub entre correos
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

describe('AuthService (atomicidad, colision de google_sub e indisponibilidad del proveedor)', () => {
  let tempDir: string;
  let moduleRef: TestingModule;
  let authService: AuthService;
  let databaseService: DatabaseService;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-auth-atomic-'));
    const databasePath = join(tempDir, 'auth-atomic.sqlite');

    const testConfig = validateAppEnv({
      NODE_ENV: 'test',
      PORT: '3000',
      DATABASE_PATH: databasePath,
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
        { provide: AUTH_REPOSITORY_PORT, useClass: AuthSqliteRepository },
        { provide: IDENTITY_PROVIDER_PORT, useClass: StubIdentityProvider },
        AuthService,
      ],
    }).compile();

    databaseService = moduleRef.get(DatabaseService);
    runMigrations(databaseService.getConnection());
    seedDemoData(databaseService.getConnection());

    authService = moduleRef.get(AuthService);
  });

  afterEach(async () => {
    await moduleRef.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('revierte vinculo, revocacion y nueva sesion de forma atomica si falla el guardado de la nueva sesion y permite reintentar con un flujo nuevo', async () => {
    const db = databaseService.getConnection();

    const start1 = authService.iniciarIngreso();
    const login1 = await authService.completarIngreso({
      code: SEED_EMAILS.docenteUno,
      state: start1.state,
      cookieState: start1.state,
    });
    expect(login1.ok).toBe(true);
    if (!login1.ok) {
      throw new Error('Se esperaba ingreso exitoso del docente 1.');
    }
    const tokenDocenteUno = login1.session.sessionToken;
    expect(authService.validarSesion(tokenDocenteUno)?.id).toBe(
      SEED_IDS.personas.docenteUno,
    );

    db.exec(`
      CREATE TRIGGER fail_new_session_insert
      BEFORE INSERT ON sesion
      BEGIN
        SELECT RAISE(ABORT, 'simulated_session_insert_failure');
      END;
    `);

    const start2 = authService.iniciarIngreso();
    await expect(
      authService.completarIngreso({
        code: SEED_EMAILS.docenteDos,
        state: start2.state,
        cookieState: start2.state,
        existingSessionToken: tokenDocenteUno,
      }),
    ).rejects.toThrow(/simulated_session_insert_failure/);

    expect(authService.validarSesion(tokenDocenteUno)?.id).toBe(
      SEED_IDS.personas.docenteUno,
    );

    const docenteDosRow = db
      .prepare('SELECT google_sub FROM persona WHERE id = ?')
      .get(SEED_IDS.personas.docenteDos) as { google_sub: string | null };
    expect(docenteDosRow.google_sub).toBeNull();

    const sesionesDocenteDos = db
      .prepare('SELECT COUNT(*) AS total FROM sesion WHERE docente_id = ?')
      .get(SEED_IDS.personas.docenteDos) as { total: number };
    expect(sesionesDocenteDos.total).toBe(0);

    const estadoConsumido = db
      .prepare('SELECT consumido_en FROM oauth_estado WHERE estado = ?')
      .get(start2.state) as { consumido_en: string | null };
    expect(estadoConsumido.consumido_en).not.toBeNull();

    db.exec('DROP TRIGGER fail_new_session_insert;');

    const start3 = authService.iniciarIngreso();
    const login2 = await authService.completarIngreso({
      code: SEED_EMAILS.docenteDos,
      state: start3.state,
      cookieState: start3.state,
      existingSessionToken: tokenDocenteUno,
    });

    expect(login2.ok).toBe(true);
    if (!login2.ok) {
      throw new Error('Se esperaba ingreso exitoso del docente 2 tras reintento.');
    }

    expect(authService.validarSesion(tokenDocenteUno)).toBeNull();
    expect(authService.validarSesion(login2.session.sessionToken)?.id).toBe(
      SEED_IDS.personas.docenteDos,
    );

    const docenteDosVinculado = db
      .prepare('SELECT google_sub FROM persona WHERE id = ?')
      .get(SEED_IDS.personas.docenteDos) as { google_sub: string | null };
    expect(docenteDosVinculado.google_sub).toBe(`sub-${SEED_EMAILS.docenteDos}`);
  });

  it('traduce un google_sub ya vinculado a otro docente a rechazo de identidad y conserva la sesion anterior', async () => {
    const db = databaseService.getConnection();
    const sharedSub = 'google-sub-compartido-001';

    const start1 = authService.iniciarIngreso();
    const login1 = await authService.completarIngreso({
      code: `${SEED_EMAILS.docenteUno}|${sharedSub}`,
      state: start1.state,
      cookieState: start1.state,
    });
    expect(login1.ok).toBe(true);
    if (!login1.ok) {
      throw new Error('Se esperaba ingreso exitoso del docente 1.');
    }
    const tokenDocenteUno = login1.session.sessionToken;

    // Presentar el mismo google_sub para otro correo docente registrado
    const start2 = authService.iniciarIngreso();
    const conflictOutcome = await authService.completarIngreso({
      code: `${SEED_EMAILS.docenteDos}|${sharedSub}`,
      state: start2.state,
      cookieState: start2.state,
      existingSessionToken: tokenDocenteUno,
    });

    expect(conflictOutcome).toEqual({
      ok: false,
      kind: 'invalid_identity',
      reasonCode: 'identity_subject_mismatch',
    });

    // La sesion previa del docente 1 permanece activa y el docente 2 queda intacto
    expect(authService.validarSesion(tokenDocenteUno)?.id).toBe(
      SEED_IDS.personas.docenteUno,
    );
    const docenteDos = db
      .prepare('SELECT google_sub FROM persona WHERE id = ?')
      .get(SEED_IDS.personas.docenteDos) as { google_sub: string | null };
    expect(docenteDos.google_sub).toBeNull();
    const sesionesDocenteDos = db
      .prepare('SELECT COUNT(*) AS total FROM sesion WHERE docente_id = ?')
      .get(SEED_IDS.personas.docenteDos) as { total: number };
    expect(sesionesDocenteDos.total).toBe(0);
  });

  it('distingue indisponibilidad temporal del proveedor de una identidad invalida', async () => {
    const startUnavailable = authService.iniciarIngreso();
    const unavailableOutcome = await authService.completarIngreso({
      code: 'unavailable',
      state: startUnavailable.state,
      cookieState: startUnavailable.state,
    });
    expect(unavailableOutcome).toEqual({
      ok: false,
      kind: 'provider_unavailable',
      reasonCode: 'google_oidc_unavailable',
    });

    const startInvalid = authService.iniciarIngreso();
    const invalidOutcome = await authService.completarIngreso({
      code: 'invalid',
      state: startInvalid.state,
      cookieState: startInvalid.state,
    });
    expect(invalidOutcome).toEqual({
      ok: false,
      kind: 'invalid_identity',
      reasonCode: 'invalid_token',
    });
  });
});
