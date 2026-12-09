import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApplication } from '../src/bootstrap.js';
import {
  HTTP_ERROR_MESSAGES,
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_SECURITY_SCHEME_NAME,
} from '../src/common/constants/app.constants.js';
import { openSqliteDatabase } from '../src/database/database.service.js';
import {
  LEGACY_002_UPPER_IDS,
  populateLegacy002Fixture,
} from './fixtures/legacy-002.fixture.js';
import { migration001OfertaAcademicaYSesiones } from '../src/database/migrations/001_oferta_academica_y_sesiones.js';
import { REGISTERED_MIGRATIONS, runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

interface TestAppContext {
  app: INestApplication;
  databasePath: string;
}

const CONTRACT_FILE_PATH = resolve(process.cwd(), 'contracts/openapi.json');

function normalizeSetCookieHeader(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string');
  }
  if (typeof raw === 'string') {
    return [raw];
  }
  return [];
}

async function createConfiguredTestApp(
  databasePath: string,
  overrides: Partial<Record<string, string>> = {},
): Promise<TestAppContext> {
  process.env['NODE_ENV'] = overrides['NODE_ENV'] ?? 'development';
  process.env['PORT'] = overrides['PORT'] ?? '3000';
  process.env['DATABASE_PATH'] = databasePath;
  process.env['ALLOWED_EMAIL_DOMAIN'] = 'ucb.edu.bo';
  process.env['SESSION_SECRET'] = 'secreto-e2e-ficticio-no-exponer';
  process.env['GOOGLE_CLIENT_ID'] =
    '000000000000-e2e-ficticio.apps.googleusercontent.com';
  process.env['GOOGLE_CLIENT_SECRET'] = 'GOCSPX-e2e-ficticio';
  process.env['GOOGLE_REDIRECT_URI'] =
    overrides['GOOGLE_REDIRECT_URI'] ??
    'http://localhost:3000/api/auth/google/callback';
  process.env['SESSION_COOKIE_SECURE'] =
    overrides['SESSION_COOKIE_SECURE'] ?? 'false';
  process.env['SWAGGER_ENABLED'] = overrides['SWAGGER_ENABLED'] ?? 'true';
  process.env['S3_ENDPOINT'] = 'http://localhost:9000';
  process.env['S3_BUCKET'] = 'magnalia-privado';
  process.env['S3_ACCESS_KEY_ID'] = 'minio-test';
  process.env['S3_SECRET_ACCESS_KEY'] = 'minio-test';

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(IDENTITY_PROVIDER_PORT)
    .useClass(ControlledIdentityProvider)
    .compile();

  const app = moduleFixture.createNestApplication({ logger: false });
  configureApplication(app);
  await app.init();

  return { app, databasePath };
}

async function loginWithControlledProvider(
  agent: ReturnType<typeof request.agent>,
  code: string,
): Promise<request.Response> {
  const startRes = await agent.get('/api/auth/google').expect(302);
  const location = startRes.headers['location'] as string;
  const parsedUrl = new URL(location, 'http://localhost');
  const state = parsedUrl.searchParams.get('state');
  expect(state).toBeTruthy();

  return agent
    .get('/api/auth/google/callback')
    .query({ code, state: state! });
}

describe('Plataforma docente · Escenarios HTTP y contrato OpenAPI (e2e)', () => {
  let tempDir: string;
  let databasePath: string;
  let app: INestApplication;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-e2e-'));
    databasePath = join(tempDir, 'plataforma-e2e.sqlite');

    const db = openSqliteDatabase(databasePath);
    try {
      runMigrations(db);
      seedDemoData(db);
    } finally {
      db.close();
    }

    const ctx = await createConfiguredTestApp(databasePath);
    app = ctx.app;
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('Escenario 1 y 6: docente autorizado inicia sesion, consulta paralelos, cierra sesion y la cookie revocada devuelve 401', async () => {
    await request(app.getHttpServer())
      .get('/mock-idp/authorize')
      .expect(404);

    await request(app.getHttpServer())
      .get('/api/paralelos')
      .expect(401)
      .expect({
        statusCode: 401,
        message: HTTP_ERROR_MESSAGES.SESION_REQUERIDA,
      });

    await request(app.getHttpServer())
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoA}`)
      .expect(401);

    await request(app.getHttpServer()).post('/api/auth/logout').expect(401);

    const agent = request.agent(app.getHttpServer());
    const callbackRes = await loginWithControlledProvider(
      agent,
      `test:${SEED_EMAILS.docenteUno}`,
    );

    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers['location']).toBe('/paralelos');

    const setCookies = normalizeSetCookieHeader(
      callbackRes.headers['set-cookie'],
    );
    const sessionCookie = setCookies.find((cookie) =>
      cookie.startsWith(`${SESSION_COOKIE_NAME}=`),
    );
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Lax');

    const rawSessionCookiePair = sessionCookie!.split(';')[0]!;

    const listaRes = await agent.get('/api/paralelos').expect(200);
    expect(listaRes.headers['cache-control']).toContain('no-store');
    expect(listaRes.body).toHaveLength(3);

    await agent.post('/api/auth/logout').expect(204);

    await request(app.getHttpServer())
      .get('/api/paralelos')
      .set('Cookie', rawSessionCookiePair)
      .expect(401)
      .expect({
        statusCode: 401,
        message: HTTP_ERROR_MESSAGES.SESION_REQUERIDA,
      });
  });

  it('P1 regresion: tras migrar una base 001 con UUIDs en mayusculas a 002, cada paralelo devuelto por la lista abre correctamente con 200', async () => {
    await app.close();

    const migratedDbPath = join(tempDir, 'migrated-upper.sqlite');
    const upperDocenteId = '1111AAAA-1111-4111-8111-111111111111';
    const upperMateriaId = '5555BBBB-5555-4555-8555-555555555551';
    const upperSemestreId = '6666CCCC-6666-4666-8666-666666666661';
    const upperParaleloA = 'AAAA1111-AAAA-4111-8111-111111111111';
    const upperParaleloB = 'BBBB2222-BBBB-4222-8222-222222222222';

    const db = openSqliteDatabase(migratedDbPath);
    try {
      runMigrations(db, [migration001OfertaAcademicaYSesiones]);
      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
      ).run(
        upperDocenteId,
        'migrado.upper@ucb.edu.bo',
        'Docente Migrado',
        '2026-02-01T08:00:00.000Z',
      );
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        upperMateriaId,
        'MAT-101',
        'Cálculo I',
      );
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        upperSemestreId,
        '1-2026',
      );
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        upperParaleloA,
        upperMateriaId,
        upperSemestreId,
        upperDocenteId,
        'Paralelo A',
      );
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        upperParaleloB,
        upperMateriaId,
        upperSemestreId,
        upperDocenteId,
        'Paralelo B',
      );

      // Aplicar migraciones evolutivas sobre la base anterior 001
      const allVersions = REGISTERED_MIGRATIONS.map((m) => m.version);
      const upgradeResult = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgradeResult.applied).toEqual(allVersions.slice(1));
      expect(runMigrations(db, REGISTERED_MIGRATIONS)).toEqual({
        applied: [],
        skipped: allVersions,
      });
    } finally {
      db.close();
    }

    const migratedCtx = await createConfiguredTestApp(migratedDbPath);
    app = migratedCtx.app;

    const agent = request.agent(app.getHttpServer());
    const loginRes = await loginWithControlledProvider(
      agent,
      'test:migrado.upper@ucb.edu.bo',
    );
    expect(loginRes.status).toBe(302);

    const listRes = await agent.get('/api/paralelos').expect(200);
    const paralelos = listRes.body as Array<{
      id: string;
      designacion: string;
      materia: { codigo: string; nombre: string };
      semestre: { periodo: string };
    }>;
    expect(paralelos).toHaveLength(2);

    for (const paralelo of paralelos) {
      expect(paralelo.id).toBe(paralelo.id.toLowerCase());

      const detailRes = await agent
        .get(`/api/paralelos/${paralelo.id}`)
        .expect(200);
      expect(detailRes.body).toEqual(paralelo);

      const upperUrlRes = await agent
        .get(`/api/paralelos/${paralelo.id.toUpperCase()}`)
        .expect(200);
      expect(upperUrlRes.body).toEqual(paralelo);
    }
  });

  it('P1 regresion (desde 002 anterior): migra una base 002 real con UUIDs en mayusculas a 003, abre cada paralelo por HTTP y repite migracion idempotente', async () => {
    await app.close();

    const legacy002DbPath = join(tempDir, 'legacy-002-upper.sqlite');
    const db = openSqliteDatabase(legacy002DbPath);
    try {
      populateLegacy002Fixture(db);

      const allVersions = REGISTERED_MIGRATIONS.map((m) => m.version);
      const upgradeResult = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgradeResult).toEqual({
        applied: allVersions.slice(2),
        skipped: ['001', '002'],
      });

      expect(db.pragma('foreign_key_check')).toEqual([]);

      // Segundo arranque del migrador debe ser completamente idempotente
      const secondRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(secondRun).toEqual({
        applied: [],
        skipped: allVersions,
      });
    } finally {
      db.close();
    }

    const upgradedCtx = await createConfiguredTestApp(legacy002DbPath);
    app = upgradedCtx.app;

    const agent = request.agent(app.getHttpServer());
    const loginRes = await loginWithControlledProvider(
      agent,
      `test:${LEGACY_002_UPPER_IDS.docenteEmail}`,
    );
    expect(loginRes.status).toBe(302);

    const listRes = await agent.get('/api/paralelos').expect(200);
    const paralelos = listRes.body as Array<{
      id: string;
      designacion: string;
      materia: { codigo: string; nombre: string };
      semestre: { periodo: string };
    }>;
    expect(paralelos).toHaveLength(2);

    for (const paralelo of paralelos) {
      expect(paralelo.id).toBe(paralelo.id.toLowerCase());

      const detailRes = await agent
        .get(`/api/paralelos/${paralelo.id}`)
        .expect(200);
      expect(detailRes.body).toEqual(paralelo);
    }
  });

  it('P2 regresion: presentar un google_sub ya vinculado para otro docente devuelve 401 (no 500) y conserva la sesion anterior', async () => {
    const sharedSub = 'google-sub-duplicado-e2e';
    const agent = request.agent(app.getHttpServer());

    const login1 = await loginWithControlledProvider(
      agent,
      `test-sub:${SEED_EMAILS.docenteUno}|${sharedSub}`,
    );
    expect(login1.status).toBe(302);

    const conflictRes = await loginWithControlledProvider(
      agent,
      `test-sub:${SEED_EMAILS.docenteDos}|${sharedSub}`,
    );
    expect(conflictRes.status).toBe(401);
    expect(conflictRes.body).toEqual({
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.IDENTIDAD_INVALIDA,
    });

    // La sesion previa del docente 1 sigue activa y consultando sus 3 paralelos
    const stillValid = await agent.get('/api/paralelos').expect(200);
    expect(stillValid.body).toHaveLength(3);
  });

  it('emite el atributo Secure en la cookie temporal de estado y en sesion_docente cuando opera en piloto HTTPS/produccion', async () => {
    await app.close();
    const secureCtx = await createConfiguredTestApp(databasePath, {
      NODE_ENV: 'production',
      GOOGLE_REDIRECT_URI: 'https://piloto.ucb.edu.bo/api/auth/google/callback',
      SESSION_COOKIE_SECURE: 'true',
      SWAGGER_ENABLED: 'false',
    });
    app = secureCtx.app;

    const startRes = await request(app.getHttpServer())
      .get('/api/auth/google')
      .expect(302);
    const startCookies = normalizeSetCookieHeader(
      startRes.headers['set-cookie'],
    );
    const oauthCookie = startCookies.find((c) =>
      c.startsWith(`${OAUTH_STATE_COOKIE_NAME}=`),
    );
    expect(oauthCookie).toBeDefined();
    expect(oauthCookie).toContain('HttpOnly');
    expect(oauthCookie).toContain('SameSite=Lax');
    expect(oauthCookie).toContain('Secure');

    const location = startRes.headers['location'] as string;
    const state = new URL(location, 'http://localhost').searchParams.get(
      'state',
    )!;
    const rawOauthCookiePair = oauthCookie!.split(';')[0]!;

    const callbackRes = await request(app.getHttpServer())
      .get('/api/auth/google/callback')
      .set('Cookie', rawOauthCookiePair)
      .query({ code: `test:${SEED_EMAILS.docenteUno}`, state })
      .expect(302);

    const callbackCookies = normalizeSetCookieHeader(
      callbackRes.headers['set-cookie'],
    );
    const sessionCookie = callbackCookies.find(
      (c) =>
        c.startsWith(`${SESSION_COOKIE_NAME}=`) &&
        !c.startsWith(`${SESSION_COOKIE_NAME}=;`),
    );
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Lax');
    expect(sessionCookie).toContain('Secure');
  });

  it('Escenario 2: cuenta institucional valida sin autorizacion docente recibe 403 y no obtiene sesion', async () => {
    const agent = request.agent(app.getHttpServer());
    const callbackRes = await loginWithControlledProvider(
      agent,
      `test:${SEED_EMAILS.estudianteSinAcceso}`,
    );

    expect(callbackRes.status).toBe(403);
    expect(callbackRes.body).toEqual({
      statusCode: 403,
      message: HTTP_ERROR_MESSAGES.ACCESO_DOCENTE_DENEGADO,
    });

    const setCookies = normalizeSetCookieHeader(
      callbackRes.headers['set-cookie'],
    );
    expect(
      setCookies.some(
        (c) =>
          c.startsWith(`${SESSION_COOKIE_NAME}=`) &&
          !c.includes(`${SESSION_COOKIE_NAME}=;`),
      ),
    ).toBe(false);

    await agent.get('/api/paralelos').expect(401);
  });

  it('Escenario 3: identidad invalida devuelve 401; dominio externo, ausente o distinto de hd devuelve 403 sin crear sesion', async () => {
    const agentInvalido = request.agent(app.getHttpServer());
    const invalidRes = await loginWithControlledProvider(
      agentInvalido,
      'test:invalid',
    );
    expect(invalidRes.status).toBe(401);
    expect(invalidRes.body).toEqual({
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.IDENTIDAD_INVALIDA,
    });
    await agentInvalido.get('/api/paralelos').expect(401);

    const agentExterno = request.agent(app.getHttpServer());
    const externalRes = await loginWithControlledProvider(
      agentExterno,
      'test:docente.externo@gmail.com',
    );
    expect(externalRes.status).toBe(403);
    expect(externalRes.body).toEqual({
      statusCode: 403,
      message: HTTP_ERROR_MESSAGES.DOMINIO_NO_ADMITIDO,
    });
    await agentExterno.get('/api/paralelos').expect(401);

    const agentSinHd = request.agent(app.getHttpServer());
    const missingHdRes = await loginWithControlledProvider(
      agentSinHd,
      `test-no-hd:${SEED_EMAILS.docenteUno}`,
    );
    expect(missingHdRes.status).toBe(403);
    expect(missingHdRes.body).toEqual({
      statusCode: 403,
      message: HTTP_ERROR_MESSAGES.DOMINIO_NO_ADMITIDO,
    });
    await agentSinHd.get('/api/paralelos').expect(401);

    const agentHdDistinto = request.agent(app.getHttpServer());
    const wrongHdRes = await loginWithControlledProvider(
      agentHdDistinto,
      `test-wrong-hd:${SEED_EMAILS.docenteUno}`,
    );
    expect(wrongHdRes.status).toBe(403);
    expect(wrongHdRes.body).toEqual({
      statusCode: 403,
      message: HTTP_ERROR_MESSAGES.DOMINIO_NO_ADMITIDO,
    });
    await agentHdDistinto.get('/api/paralelos').expect(401);

    await request(app.getHttpServer())
      .get('/api/auth/google/callback')
      .query({ code: `test:${SEED_EMAILS.docenteUno}`, state: 'estado-falso' })
      .expect(401);
  });

  it('Escenario 4 y 5: dos paralelos de Calculo I + Algebra Lineal, confidencialidad de paralelo ajeno, UUID mal formado y persistencia tras reinicio', async () => {
    const agent = request.agent(app.getHttpServer());
    await loginWithControlledProvider(agent, `test:${SEED_EMAILS.docenteUno}`);

    const listaRes = await agent.get('/api/paralelos').expect(200);
    expect(listaRes.body).toEqual([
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

    const detallePropio = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoB}`)
      .expect(200);
    expect(detallePropio.body).toEqual({
      id: SEED_IDS.paralelos.calculoB,
      designacion: 'Paralelo 2',
      materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
      semestre: { periodo: '1-2026' },
    });

    const malFormado = await agent
      .get('/api/paralelos/no-es-un-uuid')
      .expect(400);
    expect(malFormado.body).toEqual({
      statusCode: 400,
      message: HTTP_ERROR_MESSAGES.UUID_INVALIDO,
    });

    const ajeno = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoC}`)
      .expect(404);
    const inexistente = await agent
      .get('/api/paralelos/99999999-9999-4999-8999-999999999999')
      .expect(404);
    expect(ajeno.body).toEqual(inexistente.body);
    expect(ajeno.body).toEqual({
      statusCode: 404,
      message: HTTP_ERROR_MESSAGES.PARALELO_NO_ENCONTRADO,
    });

    await app.close();
    const restarted = await createConfiguredTestApp(databasePath);
    app = restarted.app;

    const agentTrasReinicio = request.agent(app.getHttpServer());
    await loginWithControlledProvider(
      agentTrasReinicio,
      `test:${SEED_EMAILS.docenteUno}`,
    );
    const listaTrasReinicio = await agentTrasReinicio
      .get('/api/paralelos')
      .expect(200);
    expect(listaTrasReinicio.body).toEqual(listaRes.body);
  });

  it('Escenario 7: docente autorizado sin asignaciones recibe 200 con lista vacia', async () => {
    const agent = request.agent(app.getHttpServer());
    const loginRes = await loginWithControlledProvider(
      agent,
      `test:${SEED_EMAILS.docenteSinAsignaciones}`,
    );
    expect(loginRes.status).toBe(302);

    const res = await agent.get('/api/paralelos').expect(200);
    expect(res.body).toEqual([]);
  });

  it('Escenarios 9 y 10: /api/docs, /api/docs-json y contracts/openapi.json validan tipos anidados, 204 sin cuerpo y detectan falta de esquema en 404', async () => {
    const swaggerHtmlRes = await request(app.getHttpServer())
      .get('/api/docs')
      .redirects(1)
      .expect(200);
    expect(swaggerHtmlRes.text).toContain('Swagger UI');

    const openApiRes = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);

    expect(existsSync(CONTRACT_FILE_PATH)).toBe(true);
    const exportedContract = JSON.parse(
      readFileSync(CONTRACT_FILE_PATH, 'utf8'),
    ) as OpenApiDocumentSpec;
    expect(openApiRes.body).toEqual(exportedContract);

    const routes = Object.entries(exportedContract.paths).flatMap(
      ([path, methods]) =>
        Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`),
    );
    expect(routes).toEqual(
      expect.arrayContaining([
        'GET /api/auth/google',
        'GET /api/auth/google/callback',
        'GET /api/paralelos',
        'GET /api/paralelos/{id}',
        'POST /api/auth/logout',
      ]),
    );

    expect(
      exportedContract.components.securitySchemes[SESSION_SECURITY_SCHEME_NAME],
    ).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
      name: SESSION_COOKIE_NAME,
    });

    expect(exportedContract.paths['/api/paralelos']['get'].security).toEqual([
      { [SESSION_SECURITY_SCHEME_NAME]: [] },
    ]);
    expect(
      exportedContract.paths['/api/paralelos/{id}']['get'].security,
    ).toEqual([{ [SESSION_SECURITY_SCHEME_NAME]: [] }]);
    expect(exportedContract.paths['/api/auth/logout']['post'].security).toEqual(
      [{ [SESSION_SECURITY_SCHEME_NAME]: [] }],
    );
    expect(
      exportedContract.paths['/api/auth/google']['get'].security,
    ).toBeUndefined();
    expect(
      exportedContract.paths['/api/auth/google/callback']['get'].security,
    ).toBeUndefined();

    const agent = request.agent(app.getHttpServer());
    const startRes = await agent.get('/api/auth/google').expect(302);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/auth/google',
        statusCode: 302,
        body: undefined,
        headers: startRes.headers,
        expectBody: 'empty',
      }),
    ).toEqual([]);

    const state = new URL(
      startRes.headers['location'] as string,
      'http://localhost',
    ).searchParams.get('state')!;
    const cbRes = await agent
      .get('/api/auth/google/callback')
      .query({ code: `test:${SEED_EMAILS.docenteUno}`, state })
      .expect(302);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/auth/google/callback',
        statusCode: 302,
        body: undefined,
        headers: cbRes.headers,
        expectBody: 'empty',
      }),
    ).toEqual([]);

    const listRes = await agent.get('/api/paralelos').expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/paralelos',
        statusCode: 200,
        body: listRes.body,
        expectBody: 'json',
      }),
    ).toEqual([]);

    const detailRes = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoA}`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/paralelos/{id}',
        statusCode: 200,
        body: detailRes.body,
        expectBody: 'json',
      }),
    ).toEqual([]);

    const badUuidRes = await agent.get('/api/paralelos/invalido').expect(400);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/paralelos/{id}',
        statusCode: 400,
        body: badUuidRes.body,
        expectBody: 'json',
      }),
    ).toEqual([]);

    const foreignRes = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoC}`)
      .expect(404);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/paralelos/{id}',
        statusCode: 404,
        body: foreignRes.body,
        expectBody: 'json',
      }),
    ).toEqual([]);

    const logoutRes = await agent.post('/api/auth/logout').expect(204);
    expect(logoutRes.text).toBe('');
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'post',
        routePath: '/api/auth/logout',
        statusCode: 204,
        body: logoutRes.body,
        rawText: logoutRes.text,
        headers: logoutRes.headers,
        expectBody: 'empty',
      }),
    ).toEqual([]);

    const afterLogoutRes = await agent.get('/api/paralelos').expect(401);
    expect(
      validateResponseAgainstOpenApi({
        doc: exportedContract,
        method: 'get',
        routePath: '/api/paralelos',
        statusCode: 401,
        body: afterLogoutRes.body,
        expectBody: 'json',
      }),
    ).toEqual([]);

    // Comprobacion negativa 1: cambiar materia.codigo a number falla en lista y detalle
    const corruptedTypeContract = structuredClone(exportedContract);
    corruptedTypeContract.components.schemas['MateriaResumenDto'].properties![
      'codigo'
    ].type = 'number';

    const listErrors = validateResponseAgainstOpenApi({
      doc: corruptedTypeContract,
      method: 'get',
      routePath: '/api/paralelos',
      statusCode: 200,
      body: listRes.body,
      expectBody: 'json',
    });
    expect(listErrors.length).toBeGreaterThan(0);
    expect(listErrors[0]).toContain('materia.codigo');

    const detailErrors = validateResponseAgainstOpenApi({
      doc: corruptedTypeContract,
      method: 'get',
      routePath: '/api/paralelos/{id}',
      statusCode: 200,
      body: detailRes.body,
      expectBody: 'json',
    });
    expect(detailErrors.length).toBeGreaterThan(0);
    expect(detailErrors[0]).toContain('materia.codigo');

    // Comprobacion negativa 2: eliminar el esquema del 404 en el contrato debe fallar la validacion
    const missing404SchemaContract = structuredClone(exportedContract);
    delete missing404SchemaContract.paths['/api/paralelos/{id}']['get']
      .responses['404'].content;

    const missing404Errors = validateResponseAgainstOpenApi({
      doc: missing404SchemaContract,
      method: 'get',
      routePath: '/api/paralelos/{id}',
      statusCode: 404,
      body: foreignRes.body,
      expectBody: 'json',
    });
    expect(missing404Errors.length).toBeGreaterThan(0);
    expect(missing404Errors[0]).toContain('falta esquema application/json');
  });

  it('Escenario operativo 4: cada rechazo emite exactamente un evento seguro sin PII y distingue indisponibilidad del proveedor', async () => {
    const capturedLogs: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        capturedLogs.push(chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        capturedLogs.push(chunk.toString());
        return true;
      });

    try {
      const fakeCode = 'invalid-CODIGO-FICTICIO-SECRETO-777';
      const fakeCookie = 'COOKIE_FICTICIA_SECRETA_888';
      const fakeEmail = 'victima.ficticia.999@ucb.edu.bo';

      const agent = request.agent(app.getHttpServer());

      capturedLogs.length = 0;
      await loginWithControlledProvider(agent, fakeCode);
      const invalidWarnLines = capturedLogs.filter((line) =>
        line.includes('"evento":"identidad_rechazada"'),
      );
      expect(invalidWarnLines).toHaveLength(1);

      capturedLogs.length = 0;
      await loginWithControlledProvider(agent, 'test:unavailable');
      const unavailableWarnLines = capturedLogs.filter((line) =>
        line.includes('"evento":"proveedor_no_disponible"'),
      );
      expect(unavailableWarnLines).toHaveLength(1);

      await loginWithControlledProvider(agent, `test-unverified:${fakeEmail}`);

      await request(app.getHttpServer())
        .get('/api/paralelos')
        .set('Cookie', `${SESSION_COOKIE_NAME}=${fakeCookie}`)
        .expect(401);

      const joined = capturedLogs.join('\n');
      expect(joined).toContain('GET /api/auth/google/callback');
      expect(joined).not.toContain(fakeCode);
      expect(joined).not.toContain(fakeCookie);
      expect(joined).not.toContain(fakeEmail);
      expect(joined).not.toContain('secreto-e2e-ficticio-no-exponer');
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });
});
