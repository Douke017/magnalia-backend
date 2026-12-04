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
  SESSION_COOKIE_NAME,
  SESSION_SECURITY_SCHEME_NAME,
} from '../src/common/constants/app.constants.js';
import { openSqliteDatabase } from '../src/database/database.service.js';
import { runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';

interface TestAppContext {
  app: INestApplication;
  databasePath: string;
}

const CONTRACT_FILE_PATH = resolve(process.cwd(), 'contracts/openapi.json');

async function createConfiguredTestApp(
  databasePath: string,
): Promise<TestAppContext> {
  process.env['NODE_ENV'] = 'development';
  process.env['PORT'] = '3000';
  process.env['DATABASE_PATH'] = databasePath;
  process.env['ALLOWED_EMAIL_DOMAIN'] = 'ucb.edu.bo';
  process.env['SESSION_SECRET'] = 'secreto-e2e-ficticio-no-exponer';
  process.env['GOOGLE_CLIENT_ID'] =
    '000000000000-e2e-ficticio.apps.googleusercontent.com';
  process.env['GOOGLE_CLIENT_SECRET'] = 'GOCSPX-e2e-ficticio';
  process.env['GOOGLE_REDIRECT_URI'] =
    'http://localhost:3000/api/auth/google/callback';
  process.env['SESSION_COOKIE_SECURE'] = 'false';
  process.env['SWAGGER_ENABLED'] = 'true';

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

    const setCookies = callbackRes.headers['set-cookie'] as
      | string[]
      | undefined;
    const sessionCookie = setCookies?.find((cookie) =>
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

    const setCookies =
      (callbackRes.headers['set-cookie'] as string[] | undefined) ?? [];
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

    // Dominio institucional no acreditado por Google (hd ausente)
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

    // Dominio acreditado distinto al institucional configurado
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

    // State alterado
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
        designacion: 'Paralelo A',
        materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
        semestre: { periodo: '1-2026' },
      },
      {
        id: SEED_IDS.paralelos.calculoB,
        designacion: 'Paralelo B',
        materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
        semestre: { periodo: '1-2026' },
      },
      {
        id: SEED_IDS.paralelos.algebraA,
        designacion: 'Paralelo A',
        materia: { codigo: 'MAT-102', nombre: 'Álgebra Lineal' },
        semestre: { periodo: '1-2026' },
      },
    ]);

    const detallePropio = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoB}`)
      .expect(200);
    expect(detallePropio.body).toEqual({
      id: SEED_IDS.paralelos.calculoB,
      designacion: 'Paralelo B',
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

    // Reinicio completo de la API sobre la misma base SQLite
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

  it('Escenarios 9 y 10: /api/docs, /api/docs-json y contracts/openapi.json coinciden entre si y con las respuestas vivas de la API', async () => {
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
    ) as Record<string, unknown>;
    expect(openApiRes.body).toEqual(exportedContract);

    const spec = openApiRes.body as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
      components: {
        securitySchemes: Record<string, Record<string, unknown>>;
        schemas: Record<string, { properties: Record<string, unknown> }>;
      };
    };

    const routes = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`),
    );
    expect(routes.sort()).toEqual([
      'GET /api/auth/google',
      'GET /api/auth/google/callback',
      'GET /api/paralelos',
      'GET /api/paralelos/{id}',
      'POST /api/auth/logout',
    ]);

    expect(
      spec.components.securitySchemes[SESSION_SECURITY_SCHEME_NAME],
    ).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
      name: SESSION_COOKIE_NAME,
    });

    const getParalelosOp = spec.paths['/api/paralelos']['get'] as {
      security?: Array<Record<string, unknown>>;
      responses: Record<
        string,
        {
          content?: {
            'application/json'?: {
              example?: Array<{
                designacion: string;
                materia: { codigo: string };
              }>;
            };
          };
        }
      >;
    };
    const getDetalleOp = spec.paths['/api/paralelos/{id}']['get'] as {
      security?: Array<Record<string, unknown>>;
      responses: Record<string, unknown>;
    };
    const postLogoutOp = spec.paths['/api/auth/logout']['post'] as {
      security?: Array<Record<string, unknown>>;
      responses: Record<string, unknown>;
    };
    const getGoogleOp = spec.paths['/api/auth/google']['get'] as {
      security?: Array<Record<string, unknown>>;
      responses: Record<string, unknown>;
    };
    const getCallbackOp = spec.paths['/api/auth/google/callback']['get'] as {
      security?: Array<Record<string, unknown>>;
      responses: Record<string, unknown>;
    };

    expect(getParalelosOp.security).toEqual([
      { [SESSION_SECURITY_SCHEME_NAME]: [] },
    ]);
    expect(getDetalleOp.security).toEqual([
      { [SESSION_SECURITY_SCHEME_NAME]: [] },
    ]);
    expect(postLogoutOp.security).toEqual([
      { [SESSION_SECURITY_SCHEME_NAME]: [] },
    ]);
    expect(getGoogleOp.security).toBeUndefined();
    expect(getCallbackOp.security).toBeUndefined();

    expect(Object.keys(getGoogleOp.responses)).toContain('302');
    expect(Object.keys(getCallbackOp.responses)).toEqual(
      expect.arrayContaining(['302', '401', '403']),
    );
    expect(Object.keys(postLogoutOp.responses)).toEqual(
      expect.arrayContaining(['204', '401']),
    );
    expect(Object.keys(getParalelosOp.responses)).toEqual(
      expect.arrayContaining(['200', '401']),
    );
    expect(Object.keys(getDetalleOp.responses)).toEqual(
      expect.arrayContaining(['200', '400', '401', '404']),
    );

    const exampleList =
      getParalelosOp.responses['200']?.content?.['application/json']?.example ??
      [];
    const mat101Examples = exampleList.filter(
      (item) => item.materia.codigo === 'MAT-101',
    );
    expect(mat101Examples.length).toBeGreaterThanOrEqual(2);
    expect(new Set(mat101Examples.map((item) => item.designacion)).size).toBe(
      mat101Examples.length,
    );

    const paraleloSchemaProps = Object.keys(
      spec.components.schemas['ParaleloResumenDto'].properties,
    ).sort();
    const errorSchemaProps = Object.keys(
      spec.components.schemas['ApiErrorDto'].properties,
    ).sort();

    const agent = request.agent(app.getHttpServer());
    await loginWithControlledProvider(agent, `test:${SEED_EMAILS.docenteUno}`);

    const listRes = await agent.get('/api/paralelos').expect(200);
    expect(
      Object.keys(listRes.body[0] as Record<string, unknown>).sort(),
    ).toEqual(paraleloSchemaProps);

    const detailRes = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoA}`)
      .expect(200);
    expect(
      Object.keys(detailRes.body as Record<string, unknown>).sort(),
    ).toEqual(paraleloSchemaProps);

    const badUuidRes = await agent.get('/api/paralelos/invalido').expect(400);
    expect(
      Object.keys(badUuidRes.body as Record<string, unknown>).sort(),
    ).toEqual(errorSchemaProps);

    const foreignRes = await agent
      .get(`/api/paralelos/${SEED_IDS.paralelos.calculoC}`)
      .expect(404);
    expect(
      Object.keys(foreignRes.body as Record<string, unknown>).sort(),
    ).toEqual(errorSchemaProps);

    await agent.post('/api/auth/logout').expect(204);
    const afterLogoutRes = await agent.get('/api/paralelos').expect(401);
    expect(
      Object.keys(afterLogoutRes.body as Record<string, unknown>).sort(),
    ).toEqual(errorSchemaProps);
  });

  it('Escenario operativo 4: un fallo de identidad se registra con la operacion afectada y sin exponer valores de identidad, codigos ni tokens', async () => {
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
      await loginWithControlledProvider(agent, fakeCode);
      await loginWithControlledProvider(agent, `test-unverified:${fakeEmail}`);

      await request(app.getHttpServer())
        .get('/api/paralelos')
        .set('Cookie', `${SESSION_COOKIE_NAME}=${fakeCookie}`)
        .expect(401);

      const joined = capturedLogs.join('\n');
      expect(joined).toContain('GET /api/auth/google/callback');
      expect(joined).toContain('identidad_rechazada');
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
