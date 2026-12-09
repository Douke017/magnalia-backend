import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApplication } from '../src/bootstrap.js';
import { createOpenApiDocument } from '../src/openapi/openapi-document.js';
import {
  DatabaseService,
  openSqliteDatabase,
} from '../src/database/database.service.js';
import { runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import {
  NOMINA_PARSER_PORT,
  type INominaFileParser,
} from '../src/modules/paralelos/application/ports/base-academica.port.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';
import { buildXlsxBuffer, buildZipBuffer } from './helpers/xlsx-fixture.js';

const CANDIDATE_020_PATH = resolve(
  process.cwd(),
  '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
);

async function createConfiguredTestApp(
  databasePath: string,
): Promise<INestApplication> {
  process.env['NODE_ENV'] = 'development';
  process.env['PORT'] = '3000';
  process.env['DATABASE_PATH'] = databasePath;
  process.env['ALLOWED_EMAIL_DOMAIN'] = 'ucb.edu.bo';
  process.env['SESSION_SECRET'] = 'secreto-e2e-base-academica';
  process.env['GOOGLE_CLIENT_ID'] =
    '000000000000-e2e-ficticio.apps.googleusercontent.com';
  process.env['GOOGLE_CLIENT_SECRET'] = 'GOCSPX-e2e-ficticio';
  process.env['GOOGLE_REDIRECT_URI'] =
    'http://localhost:3000/api/auth/google/callback';
  process.env['SESSION_COOKIE_SECURE'] = 'false';
  process.env['SWAGGER_ENABLED'] = 'true';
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
  return app;
}

async function loginAs(
  agent: ReturnType<typeof request.agent>,
  code: string,
): Promise<void> {
  const startRes = await agent.get('/api/auth/google').expect(302);
  const location = startRes.headers['location'] as string;
  const state = new URL(location, 'http://localhost').searchParams.get('state');
  expect(state).toBeTruthy();
  await agent
    .get('/api/auth/google/callback')
    .query({ code, state: state! })
    .expect(302);
}

describe('Fase 1 · Tramo 1: Base academica y nomina CSV/XLSX (HU-E1-02 a HU-E1-04) (e2e)', () => {
  let tempDir: string;
  let databasePath: string;
  let app: INestApplication;
  let candidateDoc: OpenApiDocumentSpec;

  beforeAll(() => {
    candidateDoc = JSON.parse(
      readFileSync(CANDIDATE_020_PATH, 'utf8'),
    ) as OpenApiDocumentSpec;
  });

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'magnalia-fase1-t1-'));
    databasePath = join(tempDir, 'plataforma-t1.sqlite');

    const db = openSqliteDatabase(databasePath);
    try {
      runMigrations(db);
      seedDemoData(db);
      // Agregar un semestre de otro ano para comprobar orden cronologico correcto (1-2026 > 2-2025)
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        '66666666-6666-4666-8666-666666666600',
        '2-2025',
      );
      // Persona compatible SIN_ACCESO con CI previo que debe preservarse al importar nomina
      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, ?, 'SIN_ACCESO', NULL, ?)`,
      ).run(
        '44444444-4444-4444-8444-444444444499',
        'sofia.vargas@ucb.edu.bo',
        'Sofía Vargas',
        '8877665',
        '2026-01-10T08:00:00.000Z',
      );
    } finally {
      db.close();
    }

    app = await createConfiguredTestApp(databasePath);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('conserva ApiErrorDto en rutas 0.1.0 y exige ErrorFase1 con codigo estable en rutas Fase 1', async () => {
    const legacy401 = await request(app.getHttpServer())
      .get('/api/paralelos')
      .expect(401);
    expect(legacy401.body).toEqual({
      statusCode: 401,
      message: 'Autenticacion docente requerida.',
    });
    expect('codigo' in (legacy401.body as Record<string, unknown>)).toBe(false);

    const fase1Semestres401 = await request(app.getHttpServer())
      .get('/api/semestres')
      .expect(401);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/semestres',
        statusCode: 401,
        body: fase1Semestres401.body,
      }),
    ).toEqual([]);
    expect((fase1Semestres401.body as { codigo: string }).codigo).toBe(
      'SESION_REQUERIDA',
    );
    expect(String(fase1Semestres401.headers['cache-control'])).toContain(
      'no-store',
    );
  });

  it('HU-E1-02: lista semestres con vigente y orden cronologico, valida formatos UCB en alta de paralelo y rechaza conflictos ajenos sin datos de terceros', async () => {
    const publishedDoc = createOpenApiDocument(app) as unknown as OpenApiDocumentSpec;
    const docente1 = request.agent(app.getHttpServer());
    const docente2 = request.agent(app.getHttpServer());
    await loginAs(docente1, `test:${SEED_EMAILS.docenteUno}`);
    await loginAs(docente2, `test:${SEED_EMAILS.docenteDos}`);

    const semRes = await docente1.get('/api/semestres').expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedDoc,
        method: 'get',
        routePath: '/api/semestres',
        statusCode: 200,
        body: semRes.body,
      }),
    ).toEqual([]);
    expect(semRes.body).toEqual([
      { id: SEED_IDS.semestres.actual, periodo: '1-2026', vigente: true },
      {
        id: '66666666-6666-4666-8666-666666666600',
        periodo: '2-2025',
        vigente: false,
      },
    ]);

    // Crear materia nueva y paralelo nuevo con formato UCB valido
    const createRes = await docente1
      .post('/api/paralelos')
      .send({
        materia: { codigo: '  fis-101 ', nombre: 'Física   II' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: '  Paralelo   4 ',
      })
      .expect(201);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos',
        statusCode: 201,
        body: createRes.body,
      }),
    ).toEqual([]);
    const createdId = (createRes.body as { id: string }).id;
    expect(createRes.body).toMatchObject({
      designacion: 'Paralelo 4',
      materia: { codigo: 'FIS-101', nombre: 'Física II' },
      semestre: { periodo: '1-2026' },
    });

    // Repeticion propia con distinta capitalizacion y espacios -> mismo UUID, sin duplicar
    const replayRes = await docente1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'FIS-101', nombre: 'física ii' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'paralelo 4',
      })
      .expect(201);
    expect((replayRes.body as { id: string }).id).toBe(createdId);

    // Reabrir detalle como titular y bloquear a otro docente
    await docente1.get(`/api/paralelos/${createdId}`).expect(200);
    await docente2.get(`/api/paralelos/${createdId}`).expect(404);

    // Otro docente intenta apropiarse de la misma tupla -> 409 CONFLICTO_ACADEMICO sin PII
    const conflictAjeno = await docente2
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'fis-101', nombre: 'Física II' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 4',
      })
      .expect(409);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos',
        statusCode: 409,
        body: conflictAjeno.body,
      }),
    ).toEqual([]);
    expect((conflictAjeno.body as { codigo: string }).codigo).toBe(
      'CONFLICTO_ACADEMICO',
    );
    expect(JSON.stringify(conflictAjeno.body)).not.toContain(
      SEED_EMAILS.docenteUno,
    );

    // Codigo existente con nombre incompatible -> 409 CONFLICTO_ACADEMICO y conserva original
    const conflictMateria = await docente1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'mat-101', nombre: 'Química Orgánica' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 5',
      })
      .expect(409);
    expect((conflictMateria.body as { codigo: string }).codigo).toBe(
      'CONFLICTO_ACADEMICO',
    );

    // Semestre inexistente -> 404 RECURSO_NO_ENCONTRADO
    const sem404 = await docente1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
        semestreId: '99999999-9999-4999-8999-999999999999',
        designacion: 'Paralelo 6',
      })
      .expect(404);
    expect((sem404.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );

    // Nombres validos con palabra CIVIL en mayusculas o capitalizada deben aceptarse (no es numeral romano)
    const civilUpper = await docente1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'CIV-101', nombre: 'Ingeniería CIVIL' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 1',
      })
      .expect(201);
    expect(civilUpper.body.materia.nombre).toBe('Ingeniería CIVIL');

    // Rechazos 400 por formatos fuera de regla UCB (incluye romano > V en minusculas)
    for (const badPayload of [
      {
        materia: { codigo: 'MAT101', nombre: 'Cálculo I' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo 2' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo VI' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo vi' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo II' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo A',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo II' },
        semestreId: SEED_IDS.semestres.actual,
        designacion: 'Paralelo 8',
      },
      {
        semestreId: 'no-uuid',
        designacion: 'A',
      },
    ]) {
      const badRes = await docente1
        .post('/api/paralelos')
        .send(badPayload)
        .expect(400);
      expect((badRes.body as { codigo: string }).codigo).toBe(
        'SOLICITUD_INVALIDA',
      );
    }
  });

  it('HU-E1-03: crea hasta 4 elementos, rechaza el 5to con 409, y permite DELETE solo sin examenes vinculados', async () => {
    const publishedDoc = createOpenApiDocument(app) as unknown as OpenApiDocumentSpec;
    const docente1 = request.agent(app.getHttpServer());
    const docente2 = request.agent(app.getHttpServer());
    await loginAs(docente1, `test:${SEED_EMAILS.docenteUno}`);
    await loginAs(docente2, `test:${SEED_EMAILS.docenteDos}`);

    const paraleloId = SEED_IDS.paralelos.calculoA;

    const created = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: '  Límites   y Continuidad ' })
      .expect(201);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/elementos',
        statusCode: 201,
        body: created.body,
      }),
    ).toEqual([]);
    const elemId = (created.body as { id: string }).id;
    expect((created.body as { nombre: string }).nombre).toBe(
      'Límites y Continuidad',
    );

    // Replay normalizado devuelve el mismo UUID
    const replay = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: 'límites y continuidad' })
      .expect(201);
    expect((replay.body as { id: string }).id).toBe(elemId);

    // 81 simbolos matematicos fuera del BMP (162 unidades UTF-16, 81 code points <= 160) deben aceptarse
    const mathUnicodeName = '𝑥'.repeat(81);
    const unicodeElem = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: mathUnicodeName })
      .expect(201);
    const elem2Id = (unicodeElem.body as { id: string }).id;
    expect((unicodeElem.body as { nombre: string }).nombre).toBe(
      mathUnicodeName,
    );

    const elem3 = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: 'Derivadas' })
      .expect(201);
    const elem4 = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: 'Integrales' })
      .expect(201);

    // Replay de un elemento existente cuando ya hay 4 sigue devolviendo 201 idempotente
    const replayAtMax = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: 'derivadas' })
      .expect(201);
    expect((replayAtMax.body as { id: string }).id).toBe(
      (elem3.body as { id: string }).id,
    );

    // 5to elemento distinto -> 409 CONFLICTO_ACADEMICO
    const fifthElem = await docente1
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: 'Series' })
      .expect(409);
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/elementos',
        statusCode: 409,
        body: fifthElem.body,
      }),
    ).toEqual([]);
    expect((fifthElem.body as { codigo: string }).codigo).toBe(
      'CONFLICTO_ACADEMICO',
    );

    // DELETE de elemento ajeno o inexistente -> mismo 404 RECURSO_NO_ENCONTRADO
    const deleteAjeno = await docente2
      .delete(`/api/paralelos/${paraleloId}/elementos/${elemId}`)
      .expect(404);
    const deleteMissing = await docente1
      .delete(
        `/api/paralelos/${paraleloId}/elementos/99999999-9999-4999-8999-999999999999`,
      )
      .expect(404);
    expect(deleteAjeno.body).toEqual(deleteMissing.body);

    // DELETE con UUID invalido -> 400 SOLICITUD_INVALIDA
    const deleteBadUuid = await docente1
      .delete(`/api/paralelos/${paraleloId}/elementos/no-uuid`)
      .expect(400);
    expect((deleteBadUuid.body as { codigo: string }).codigo).toBe(
      'SOLICITUD_INVALIDA',
    );

    // Vincular un examen al elemento 1 en SQLite y verificar que DELETE devuelve 409 CONFLICTO_ACADEMICO
    const db = app.get(DatabaseService).getConnection();
    const objId = randomUUID();
    const examId = randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en)
       VALUES (?, ?, 'application/pdf', 100, ?, 'CONFIRMADO', ?, ?)`,
    ).run(objId, `enunciados/${paraleloId}/${examId}/${objId}.pdf`, 'a'.repeat(64), nowIso, nowIso);
    db.prepare(
      `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
       VALUES (?, ?, ?, ?, 'Parcial 1', 100, 'EN_COLA', ?, ?)`,
    ).run(examId, paraleloId, elemId, objId, nowIso, nowIso);

    const deleteWithExam = await docente1
      .delete(`/api/paralelos/${paraleloId}/elementos/${elemId}`)
      .expect(409);
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedDoc,
        method: 'delete',
        routePath: '/api/paralelos/{id}/elementos/{elementoId}',
        statusCode: 409,
        body: deleteWithExam.body,
      }),
    ).toEqual([]);
    expect((deleteWithExam.body as { codigo: string }).codigo).toBe(
      'CONFLICTO_ACADEMICO',
    );

    // DELETE de elemento sin examenes -> 204 No Content y libera cupo
    const deleteFree = await docente1
      .delete(`/api/paralelos/${paraleloId}/elementos/${(elem4.body as { id: string }).id}`)
      .expect(204);
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedDoc,
        method: 'delete',
        routePath: '/api/paralelos/{id}/elementos/{elementoId}',
        statusCode: 204,
        body: deleteFree.body,
        rawText: deleteFree.text,
        expectBody: 'empty',
      }),
    ).toEqual([]);

    const listRes = await docente1
      .get(`/api/paralelos/${paraleloId}/elementos`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/elementos',
        statusCode: 200,
        body: listRes.body,
      }),
    ).toEqual([]);
    expect(listRes.body).toEqual([
      { id: elemId, nombre: 'Límites y Continuidad' },
      { id: elem2Id, nombre: mathUnicodeName },
      { id: (elem3.body as { id: string }).id, nombre: 'Derivadas' },
    ]);

    // Acceso ajeno e inexistente devuelven el mismo 404 RECURSO_NO_ENCONTRADO
    const ajenoGet = await docente2
      .get(`/api/paralelos/${paraleloId}/elementos`)
      .expect(404);
    const inexistenteGet = await docente2
      .get('/api/paralelos/99999999-9999-4999-8999-999999999999/elementos')
      .expect(404);
    expect(ajenoGet.body).toEqual(inexistenteGet.body);
    expect((ajenoGet.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );

    const ajenoPost = await docente2
      .post(`/api/paralelos/${paraleloId}/elementos`)
      .send({ nombre: 'Derivadas' })
      .expect(404);
    expect((ajenoPost.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );
  });

  it('HU-E1-04: importa CSV y XLSX equivalentes, preserva personas compatibles, rechaza atomicamente filas invalidas y cumple limites 413/415/422', async () => {
    const docente1 = request.agent(app.getHttpServer());
    const docente2 = request.agent(app.getHttpServer());
    await loginAs(docente1, `test:${SEED_EMAILS.docenteUno}`);
    await loginAs(docente2, `test:${SEED_EMAILS.docenteDos}`);

    const paraleloId = SEED_IDS.paralelos.calculoA;

    // 1. CSV UTF-8 con BOM, fila vacia, duplicado identico y persona compatible preexistente
    const csvInitial =
      '\uFEFFNombre,Correo\n' +
      'Ana Pérez,ana.perez@ucb.edu.bo\n' +
      ' , \n' +
      'Sofía Vargas,SOFIA.VARGAS@UCB.EDU.BO\n' +
      'Ana Pérez,ANA.PEREZ@UCB.EDU.BO\n';

    const importCsv = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(csvInitial, 'utf8'), {
        filename: 'nomina.csv',
        contentType: 'text/csv',
      })
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/nomina/importaciones',
        statusCode: 200,
        body: importCsv.body,
      }),
    ).toEqual([]);
    expect(importCsv.body).toEqual({ creadas: 2, existentes: 0 });

    // 2. Repeticion identica por XLSX + un estudiante nuevo
    const xlsxBuffer = buildXlsxBuffer([
      {
        name: 'Nomina',
        rows: [
          ['nombre', 'correo'],
          ['Ana Pérez', 'ana.perez@ucb.edu.bo'],
          ['Sofía Vargas', 'sofia.vargas@ucb.edu.bo'],
          ['Carlos Méndez', 'carlos.mendez@ucb.edu.bo'],
        ],
      },
    ]);

    const importXlsx = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', xlsxBuffer, {
        filename: 'nomina.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(200);
    expect(importXlsx.body).toEqual({ creadas: 1, existentes: 2 });

    // Consultar nomina resultante y verificar preservacion en SQLite
    const nominaRes = await docente1
      .get(`/api/paralelos/${paraleloId}/nomina`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/nomina',
        statusCode: 200,
        body: nominaRes.body,
      }),
    ).toEqual([]);
    expect(
      (nominaRes.body as Array<{ correo: string }>).map((r) => r.correo),
    ).toEqual([
      'ana.perez@ucb.edu.bo',
      'carlos.mendez@ucb.edu.bo',
      'sofia.vargas@ucb.edu.bo',
    ]);

    const dbCheck = openSqliteDatabase(databasePath);
    try {
      const anaRow = dbCheck
        .prepare(
          'SELECT perfil_acceso, ci FROM persona WHERE correo_universitario = ?',
        )
        .get('ana.perez@ucb.edu.bo') as {
        perfil_acceso: string;
        ci: string | null;
      };
      expect(anaRow).toEqual({ perfil_acceso: 'ESTUDIANTE', ci: null });

      const sofiaRow = dbCheck
        .prepare(
          'SELECT perfil_acceso, ci FROM persona WHERE correo_universitario = ?',
        )
        .get('sofia.vargas@ucb.edu.bo') as {
        perfil_acceso: string;
        ci: string | null;
      };
      expect(sofiaRow).toEqual({ perfil_acceso: 'SIN_ACCESO', ci: '8877665' });
    } finally {
      dbCheck.close();
    }

    // 3. Rechazo atomico 422 con fila valida + errores (sin nombre, correo invalido, conflicto con docente y conflicto de nombre) sin filtrar PII
    const csvInvalid =
      'nombre,correo\n' +
      'Nuevo Valido,nuevo.valido@ucb.edu.bo\n' +
      ',sin.nombre@ucb.edu.bo\n' +
      'Correo Malo,no-es-correo\n' +
      `Docente Infiltrado,${SEED_EMAILS.docenteUno}\n` +
      'Otro Nombre,ana.perez@ucb.edu.bo\n';

    const invalidRes = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(csvInvalid, 'utf8'), {
        filename: 'errores.csv',
        contentType: 'text/csv',
      })
      .expect(422);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/nomina/importaciones',
        statusCode: 422,
        body: invalidRes.body,
      }),
    ).toEqual([]);
    expect(invalidRes.body).toMatchObject({
      statusCode: 422,
      codigo: 'NOMINA_INVALIDA',
      filas: [
        { fila: 3, codigo: 'NOMBRE_REQUERIDO' },
        { fila: 4, codigo: 'CORREO_INVALIDO' },
        { fila: 5, codigo: 'IDENTIDAD_EN_CONFLICTO' },
        { fila: 6, codigo: 'IDENTIDAD_EN_CONFLICTO' },
      ],
    });
    expect(JSON.stringify(invalidRes.body)).not.toContain('ana.perez@ucb.edu.bo');
    expect(JSON.stringify(invalidRes.body)).not.toContain(SEED_EMAILS.docenteUno);

    // Atomicidad: Nuevo Valido NO quedo inscrito
    const nominaAfterError = await docente1
      .get(`/api/paralelos/${paraleloId}/nomina`)
      .expect(200);
    expect(nominaAfterError.body as unknown[]).toHaveLength(3);

    // 4. Archivo con solo cabecera -> 422 NOMINA_VACIA en fila 1
    const emptyRes = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from('nombre,correo\n   \n', 'utf8'), {
        filename: 'vacia.csv',
        contentType: 'text/csv',
      })
      .expect(422);
    expect(emptyRes.body).toMatchObject({
      statusCode: 422,
      codigo: 'NOMINA_INVALIDA',
      filas: [{ fila: 1, codigo: 'NOMINA_VACIA' }],
    });

    // 5. Mas de 1.000 filas utiles -> 413 ARCHIVO_GRANDE
    const tooManyRows = [
      'nombre,correo',
      ...Array.from(
        { length: 1001 },
        (_, idx) => `Estudiante ${idx + 1},est${idx + 1}@ucb.edu.bo`,
      ),
    ].join('\n');
    const res413Rows = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(tooManyRows, 'utf8'), {
        filename: 'miluno.csv',
        contentType: 'text/csv',
      })
      .expect(413);
    expect((res413Rows.body as { codigo: string }).codigo).toBe(
      'ARCHIVO_GRANDE',
    );

    // 6. Archivo > 2 MiB -> 413 ARCHIVO_GRANDE desde filtro Multer
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 64, 0x61);
    const res413Size = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', oversized, {
        filename: 'grande.csv',
        contentType: 'text/csv',
      })
      .expect(413);
    expect((res413Size.body as { codigo: string }).codigo).toBe(
      'ARCHIVO_GRANDE',
    );

    // 7. PDF disfrazado de CSV -> 415 TIPO_ARCHIVO_INVALIDO
    const res415 = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from('%PDF-1.7\nfalso\n', 'ascii'), {
        filename: 'falso.csv',
        contentType: 'text/csv',
      })
      .expect(415);
    expect((res415.body as { codigo: string }).codigo).toBe(
      'TIPO_ARCHIVO_INVALIDO',
    );

    // 8. Acceso cruzado de otro docente devuelve 404 incluso con CSV invalido
    const resCross404 = await docente2
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from('mal,encabezado\n', 'utf8'), {
        filename: 'otro.csv',
        contentType: 'text/csv',
      })
      .expect(404);
    expect((resCross404.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );
  });

  it('P2 regresiones HTTP de nomina: rechaza CSV con comillas sin cerrar, correo con doble punto y conserva fila fisica en XLSX con <row r="2"/>', async () => {
    const docente1 = request.agent(app.getHttpServer());
    await loginAs(docente1, `test:${SEED_EMAILS.docenteUno}`);
    const paraleloId = SEED_IDS.paralelos.calculoA;

    const countDbState = (): { personas: number; inscripciones: number } => {
      const db = openSqliteDatabase(databasePath);
      try {
        const personas = (
          db.prepare('SELECT COUNT(*) AS total FROM persona').get() as {
            total: number;
          }
        ).total;
        const inscripciones = (
          db.prepare('SELECT COUNT(*) AS total FROM inscripcion').get() as {
            total: number;
          }
        ).total;
        return { personas, inscripciones };
      } finally {
        db.close();
      }
    };

    const initialCounts = countDbState();

    // 1. CSV con comilla sin cerrar despues de fila valida -> 415 TIPO_ARCHIVO_INVALIDO y sin escrituras
    const unclosedCsv =
      'nombre,correo\n' +
      'Estudiante Previo,previo@ucb.edu.bo\n' +
      'Estudiante Roto,"roto@ucb.edu.bo\n';
    const unclosedRes = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(unclosedCsv, 'utf8'), {
        filename: 'comilla-abierta.csv',
        contentType: 'text/csv',
      })
      .expect(415);
    expect((unclosedRes.body as { codigo: string }).codigo).toBe(
      'TIPO_ARCHIVO_INVALIDO',
    );
    expect(countDbState()).toEqual(initialCounts);

    // 2. Correo con dos puntos consecutivos despues de fila valida -> 422 CORREO_INVALIDO en fila 3 y sin escrituras
    const doubleDotCsv =
      'nombre,correo\n' +
      'Estudiante Valido,valido@ucb.edu.bo\n' +
      'Doble Punto,ana..perez@ucb.edu.bo\n';
    const doubleDotRes = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(doubleDotCsv, 'utf8'), {
        filename: 'doble-punto.csv',
        contentType: 'text/csv',
      })
      .expect(422);
    expect(doubleDotRes.body).toMatchObject({
      statusCode: 422,
      codigo: 'NOMINA_INVALIDA',
      filas: [{ fila: 3, codigo: 'CORREO_INVALIDO' }],
    });
    expect(countDbState()).toEqual(initialCounts);

    // 3. XLSX con fila 2 autocerrada <row r="2"/> y correo invalido en fila 3 -> reporta fila 3 (no fila 2)
    const xlsxWithSelfClosingRow = buildZipBuffer([
      {
        name: 'xl/workbook.xml',
        content:
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Nomina" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
          '<row r="1"><c r="A1" t="inlineStr"><is><t>nombre</t></is></c><c r="B1" t="inlineStr"><is><t>correo</t></is></c></row>' +
          '<row r="2"/>' +
          '<row r="3"><c r="A3" t="inlineStr"><is><t>Ana Pérez</t></is></c><c r="B3" t="inlineStr"><is><t>correo..malo@ucb.edu.bo</t></is></c></row>' +
          '</sheetData></worksheet>',
      },
    ]);
    const xlsxRes = await docente1
      .post(`/api/paralelos/${paraleloId}/nomina/importaciones`)
      .attach('archivo', xlsxWithSelfClosingRow, {
        filename: 'fila-autocerrada.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(422);
    expect(xlsxRes.body).toMatchObject({
      statusCode: 422,
      codigo: 'NOMINA_INVALIDA',
      filas: [{ fila: 3, codigo: 'CORREO_INVALIDO' }],
    });
    expect(countDbState()).toEqual(initialCounts);
  });

  it('cierre ordenado: mantiene SQLite abierto hasta drenar una importacion en curso y cierra la conexion en onApplicationShutdown', async () => {
    let signalParserEntered!: () => void;
    const parserEntered = new Promise<void>((resolve) => {
      signalParserEntered = resolve;
    });
    let releaseParser!: () => void;
    const parserGate = new Promise<void>((resolve) => {
      releaseParser = resolve;
    });

    const pausedParser: INominaFileParser = {
      async parse() {
        signalParserEntered();
        await parserGate;
        return [
          {
            fila: 2,
            nombre: 'Estudiante Cierre',
            correo: 'cierre.ordenado@ucb.edu.bo',
          },
        ];
      },
    };

    const shutdownModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(IDENTITY_PROVIDER_PORT)
      .useClass(ControlledIdentityProvider)
      .overrideProvider(NOMINA_PARSER_PORT)
      .useValue(pausedParser)
      .compile();

    const shutdownApp = shutdownModule.createNestApplication({ logger: false });
    configureApplication(shutdownApp);
    await shutdownApp.listen(0);

    const dbService = shutdownApp.get(DatabaseService);
    const agent = request.agent(shutdownApp.getHttpServer());
    await loginAs(agent, `test:${SEED_EMAILS.docenteUno}`);

    const importPromise = agent
      .post(`/api/paralelos/${SEED_IDS.paralelos.calculoA}/nomina/importaciones`)
      .set('Connection', 'close')
      .attach('archivo', Buffer.from('nombre,correo\n', 'utf8'), {
        filename: 'nomina.csv',
        contentType: 'text/csv',
      })
      .then((res) => res);

    await parserEntered;
    const closePromise = shutdownApp.close();
    await new Promise((r) => setTimeout(r, 30));

    // Durante el drenaje HTTP (tras onModuleDestroy), SQLite sigue abierto
    expect(dbService.getConnection().open).toBe(true);
    releaseParser();

    const importRes = await importPromise;
    await closePromise;

    expect(importRes.status).toBe(200);
    expect(importRes.body).toEqual({ creadas: 1, existentes: 0 });
    expect(dbService.getConnection().open).toBe(false);

    const verifyDb = openSqliteDatabase(databasePath);
    try {
      const persisted = verifyDb
        .prepare(
          'SELECT correo_universitario FROM persona WHERE correo_universitario = ?',
        )
        .get('cierre.ordenado@ucb.edu.bo') as
        | { correo_universitario: string }
        | undefined;
      expect(persisted?.correo_universitario).toBe(
        'cierre.ordenado@ucb.edu.bo',
      );
    } finally {
      verifyDb.close();
    }
  });
});
