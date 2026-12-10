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
  ROSTER_PARSER_PORT,
  type IRosterFileParser,
} from '../src/modules/sections/application/ports/academic-setup.port.js';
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

describe('Phase 1 academic setup and CSV/XLSX rosters', () => {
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
      // Add a term from another year to verify chronological ordering (1-2026 > 2-2025).
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        '66666666-6666-4666-8666-666666666600',
        '2-2025',
      );
      // The roster import must retain the existing ID number of a compatible SIN_ACCESO person.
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

  it('preserves ApiErrorDto on 0.1.0 routes and requires a stable ErrorFase1 code on phase 1 routes', async () => {
    const legacy401 = await request(app.getHttpServer())
      .get('/api/paralelos')
      .expect(401);
    expect(legacy401.body).toEqual({
      statusCode: 401,
      message: 'Autenticacion docente requerida.',
    });
    expect('codigo' in (legacy401.body as Record<string, unknown>)).toBe(false);

    const phase1Terms401 = await request(app.getHttpServer())
      .get('/api/semestres')
      .expect(401);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/semestres',
        statusCode: 401,
        body: phase1Terms401.body,
      }),
    ).toEqual([]);
    expect((phase1Terms401.body as { codigo: string }).codigo).toBe(
      'SESION_REQUERIDA',
    );
    expect(String(phase1Terms401.headers['cache-control'])).toContain(
      'no-store',
    );
  });

  it('lists current terms chronologically, validates UCB section formats, and keeps third-party data private on conflicts', async () => {
    const publishedDoc = createOpenApiDocument(app) as unknown as OpenApiDocumentSpec;
    const teacher1 = request.agent(app.getHttpServer());
    const teacher2 = request.agent(app.getHttpServer());
    await loginAs(teacher1, `test:${SEED_EMAILS.teacherOne}`);
    await loginAs(teacher2, `test:${SEED_EMAILS.teacherTwo}`);

    const semRes = await teacher1.get('/api/semestres').expect(200);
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
      { id: SEED_IDS.terms.current, periodo: '1-2026', vigente: true },
      {
        id: '66666666-6666-4666-8666-666666666600',
        periodo: '2-2025',
        vigente: false,
      },
    ]);

    // Create a subject and section using valid UCB formats.
    const createRes = await teacher1
      .post('/api/paralelos')
      .send({
        materia: { codigo: '  fis-101 ', nombre: 'Física   II' },
        semestreId: SEED_IDS.terms.current,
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

    // Replaying with different capitalization and spacing returns the same UUID.
    const replayRes = await teacher1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'FIS-101', nombre: 'física ii' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'paralelo 4',
      })
      .expect(201);
    expect((replayRes.body as { id: string }).id).toBe(createdId);

    // Reopen the detail as the owner and deny access to another teacher.
    await teacher1.get(`/api/paralelos/${createdId}`).expect(200);
    await teacher2.get(`/api/paralelos/${createdId}`).expect(404);

    // A different teacher attempting to reuse the tuple receives 409 CONFLICTO_ACADEMICO without personal data.
    const conflictForeign = await teacher2
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'fis-101', nombre: 'Física II' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 4',
      })
      .expect(409);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos',
        statusCode: 409,
        body: conflictForeign.body,
      }),
    ).toEqual([]);
    expect((conflictForeign.body as { codigo: string }).codigo).toBe(
      'CONFLICTO_ACADEMICO',
    );
    expect(JSON.stringify(conflictForeign.body)).not.toContain(
      SEED_EMAILS.teacherOne,
    );

    // An existing code with an incompatible name returns 409 CONFLICTO_ACADEMICO and preserves the original.
    const conflictSubject = await teacher1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'mat-101', nombre: 'Química Orgánica' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 5',
      })
      .expect(409);
    expect((conflictSubject.body as { codigo: string }).codigo).toBe(
      'CONFLICTO_ACADEMICO',
    );

    // An unknown term returns 404 RECURSO_NO_ENCONTRADO.
    const sem404 = await teacher1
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

    // CIVIL in uppercase or title case is a word and must be accepted.
    const civilUpper = await teacher1
      .post('/api/paralelos')
      .send({
        materia: { codigo: 'CIV-101', nombre: 'Ingeniería CIVIL' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 1',
      })
      .expect(201);
    expect(civilUpper.body.materia.nombre).toBe('Ingeniería CIVIL');

    // Invalid UCB formats return 400, including lowercase Roman numerals above V.
    for (const badPayload of [
      {
        materia: { codigo: 'MAT101', nombre: 'Cálculo I' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo 2' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo VI' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo vi' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 1',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo II' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo A',
      },
      {
        materia: { codigo: 'MAT-201', nombre: 'Cálculo II' },
        semestreId: SEED_IDS.terms.current,
        designacion: 'Paralelo 8',
      },
      {
        semestreId: 'no-uuid',
        designacion: 'A',
      },
    ]) {
      const badRes = await teacher1
        .post('/api/paralelos')
        .send(badPayload)
        .expect(400);
      expect((badRes.body as { codigo: string }).codigo).toBe(
        'SOLICITUD_INVALIDA',
      );
    }
  });

  it('accepts up to four competency items and restricts DELETE to items without linked exams', async () => {
    const publishedDoc = createOpenApiDocument(app) as unknown as OpenApiDocumentSpec;
    const teacher1 = request.agent(app.getHttpServer());
    const teacher2 = request.agent(app.getHttpServer());
    await loginAs(teacher1, `test:${SEED_EMAILS.teacherOne}`);
    await loginAs(teacher2, `test:${SEED_EMAILS.teacherTwo}`);

    const sectionId = SEED_IDS.sections.calculusA;

    const created = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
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

    // Replaying normalized input returns the same UUID.
    const replay = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
      .send({ nombre: 'límites y continuidad' })
      .expect(201);
    expect((replay.body as { id: string }).id).toBe(elemId);

    // Accept 81 supplementary-plane symbols even though they take 162 UTF-16 code units.
    const mathUnicodeName = '𝑥'.repeat(81);
    const unicodeElem = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
      .send({ nombre: mathUnicodeName })
      .expect(201);
    const elem2Id = (unicodeElem.body as { id: string }).id;
    expect((unicodeElem.body as { nombre: string }).nombre).toBe(
      mathUnicodeName,
    );

    const elem3 = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
      .send({ nombre: 'Derivadas' })
      .expect(201);
    const elem4 = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
      .send({ nombre: 'Integrales' })
      .expect(201);

    // Replaying an existing item still returns 201 when all four slots are occupied.
    const replayAtMax = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
      .send({ nombre: 'derivadas' })
      .expect(201);
    expect((replayAtMax.body as { id: string }).id).toBe(
      (elem3.body as { id: string }).id,
    );

    // A distinct fifth item returns 409 CONFLICTO_ACADEMICO.
    const fifthElem = await teacher1
      .post(`/api/paralelos/${sectionId}/elementos`)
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

    // Deleting a missing or foreign item returns the same 404 RECURSO_NO_ENCONTRADO.
    const deleteForeign = await teacher2
      .delete(`/api/paralelos/${sectionId}/elementos/${elemId}`)
      .expect(404);
    const deleteMissing = await teacher1
      .delete(
        `/api/paralelos/${sectionId}/elementos/99999999-9999-4999-8999-999999999999`,
      )
      .expect(404);
    expect(deleteForeign.body).toEqual(deleteMissing.body);

    // Deleting with an invalid UUID returns 400 SOLICITUD_INVALIDA.
    const deleteBadUuid = await teacher1
      .delete(`/api/paralelos/${sectionId}/elementos/no-uuid`)
      .expect(400);
    expect((deleteBadUuid.body as { codigo: string }).codigo).toBe(
      'SOLICITUD_INVALIDA',
    );

    // Link an exam to item 1 in SQLite and verify DELETE returns 409 CONFLICTO_ACADEMICO.
    const db = app.get(DatabaseService).getConnection();
    const objId = randomUUID();
    const examId = randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en)
       VALUES (?, ?, 'application/pdf', 100, ?, 'CONFIRMADO', ?, ?)`,
    ).run(objId, `enunciados/${sectionId}/${examId}/${objId}.pdf`, 'a'.repeat(64), nowIso, nowIso);
    db.prepare(
      `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
       VALUES (?, ?, ?, ?, 'Parcial 1', 100, 'EN_COLA', ?, ?)`,
    ).run(examId, sectionId, elemId, objId, nowIso, nowIso);

    const deleteWithExam = await teacher1
      .delete(`/api/paralelos/${sectionId}/elementos/${elemId}`)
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

    // Deleting an item without exams returns 204 and frees a slot.
    const deleteFree = await teacher1
      .delete(`/api/paralelos/${sectionId}/elementos/${(elem4.body as { id: string }).id}`)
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

    const listRes = await teacher1
      .get(`/api/paralelos/${sectionId}/elementos`)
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

    // Foreign and nonexistent resources return the same 404 RECURSO_NO_ENCONTRADO.
    const foreignGet = await teacher2
      .get(`/api/paralelos/${sectionId}/elementos`)
      .expect(404);
    const nonexistentGet = await teacher2
      .get('/api/paralelos/99999999-9999-4999-8999-999999999999/elementos')
      .expect(404);
    expect(foreignGet.body).toEqual(nonexistentGet.body);
    expect((foreignGet.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );

    const foreignPost = await teacher2
      .post(`/api/paralelos/${sectionId}/elementos`)
      .send({ nombre: 'Derivadas' })
      .expect(404);
    expect((foreignPost.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );
  });

  it('imports equivalent CSV and XLSX rosters, retains compatible people, rolls back invalid rows, and enforces upload limits', async () => {
    const teacher1 = request.agent(app.getHttpServer());
    const teacher2 = request.agent(app.getHttpServer());
    await loginAs(teacher1, `test:${SEED_EMAILS.teacherOne}`);
    await loginAs(teacher2, `test:${SEED_EMAILS.teacherTwo}`);

    const sectionId = SEED_IDS.sections.calculusA;

    // 1. UTF-8 CSV with a BOM, an empty row, an exact duplicate, and a compatible existing person.
    const csvInitial =
      '\uFEFFNombre,Correo\n' +
      'Ana Pérez,ana.perez@ucb.edu.bo\n' +
      ' , \n' +
      'Sofía Vargas,SOFIA.VARGAS@UCB.EDU.BO\n' +
      'Ana Pérez,ANA.PEREZ@UCB.EDU.BO\n';

    const importCsv = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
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

    // 2. Replay identical data through XLSX and add one new student.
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

    const importXlsx = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
      .attach('archivo', xlsxBuffer, {
        filename: 'nomina.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(200);
    expect(importXlsx.body).toEqual({ creadas: 1, existentes: 2 });

    // Read the resulting roster and verify preservation in SQLite.
    const rosterRes = await teacher1
      .get(`/api/paralelos/${sectionId}/nomina`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/nomina',
        statusCode: 200,
        body: rosterRes.body,
      }),
    ).toEqual([]);
    expect(
      (rosterRes.body as Array<{ correo: string }>).map((r) => r.correo),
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

    // 3. Reject the entire batch with 422 for invalid rows, without disclosing personal data.
    const csvInvalid =
      'nombre,correo\n' +
      'Nuevo Valido,nuevo.valido@ucb.edu.bo\n' +
      ',sin.nombre@ucb.edu.bo\n' +
      'Correo Malo,no-es-correo\n' +
      `Docente Infiltrado,${SEED_EMAILS.teacherOne}\n` +
      'Otro Nombre,ana.perez@ucb.edu.bo\n';

    const invalidRes = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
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
    expect(JSON.stringify(invalidRes.body)).not.toContain(SEED_EMAILS.teacherOne);

    // The invalid import rolls back the otherwise valid enrollment.
    const rosterAfterError = await teacher1
      .get(`/api/paralelos/${sectionId}/nomina`)
      .expect(200);
    expect(rosterAfterError.body as unknown[]).toHaveLength(3);

    // 4. A header-only file returns 422 NOMINA_VACIA at row 1.
    const emptyRes = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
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

    // 5. More than 1,000 usable rows returns 413 ARCHIVO_GRANDE.
    const tooManyRows = [
      'nombre,correo',
      ...Array.from(
        { length: 1001 },
        (_, idx) => `Estudiante ${idx + 1},est${idx + 1}@ucb.edu.bo`,
      ),
    ].join('\n');
    const res413Rows = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(tooManyRows, 'utf8'), {
        filename: 'miluno.csv',
        contentType: 'text/csv',
      })
      .expect(413);
    expect((res413Rows.body as { codigo: string }).codigo).toBe(
      'ARCHIVO_GRANDE',
    );

    // 6. Multer rejects files over 2 MiB with 413 ARCHIVO_GRANDE.
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 64, 0x61);
    const res413Size = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
      .attach('archivo', oversized, {
        filename: 'grande.csv',
        contentType: 'text/csv',
      })
      .expect(413);
    expect((res413Size.body as { codigo: string }).codigo).toBe(
      'ARCHIVO_GRANDE',
    );

    // 7. A PDF posing as CSV returns 415 TIPO_ARCHIVO_INVALIDO.
    const res415 = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
      .attach('archivo', Buffer.from('%PDF-1.7\nfalso\n', 'ascii'), {
        filename: 'falso.csv',
        contentType: 'text/csv',
      })
      .expect(415);
    expect((res415.body as { codigo: string }).codigo).toBe(
      'TIPO_ARCHIVO_INVALIDO',
    );

    // 8. A different teacher receives 404 even with an invalid CSV.
    const resCross404 = await teacher2
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
      .attach('archivo', Buffer.from('mal,encabezado\n', 'utf8'), {
        filename: 'otro.csv',
        contentType: 'text/csv',
      })
      .expect(404);
    expect((resCross404.body as { codigo: string }).codigo).toBe(
      'RECURSO_NO_ENCONTRADO',
    );
  });

  it('rejects unclosed CSV quotes and double dots in emails and preserves physical XLSX row numbers', async () => {
    const teacher1 = request.agent(app.getHttpServer());
    await loginAs(teacher1, `test:${SEED_EMAILS.teacherOne}`);
    const sectionId = SEED_IDS.sections.calculusA;

    const countDbState = (): { people: number; enrollments: number } => {
      const db = openSqliteDatabase(databasePath);
      try {
        const people = (
          db.prepare('SELECT COUNT(*) AS total FROM persona').get() as {
            total: number;
          }
        ).total;
        const enrollments = (
          db.prepare('SELECT COUNT(*) AS total FROM inscripcion').get() as {
            total: number;
          }
        ).total;
        return { people, enrollments };
      } finally {
        db.close();
      }
    };

    const initialCounts = countDbState();

    // 1. An unclosed quote after a valid CSV row returns 415 without writes.
    const unclosedCsv =
      'nombre,correo\n' +
      'Estudiante Previo,previo@ucb.edu.bo\n' +
      'Estudiante Roto,"roto@ucb.edu.bo\n';
    const unclosedRes = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
      .attach('archivo', Buffer.from(unclosedCsv, 'utf8'), {
        filename: 'comilla-abierta.csv',
        contentType: 'text/csv',
      })
      .expect(415);
    expect((unclosedRes.body as { codigo: string }).codigo).toBe(
      'TIPO_ARCHIVO_INVALIDO',
    );
    expect(countDbState()).toEqual(initialCounts);

    // 2. Consecutive dots in an email after a valid row return 422 CORREO_INVALIDO at row 3 without writes.
    const doubleDotCsv =
      'nombre,correo\n' +
      'Estudiante Valido,valido@ucb.edu.bo\n' +
      'Doble Punto,ana..perez@ucb.edu.bo\n';
    const doubleDotRes = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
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

    // 3. A self-closing XLSX row 2 keeps the invalid email at its physical row 3.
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
    const xlsxRes = await teacher1
      .post(`/api/paralelos/${sectionId}/nomina/importaciones`)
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

  it('keeps SQLite open until an in-flight import drains and closes it at application shutdown', async () => {
    let signalParserEntered!: () => void;
    const parserEntered = new Promise<void>((resolve) => {
      signalParserEntered = resolve;
    });
    let releaseParser!: () => void;
    const parserGate = new Promise<void>((resolve) => {
      releaseParser = resolve;
    });

    const pausedParser: IRosterFileParser = {
      async parse() {
        signalParserEntered();
        await parserGate;
        return [
          {
            rowNumber: 2,
            name: 'Estudiante Cierre',
            email: 'cierre.ordenado@ucb.edu.bo',
          },
        ];
      },
    };

    const shutdownModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(IDENTITY_PROVIDER_PORT)
      .useClass(ControlledIdentityProvider)
      .overrideProvider(ROSTER_PARSER_PORT)
      .useValue(pausedParser)
      .compile();

    const shutdownApp = shutdownModule.createNestApplication({ logger: false });
    configureApplication(shutdownApp);
    await shutdownApp.listen(0);

    const dbService = shutdownApp.get(DatabaseService);
    const agent = request.agent(shutdownApp.getHttpServer());
    await loginAs(agent, `test:${SEED_EMAILS.teacherOne}`);

    const importPromise = agent
      .post(`/api/paralelos/${SEED_IDS.sections.calculusA}/nomina/importaciones`)
      .set('Connection', 'close')
      .attach('archivo', Buffer.from('nombre,correo\n', 'utf8'), {
        filename: 'nomina.csv',
        contentType: 'text/csv',
      })
      .then((res) => res);

    await parserEntered;
    const closePromise = shutdownApp.close();
    await new Promise((r) => setTimeout(r, 30));

    // SQLite stays open while HTTP drains after onModuleDestroy.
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
