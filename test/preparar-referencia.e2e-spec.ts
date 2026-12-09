import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApplication } from '../src/bootstrap.js';
import {
  DatabaseService,
  openSqliteDatabase,
} from '../src/database/database.service.js';
import { runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import {
  EXAMENES_REPOSITORY_PORT,
  type ExamenesRepositoryPort,
} from '../src/modules/examenes/application/ports/examenes-repository.port.js';
import { REFERENCIA_SOLVER_PORT } from '../src/modules/examenes/application/ports/referencia-solver.port.js';
import { ReferenciaWorkerService } from '../src/modules/examenes/application/referencia-worker.service.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectStorageUnavailableError,
} from '../src/storage/object-storage.port.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReferenciaSolver } from './doubles/controlled-referencia-solver.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const CANDIDATE_020_PATH = resolve(
  process.cwd(),
  '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
);

const SAMPLE_PDF = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
  'ascii',
);
const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52,
]);
const SAMPLE_JPG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);

interface MountedTestInstance {
  readonly app: INestApplication;
  readonly solver: ControlledReferenciaSolver;
  readonly storage: InMemoryObjectStorage;
  readonly worker: ReferenciaWorkerService;
  readonly databaseService: DatabaseService;
}

async function mountTestInstance(params: {
  readonly databasePath: string;
  readonly storage: InMemoryObjectStorage;
  readonly referenceMaxAttempts?: number;
  readonly workerLeaseSeconds?: number;
}): Promise<MountedTestInstance> {
  process.env['NODE_ENV'] = 'test';
  process.env['PORT'] = '3000';
  process.env['DATABASE_PATH'] = params.databasePath;
  process.env['ALLOWED_EMAIL_DOMAIN'] = 'ucb.edu.bo';
  process.env['SESSION_SECRET'] = 'secreto-e2e-preparar-referencia';
  process.env['GOOGLE_CLIENT_ID'] =
    '000000000000-e2e-ficticio.apps.googleusercontent.com';
  process.env['GOOGLE_CLIENT_SECRET'] = 'GOCSPX-e2e-ficticio';
  process.env['GOOGLE_REDIRECT_URI'] =
    'http://localhost:3000/api/auth/google/callback';
  process.env['SESSION_COOKIE_SECURE'] = 'false';
  process.env['SWAGGER_ENABLED'] = 'true';
  process.env['S3_ENDPOINT'] = 'http://localhost:9000';
  process.env['S3_BUCKET'] = 'magnalia-privado';
  process.env['S3_ACCESS_KEY_ID'] = 'minio-e2e';
  process.env['S3_SECRET_ACCESS_KEY'] = 'minio-e2e';
  process.env['REFERENCE_MAX_ATTEMPTS'] = String(
    params.referenceMaxAttempts ?? 3,
  );
  process.env['WORKER_LEASE_SECONDS'] = String(params.workerLeaseSeconds ?? 120);

  const solver = new ControlledReferenciaSolver();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(IDENTITY_PROVIDER_PORT)
    .useClass(ControlledIdentityProvider)
    .overrideProvider(REFERENCIA_SOLVER_PORT)
    .useValue(solver)
    .overrideProvider(OBJECT_STORAGE_PORT)
    .useValue(params.storage)
    .compile();

  const app = moduleFixture.createNestApplication({ logger: false });
  configureApplication(app);
  await app.init();

  return {
    app,
    solver,
    storage: params.storage,
    worker: app.get(ReferenciaWorkerService),
    databaseService: app.get(DatabaseService),
  };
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

describe('Fase 1 · Tarea 3.1: Enunciado privado y solucion de referencia en LaTeX (HU-E1-05 y HU-E1-06) (e2e)', () => {
  let tempDir: string;
  let databasePath: string;
  let sharedStorage: InMemoryObjectStorage;
  let instance: MountedTestInstance;
  let candidateDoc: OpenApiDocumentSpec;
  let elementoCalculoAId: string;
  let elementoOtroParaleloId: string;

  beforeAll(() => {
    candidateDoc = JSON.parse(
      readFileSync(CANDIDATE_020_PATH, 'utf8'),
    ) as OpenApiDocumentSpec;
  });

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'magnalia-fase1-t31-'));
    databasePath = join(tempDir, 'plataforma-t31.sqlite');
    sharedStorage = new InMemoryObjectStorage();

    const db = openSqliteDatabase(databasePath);
    try {
      runMigrations(db);
      seedDemoData(db);

      elementoCalculoAId = randomUUID();
      elementoOtroParaleloId = randomUUID();
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        elementoCalculoAId,
        SEED_IDS.paralelos.calculoA,
        'Integrales definidas',
        'integrales definidas',
        nowIso,
      );

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        elementoOtroParaleloId,
        SEED_IDS.paralelos.calculoB,
        'Series de potencias',
        'series de potencias',
        nowIso,
      );
    } finally {
      db.close();
    }

    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });
  });

  afterEach(async () => {
    if (instance?.app) {
      await instance.app.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('criterio 1: carga y descarga enunciados PDF/PNG/JPG, aplica cabeceras seguras y rechaza 401, 400, 404, 413 y 415', async () => {
    const server = instance.app.getHttpServer();
    const paraleloPropio = SEED_IDS.paralelos.calculoA;
    const otroParaleloPropio = SEED_IDS.paralelos.calculoB;
    const randomExamId = randomUUID();

    // 401 sin sesion en las 5 operaciones
    const unauthList = await request(server)
      .get(`/api/paralelos/${paraleloPropio}/examenes`)
      .expect(401);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 401,
        body: unauthList.body,
      }),
    ).toEqual([]);
    expect(unauthList.body.codigo).toBe('SESION_REQUERIDA');

    const unauthDownload = await request(server)
      .get(`/api/paralelos/${paraleloPropio}/examenes/${randomExamId}/enunciado`)
      .expect(401);
    expect(unauthDownload.body.codigo).toBe('SESION_REQUERIDA');

    const unauthRetry = await request(server)
      .post(`/api/paralelos/${paraleloPropio}/examenes/${randomExamId}/reintentos`)
      .expect(401);
    expect(unauthRetry.body.codigo).toBe('SESION_REQUERIDA');

    const docenteUno = request.agent(server);
    const docenteDos = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);
    await loginAs(docenteDos, `test:${SEED_EMAILS.docenteDos}`);

    // 400 por Idempotency-Key faltante, puntajeMaximo invalido o campo extra
    const missingKey = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Primer Parcial')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(missingKey.body.codigo).toBe('SOLICITUD_INVALIDA');

    const badScore = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Primer Parcial')
      .field('puntajeMaximo', '0')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(badScore.body.codigo).toBe('SOLICITUD_INVALIDA');

    const extraField = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Primer Parcial')
      .field('campoInesperado', 'valor')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(extraField.body.codigo).toBe('SOLICITUD_INVALIDA');

    // 415 por magic bytes incompatibles con MIME declarado
    const badMagic = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Archivo fraudulento')
      .attach('archivo', Buffer.from('texto plano disfrazado'), {
        filename: 'falso.pdf',
        contentType: 'application/pdf',
      })
      .expect(415);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 415,
        body: badMagic.body,
      }),
    ).toEqual([]);
    expect(badMagic.body.codigo).toBe('TIPO_ARCHIVO_INVALIDO');

    // 413 por tamano superior a 16 MiB
    const oversized = Buffer.alloc(16 * 1024 * 1024 + 64, 0x20);
    SAMPLE_PDF.copy(oversized, 0);
    const tooBig = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Archivo gigante')
      .attach('archivo', oversized, {
        filename: 'grande.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 413,
        body: tooBig.body,
      }),
    ).toEqual([]);
    expect(tooBig.body.codigo).toBe('ARCHIVO_GRANDE');

    // 404 para elemento de otro paralelo (sin crear trabajo)
    const wrongElement = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoOtroParaleloId)
      .field('titulo', 'Elemento ajeno')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(404);
    expect(wrongElement.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    const jobsAfterRejections = instance.databaseService
      .getConnection()
      .prepare('SELECT COUNT(*) AS total FROM trabajo_cola')
      .get() as { total: number };
    expect(jobsAfterRejections.total).toBe(0);

    // 202 carga valida PDF con puntajeMaximo vacio ("") -> null
    const createPdfRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Primer Parcial PDF')
      .field('puntajeMaximo', '')
      .attach('archivo', SAMPLE_PDF, {
        filename: '../../tricky name.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 202,
        body: createPdfRes.body,
        headers: createPdfRes.headers as Record<string, unknown>,
      }),
    ).toEqual([]);

    const pdfExamId = createPdfRes.body.id as string;
    expect(createPdfRes.headers['location']).toBe(
      `/api/paralelos/${paraleloPropio}/examenes/${pdfExamId}`,
    );
    expect(createPdfRes.body.puntajeMaximo).toBeNull();
    expect(createPdfRes.body.estadoReferencia).toBe('EN_COLA');

    // 202 cargas validas PNG y JPG con puntajeMaximo decimal
    const createPngRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Segundo Parcial PNG')
      .field('puntajeMaximo', '75.5')
      .attach('archivo', SAMPLE_PNG, {
        filename: 'hoja.png',
        contentType: 'image/png',
      })
      .expect(202);
    expect(createPngRes.body.puntajeMaximo).toBe(75.5);

    const createJpgRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Final JPG')
      .attach('archivo', SAMPLE_JPG, {
        filename: 'foto.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    expect(createJpgRes.body.puntajeMaximo).toBeNull();

    // GET /examenes lista los 3 examenes del paralelo propio
    const listRes = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 200,
        body: listRes.body,
      }),
    ).toEqual([]);
    expect(listRes.body).toHaveLength(3);

    // GET /:examenId detalle en EN_COLA
    const detailRes = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes/${pdfExamId}`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/examenes/{examenId}',
        statusCode: 200,
        body: detailRes.body,
      }),
    ).toEqual([]);
    expect(detailRes.body).toMatchObject({
      id: pdfExamId,
      estadoReferencia: 'EN_COLA',
      referenciaVersion: null,
      referencia: [],
      incidencia: [],
    });

    // GET /:examenId/enunciado devuelve bytes exactos + headers de seguridad + nombre seguro
    const downloadPdf = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes/${pdfExamId}/enunciado`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/examenes/{examenId}/enunciado',
        statusCode: 200,
        body: downloadPdf.body,
        headers: downloadPdf.headers as Record<string, unknown>,
        expectBody: 'binary',
        contentType: downloadPdf.headers['content-type'] as string,
      }),
    ).toEqual([]);
    expect((downloadPdf.body as Buffer).equals(SAMPLE_PDF)).toBe(true);
    expect(downloadPdf.headers['cache-control']).toBe('no-store');
    expect(downloadPdf.headers['x-content-type-options']).toBe('nosniff');
    expect(downloadPdf.headers['content-disposition']).toMatch(
      /^inline; filename="enunciado-[0-9a-f]{8}\.pdf"$/,
    );

    // Aislamiento de titularidad: docenteDos recibe el mismo 404 que recurso inexistente
    const foreignList = await docenteDos
      .get(`/api/paralelos/${paraleloPropio}/examenes`)
      .expect(404);
    const missingList = await docenteDos
      .get(`/api/paralelos/${randomUUID()}/examenes`)
      .expect(404);
    expect(foreignList.body).toEqual(missingList.body);

    const foreignDetail = await docenteDos
      .get(`/api/paralelos/${paraleloPropio}/examenes/${pdfExamId}`)
      .expect(404);
    const foreignDownload = await docenteDos
      .get(`/api/paralelos/${paraleloPropio}/examenes/${pdfExamId}/enunciado`)
      .expect(404);
    const foreignRetry = await docenteDos
      .post(`/api/paralelos/${paraleloPropio}/examenes/${pdfExamId}/reintentos`)
      .expect(404);
    const wrongParaleloDetail = await docenteUno
      .get(`/api/paralelos/${otroParaleloPropio}/examenes/${pdfExamId}`)
      .expect(404);
    expect(foreignDetail.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
    expect(foreignDownload.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
    expect(foreignRetry.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
    expect(wrongParaleloDetail.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
  });

  it('criterio 2: replay idempotente, 409 CLAVE_REUTILIZADA, 503 sin bloquear clave y reconciliacion de objetos pendientes', async () => {
    const server = instance.app.getHttpServer();
    const docenteUno = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);

    const paraleloPropio = SEED_IDS.paralelos.calculoA;
    const otroParaleloPropio = SEED_IDS.paralelos.algebraA;
    const idempotencyKey = randomUUID();

    // Fallo de almacenamiento antes de persistencia durable -> 503 SIN bloquear la clave
    instance.storage.failNextPut = true;
    const storageFailRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen recuperable tras 503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(503);

    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 503,
        body: storageFailRes.body,
      }),
    ).toEqual([]);
    expect(storageFailRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');

    // El objeto pendiente del fallo 503 NO se expone como examen confirmado
    const listBeforeRetry = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes`)
      .expect(200);
    expect(listBeforeRetry.body).toEqual([]);

    // Reenviar la misma carga con la MISMA clave ahora tiene exito (202)
    const firstAccepted = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen recuperable tras 503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    // Reenviar la misma carga (tras perder respuesta) devuelve mismo ID, misma Location y 1 unico trabajo
    const replayAccepted = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen recuperable tras 503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    expect(replayAccepted.body.id).toBe(firstAccepted.body.id);
    expect(replayAccepted.headers['location']).toBe(
      firstAccepted.headers['location'],
    );

    const jobCount = instance.databaseService
      .getConnection()
      .prepare('SELECT COUNT(*) AS total FROM trabajo_cola')
      .get() as { total: number };
    expect(jobCount.total).toBe(1);

    // Reutilizar la misma clave con datos distintos -> 409 CLAVE_REUTILIZADA
    const conflictPayload = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Otro titulo distinto')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes',
        statusCode: 409,
        body: conflictPayload.body,
      }),
    ).toEqual([]);
    expect(conflictPayload.body.codigo).toBe('CLAVE_REUTILIZADA');

    // Reutilizar la misma clave en otra ruta (otro paralelo propio) -> 409 CLAVE_REUTILIZADA
    const conflictRoute = await docenteUno
      .post(`/api/paralelos/${otroParaleloPropio}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen recuperable tras 503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    expect(conflictRoute.body.codigo).toBe('CLAVE_REUTILIZADA');

    // Reconciliacion limpia en una pasada el objeto PENDIENTE programado tras el fallo 503
    // sin afectar el objeto confirmado
    const pass1Base = Date.now() + 600_000;
    const cleanedPass1 = await instance.worker.reconciliarObjetosPendientes(
      new Date(pass1Base),
      1,
    );
    expect(cleanedPass1).toBe(1);

    const pendingAfter = instance.databaseService
      .getConnection()
      .prepare(
        "SELECT COUNT(*) AS total FROM objeto_privado WHERE estado = 'PENDIENTE'",
      )
      .get() as { total: number };
    expect(pendingAfter.total).toBe(0);
  });

  it('criterio 3: trabajo sobrevive a reinicio real, fencing preserva una sola version visible y fallo transitorio conserva enunciado', async () => {
    const paraleloPropio = SEED_IDS.paralelos.calculoA;
    const docenteUnoA = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUnoA, `test:${SEED_EMAILS.docenteUno}`);

    const accepted = await docenteUnoA
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen tras reinicio')
      .field('puntajeMaximo', '100')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    const examenId = accepted.body.id as string;

    // Simular reinicio completo del proceso ANTES de ejecutar el trabajador
    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });

    // Instancia B: fallo transitorio en el primer intento -> FALLIDA (reintentable: true) y enunciado conservado
    instance.solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    const firstRun = await instance.worker.procesarSiguienteTrabajo();
    expect(firstRun).toMatchObject({
      procesado: true,
      examenId,
      estadoFinal: 'FALLIDA',
    });

    const docenteUnoB = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUnoB, `test:${SEED_EMAILS.docenteUno}`);

    const failedDetail = await docenteUnoB
      .get(`/api/paralelos/${paraleloPropio}/examenes/${examenId}`)
      .expect(200);
    expect(failedDetail.body).toMatchObject({
      id: examenId,
      estadoReferencia: 'FALLIDA',
      referenciaVersion: null,
      referencia: [],
      incidencia: [
        {
          codigo: 'DEPENDENCIA_TEMPORAL',
          reintentable: true,
        },
      ],
    });

    // El enunciado original permanece descargable tras fallo transitorio
    await docenteUnoB
      .get(`/api/paralelos/${paraleloPropio}/examenes/${examenId}/enunciado`)
      .expect(200);

    // Reintentar y probar fencing: el primer trabajador se estanca, vence su lease,
    // un segundo trabajador completa primero, y el primero se descarta dejando una unica version visible
    await docenteUnoB
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examenId}/reintentos`)
      .expect(202);

    let releaseStaleWorker!: () => void;
    const staleWorkerStarted = new Promise<void>((resolveReady) => {
      instance.solver.enqueue({
        kind: 'COMPLETA',
        modelo: 'gemini-4-hydrogen-stale',
        ejercicios: [
          {
            ejercicio: 'Version obsoleta',
            pasos: [{ numero: 1, latex: '0 = 0' }],
          },
        ],
        onCall: async () => {
          resolveReady();
          await new Promise<void>((resolveRelease) => {
            releaseStaleWorker = resolveRelease;
          });
        },
      });
    });

    instance.solver.enqueue({
      kind: 'COMPLETA',
      modelo: 'gemini-4-hydrogen-winner',
      ejercicios: [
        {
          ejercicio: 'Ejercicio 1',
          pasos: [{ numero: 1, latex: '\\int_0^1 x\\,dx = \\frac{1}{2}' }],
        },
      ],
    });

    const claimStartMs = Date.now() + 1_000;
    const staleWorkerPromise = instance.worker.procesarSiguienteTrabajo(
      new Date(claimStartMs),
    );
    await staleWorkerStarted;

    // Mientras el trabajo esta en PROCESANDO, POST .../reintentos devuelve 202 idempotente sin duplicarlo
    const retryInFlight = await docenteUnoB
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examenId}/reintentos`)
      .expect(202);
    expect(retryInFlight.body.estadoReferencia).toBe('PROCESANDO');
    expect(retryInFlight.headers['location']).toBe(
      `/api/paralelos/${paraleloPropio}/examenes/${examenId}`,
    );

    // El segundo trabajador reclama una vez vencido el lease (+120s) y completa
    const winnerOutcome = await instance.worker.procesarSiguienteTrabajo(
      new Date(claimStartMs + 120_000),
    );
    expect(winnerOutcome).toMatchObject({
      procesado: true,
      examenId,
      estadoFinal: 'LISTA',
    });

    // Al desbloquear al trabajador obsoleto, su escritura es descartada por fencing
    releaseStaleWorker();
    const staleOutcome = await staleWorkerPromise;
    expect(staleOutcome).toMatchObject({
      procesado: true,
      examenId,
      estadoFinal: 'DESCARTADO',
    });

    const readyDetail = await docenteUnoB
      .get(`/api/paralelos/${paraleloPropio}/examenes/${examenId}`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/examenes/{examenId}',
        statusCode: 200,
        body: readyDetail.body,
      }),
    ).toEqual([]);
    expect(readyDetail.body.estadoReferencia).toBe('LISTA');
    expect(readyDetail.body.referenciaVersion).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(readyDetail.body.referencia).toEqual([
      {
        ejercicio: 'Ejercicio 1',
        pasos: [{ numero: 1, latex: '\\int_0^1 x\\,dx = \\frac{1}{2}' }],
      },
    ]);
    expect(readyDetail.body.incidencia).toEqual([]);
    // El modelo usado NO se expone por HTTP, solo en SQLite
    expect('modelo' in readyDetail.body).toBe(false);

    const refRows = instance.databaseService
      .getConnection()
      .prepare('SELECT id, modelo FROM referencia_examen WHERE examen_id = ?')
      .all(examenId) as Array<{ id: string; modelo: string }>;
    expect(refRows).toHaveLength(1);
    expect(refRows[0]?.modelo).toBe('gemini-4-hydrogen-winner');
  });

  it('criterio 4: reintento idempotente en cola/en curso, 409 en LISTA, REQUIERE_REVISION y tope agotado con reintentable coherente', async () => {
    const server = instance.app.getHttpServer();
    const paraleloPropio = SEED_IDS.paralelos.calculoA;
    const docenteUno = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);

    // Caso A: reintento en EN_COLA -> 202 idempotente sin duplicar trabajo; luego LISTA -> 409
    const examA = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen A')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'a.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    const retryQueued = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examA.body.id}/reintentos`)
      .expect(202);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes/{examenId}/reintentos',
        statusCode: 202,
        body: retryQueued.body,
        headers: retryQueued.headers as Record<string, unknown>,
      }),
    ).toEqual([]);
    expect(retryQueued.headers['location']).toBe(
      `/api/paralelos/${paraleloPropio}/examenes/${examA.body.id}`,
    );

    const jobsA = instance.databaseService
      .getConnection()
      .prepare('SELECT COUNT(*) AS total FROM trabajo_cola WHERE recurso_id = ?')
      .get(examA.body.id) as { total: number };
    expect(jobsA.total).toBe(1);

    await instance.worker.procesarSiguienteTrabajo();
    const retryWhenReady = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examA.body.id}/reintentos`)
      .expect(409);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes/{examenId}/reintentos',
        statusCode: 409,
        body: retryWhenReady.body,
      }),
    ).toEqual([]);
    expect(retryWhenReady.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // Caso B: enunciado ilegible -> REQUIERE_REVISION (reintentable: false) -> 409
    const examB = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen ilegible')
      .attach('archivo', SAMPLE_PNG, {
        filename: 'borroso.png',
        contentType: 'image/png',
      })
      .expect(202);

    instance.solver.enqueue({
      kind: 'INCOMPLETA',
      mensaje: 'El enunciado esta borroso y no se distinguen los limites.',
    });
    const outcomeB = await instance.worker.procesarSiguienteTrabajo();
    expect(outcomeB).toMatchObject({
      procesado: true,
      estadoFinal: 'REQUIERE_REVISION',
    });

    const detailB = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes/${examB.body.id}`)
      .expect(200);
    expect(detailB.body).toMatchObject({
      estadoReferencia: 'REQUIERE_REVISION',
      referenciaVersion: null,
      referencia: [],
      incidencia: [
        {
          codigo: 'REFERENCIA_INCOMPLETA',
          reintentable: false,
        },
      ],
    });
    await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examB.body.id}/reintentos`)
      .expect(409);

    // Caso C: tope agotado (REFERENCE_MAX_ATTEMPTS = 3) -> reintentable pasa a false y 409
    const examC = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen tope agotado')
      .attach('archivo', SAMPLE_JPG, {
        filename: 'c.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);

    instance.solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    await instance.worker.procesarSiguienteTrabajo();

    const detailCAfter1 = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes/${examC.body.id}`)
      .expect(200);
    expect(detailCAfter1.body.incidencia[0]?.reintentable).toBe(true);

    // Reintento #1 (dentro del tope 1 < 3) -> 202
    await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examC.body.id}/reintentos`)
      .expect(202);

    instance.solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    await instance.worker.procesarSiguienteTrabajo();

    // Reintento #2 (dentro del tope 2 < 3) -> 202
    await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examC.body.id}/reintentos`)
      .expect(202);

    // Tercer fallo -> intento 3 == max_intentos 3 -> reintentable: false
    instance.solver.enqueue({ kind: 'RESULTADO_INVALIDO' });
    await instance.worker.procesarSiguienteTrabajo();

    const detailCExhausted = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes/${examC.body.id}`)
      .expect(200);
    expect(detailCExhausted.body).toMatchObject({
      estadoReferencia: 'FALLIDA',
      incidencia: [
        {
          codigo: 'RESULTADO_INVALIDO',
          reintentable: false,
        },
      ],
    });

    const retryExhausted = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes/${examC.body.id}/reintentos`)
      .expect(409);
    expect(retryExhausted.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
  });

  it('regresion #1, #3, #4 y #5: reconciliacion atomica excluyente, limites multipart, lease vencido y SQLITE_BUSY -> 503', async () => {
    const server = instance.app.getHttpServer();
    const paraleloPropio = SEED_IDS.paralelos.calculoA;
    const docenteUno = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);

    // #3: mas de 3 campos de texto o valor > 4 KiB rechazados por Multer con 400 SOLICITUD_INVALIDA
    const tooManyFields = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Parcial')
      .field('puntajeMaximo', '100')
      .field('extra', 'invalido')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(tooManyFields.body.codigo).toBe('SOLICITUD_INVALIDA');

    const hugeField = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'A'.repeat(5000))
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(hugeField.body.codigo).toBe('SOLICITUD_INVALIDA');

    // #1A: orden DELETE -> PUT -> 503 (reconciliacion completa antes de que S3 guarde bytes,
    // y el borrado inmediato del servicio falla transitoriamente).
    // Debe devolver 503 sin bloquear clave, re-armar el objeto para limpieza (sin permitir confirmacion)
    // y un ciclo posterior debe retirar los bytes huerfanos.
    const racedKey = randomUUID();
    let lateUploadedKey = '';
    const raceBaseMs = Date.now() + 600_000;
    instance.storage.onBeforePut = async (key) => {
      lateUploadedKey = key;
      // Dos pasadas previas al PUT dejan la fila inicialmente en ELIMINADO antes de que PUT escriba
      const p1 = await instance.worker.reconciliarObjetosPendientes(
        new Date(raceBaseMs),
        1,
      );
      const p2 = await instance.worker.reconciliarObjetosPendientes(
        new Date(raceBaseMs + 10_000),
        1,
      );
      expect(p1).toBe(1);
      expect(p2).toBe(1);
      // Simular fallo temporal del borrado inmediato tras PUT para probar recuperacion posterior
      instance.storage.failNextDelete = true;
    };

    const racedRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', racedKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen en carrera DELETE->PUT->503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(503);
    expect(racedRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    expect(lateUploadedKey).not.toBe('');
    // Los bytes tardios quedaron escritos tras el fallo temporal del borrado inmediato
    expect(instance.storage.has(lateUploadedKey)).toBe(true);

    const listAfterRace = await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes`)
      .expect(200);
    expect(listAfterRace.body).toEqual([]);

    // Un ciclo posterior de reconciliacion detecta el objeto re-armado, retira los bytes y marca ELIMINADO
    const cleanupLate = await instance.worker.reconciliarObjetosPendientes(
      new Date(raceBaseMs + 30_000),
      1,
    );
    expect(cleanupLate).toBe(1);
    expect(instance.storage.has(lateUploadedKey)).toBe(false);

    // #1B: orden DELETE (pasada 1) -> PUT tardio -> caida de la API antes de confirmar.
    // La pasada 2 tras la ventana de gracia retira los bytes tardios sin intervencion de la API.
    const crashObjId = randomUUID();
    const crashKey = `enunciados/${paraleloPropio}/crash/${crashObjId}.pdf`;
    const crashBaseMs = Date.now() + 900_000;
    instance.databaseService
      .getConnection()
      .prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'application/pdf', ?, ?, 'PENDIENTE', ?, NULL, NULL)`,
      )
      .run(
        crashObjId,
        crashKey,
        SAMPLE_PDF.length,
        'c'.repeat(64),
        new Date(crashBaseMs - 60_000).toISOString(),
      );

    expect(
      await instance.worker.reconciliarObjetosPendientes(
        new Date(crashBaseMs),
        1,
      ),
    ).toBe(1);
    // PUT tardio aterriza despues de la pasada 1 y la API se cae antes de confirmar
    const tmpLatePath = join(tempDir, 'late-put-crash.pdf');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(tmpLatePath, SAMPLE_PDF);
    await instance.storage.putObjectFromFile({
      key: crashKey,
      filePath: tmpLatePath,
      contentType: 'application/pdf',
      contentLength: SAMPLE_PDF.length,
    });
    expect(instance.storage.has(crashKey)).toBe(true);

    // Pasada 2 retira los bytes tardios y cierra la fila como ELIMINADO
    expect(
      await instance.worker.reconciliarObjetosPendientes(
        new Date(crashBaseMs + 10_000),
        1,
      ),
    ).toBe(1);
    expect(instance.storage.has(crashKey)).toBe(false);

    // #1C: subida tardia con resultado ambiguo (dos pasadas marcan ELIMINADO, S3 guarda bytes
    // pero la respuesta del PUT se pierde y lanza ObjectStorageUnavailableError).
    // Debe devolver 503, dejar la clave libre, re-armar objeto_privado en PENDIENTE con
    // reconciliacion_en poblado (excluyendo confirmacion) y limpiar los bytes aunque el primer
    // intento de borrado en reconciliacion falle transitoriamente.
    const ambiguousKey = randomUUID();
    let ambiguousObjectKey = '';
    const ambiguousBaseMs = Date.now() + 1_100_000;
    instance.storage.onBeforePut = async (key) => {
      ambiguousObjectKey = key;
      expect(
        await instance.worker.reconciliarObjetosPendientes(
          new Date(ambiguousBaseMs),
          1,
        ),
      ).toBe(1);
      expect(
        await instance.worker.reconciliarObjetosPendientes(
          new Date(ambiguousBaseMs + 10_000),
          1,
        ),
      ).toBe(1);
    };
    instance.storage.onAfterPut = () => {
      throw new ObjectStorageUnavailableError(
        'Respuesta perdida tras persistir los bytes en S3.',
      );
    };

    const ambiguousRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', ambiguousKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen con respuesta perdida tras PUT')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(503);
    expect(ambiguousRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    expect(ambiguousObjectKey).not.toBe('');
    expect(instance.storage.has(ambiguousObjectKey)).toBe(true);

    const ambiguousRow = instance.databaseService
      .getConnection()
      .prepare(
        'SELECT id, estado, reconciliacion_en FROM objeto_privado WHERE clave_almacenamiento = ?',
      )
      .get(ambiguousObjectKey) as {
      id: string;
      estado: string;
      reconciliacion_en: string | null;
    };
    expect(ambiguousRow.estado).toBe('PENDIENTE');
    expect(ambiguousRow.reconciliacion_en).not.toBeNull();

    // La exclusion de confirmacion se preserva sobre el objeto re-armado
    const repoForAmbiguous = instance.app.get<ExamenesRepositoryPort>(
      EXAMENES_REPOSITORY_PORT,
    );
    expect(
      repoForAmbiguous.confirmarExamenConTrabajo({
        docenteId: SEED_IDS.personas.docenteUno,
        paraleloId: paraleloPropio,
        elementoId: elementoCalculoAId,
        idempotencyKey: randomUUID(),
        huellaSolicitud: 'd'.repeat(64),
        objetoEnunciadoId: ambiguousRow.id,
        examenId: randomUUID(),
        trabajoId: randomUUID(),
        titulo: 'Intento tardio invalido',
        puntajeMaximo: 100,
        maxIntentos: 3,
        ahoraIso: new Date().toISOString(),
      }),
    ).toEqual({ resultado: 'OBJETO_EXPIRADO' });

    // Reenviar con la misma Idempotency-Key confirma un nuevo examen sin conflicto
    const retriedAmbiguous = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', ambiguousKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen con respuesta perdida tras PUT')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);
    expect(retriedAmbiguous.body.id).toBeTruthy();

    // Si falla el primer borrado en reconciliacion, sigue PENDIENTE y se reintenta en el ciclo siguiente
    instance.storage.failNextDelete = true;
    expect(
      await instance.worker.reconciliarObjetosPendientes(
        new Date(ambiguousBaseMs + 30_000),
        1,
      ),
    ).toBe(0);
    expect(instance.storage.has(ambiguousObjectKey)).toBe(true);

    expect(
      await instance.worker.reconciliarObjetosPendientes(
        new Date(ambiguousBaseMs + 40_000),
        1,
      ),
    ).toBe(1);
    expect(instance.storage.has(ambiguousObjectKey)).toBe(false);

    const ambiguousRowFinal = instance.databaseService
      .getConnection()
      .prepare('SELECT estado FROM objeto_privado WHERE id = ?')
      .get(ambiguousRow.id) as { estado: string };
    expect(ambiguousRowFinal.estado).toBe('ELIMINADO');

    // Reenviar con la MISMA Idempotency-Key de #1A ahora confirma y el original descarga 200
    const retriedRes = await docenteUno
      .post(`/api/paralelos/${paraleloPropio}/examenes`)
      .set('Idempotency-Key', racedKey)
      .field('elementoId', elementoCalculoAId)
      .field('titulo', 'Examen en carrera DELETE->PUT->503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);
    const confirmedExamId = retriedRes.body.id as string;

    // Reconciliar despues de confirmado NO toca ni borra el objeto confirmado
    const cleanedAfterConfirm = await instance.worker.reconciliarObjetosPendientes(
      new Date(Date.now() + 1_200_000),
      1,
    );
    expect(cleanedAfterConfirm).toBe(0);
    await docenteUno
      .get(`/api/paralelos/${paraleloPropio}/examenes/${confirmedExamId}/enunciado`)
      .expect(200);

    // #4: lease vencido SIN que otro worker robe el token NO puede renovar ni publicar/fallar
    const repo = instance.app.get<ExamenesRepositoryPort>(
      EXAMENES_REPOSITORY_PORT,
    );
    const claimTime = new Date(Date.now() + 1_000);
    const claimed = repo.reclamarSiguienteTrabajoReferencia(
      claimTime.toISOString(),
      10,
    );
    expect(claimed).not.toBeNull();
    const afterExpiryIso = new Date(claimTime.getTime() + 15_000).toISOString();

    expect(
      repo.renovarLeaseTrabajo(
        claimed!.trabajoId,
        claimed!.leaseToken,
        60,
        afterExpiryIso,
      ),
    ).toBe(false);
    expect(
      repo.completarTrabajoReferenciaLista({
        trabajoId: claimed!.trabajoId,
        leaseToken: claimed!.leaseToken,
        examenId: claimed!.examenId,
        referenciaId: randomUUID(),
        objetoEnunciadoId: claimed!.objetoEnunciadoId,
        enunciadoSha256: claimed!.enunciadoSha256,
        modelo: 'gemini-4-hydrogen',
        ejercicios: [
          { ejercicio: '1', pasos: [{ numero: 1, latex: '1=1' }] },
        ],
        ahoraIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.marcarTrabajoReferenciaIncompleta({
        trabajoId: claimed!.trabajoId,
        leaseToken: claimed!.leaseToken,
        examenId: claimed!.examenId,
        mensaje: 'Ilegible',
        ahoraIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.marcarTrabajoReferenciaFallida({
        trabajoId: claimed!.trabajoId,
        leaseToken: claimed!.leaseToken,
        examenId: claimed!.examenId,
        codigo: 'DEPENDENCIA_TEMPORAL',
        mensaje: 'Timeout',
        intentos: claimed!.intentos,
        maxIntentos: claimed!.maxIntentos,
        ahoraIso: afterExpiryIso,
      }),
    ).toBe(false);

    // #5: contencion transitoria SQLITE_BUSY en POST .../reintentos devuelve 503 DEPENDENCIA_NO_DISPONIBLE
    const appDb = instance.databaseService.getConnection();
    appDb.pragma('busy_timeout = 10');
    const blockerDb = openSqliteDatabase(databasePath);
    try {
      blockerDb.exec('BEGIN IMMEDIATE');
      const busyRes = await docenteUno
        .post(
          `/api/paralelos/${paraleloPropio}/examenes/${confirmedExamId}/reintentos`,
        )
        .expect(503);
      expect(
        validateResponseAgainstOpenApi({
          doc: candidateDoc,
          method: 'post',
          routePath: '/api/paralelos/{id}/examenes/{examenId}/reintentos',
          statusCode: 503,
          body: busyRes.body,
        }),
      ).toEqual([]);
      expect(busyRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    } finally {
      blockerDb.exec('ROLLBACK');
      blockerDb.close();
      appDb.pragma('busy_timeout = 5000');
    }
  });

  it('regresion #2: el binario compilado dist/worker.main.js permanece vivo en cola vacia y procesa un trabajo nuevo', async () => {
    const distWorkerPath = resolve(process.cwd(), 'dist/worker.main.js');
    expect(existsSync(distWorkerPath)).toBe(true);

    const workerDbPath = join(tempDir, 'worker-live.sqlite');
    const setupDb = openSqliteDatabase(workerDbPath);
    let liveElemId: string;
    try {
      runMigrations(setupDb);
      seedDemoData(setupDb);
      liveElemId = randomUUID();
      setupDb
        .prepare(
          `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
           VALUES (?, ?, 'Limites', 'limites', ?)`,
        )
        .run(liveElemId, SEED_IDS.paralelos.calculoA, new Date().toISOString());
    } finally {
      setupDb.close();
    }

    const child = spawn(process.execPath, [distWorkerPath], {
      cwd: tempDir,
      env: {
        PATH: process.env['PATH'],
        SYSTEMROOT: process.env['SYSTEMROOT'],
        NODE_ENV: 'development',
        PORT: '3000',
        DATABASE_PATH: workerDbPath,
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        SESSION_SECRET: 'secreto-worker-live',
        GOOGLE_CLIENT_ID: '0000-worker.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'GOCSPX-worker',
        GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
        SESSION_COOKIE_SECURE: 'false',
        S3_ENDPOINT: 'http://127.0.0.1:1',
        S3_BUCKET: 'magnalia-privado',
        S3_ACCESS_KEY_ID: 'worker-test',
        S3_SECRET_ACCESS_KEY: 'worker-test',
        WORKER_POLL_INTERVAL_MS: '150',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    try {
      // Esperar arranque del worker
      const startedDeadline = Date.now() + 8_000;
      while (!stdout.includes('trabajador_iniciado')) {
        if (child.exitCode !== null) {
          throw new Error(`El worker salio prematuramente con codigo ${child.exitCode}`);
        }
        if (Date.now() > startedDeadline) {
          throw new Error('Timeout esperando arranque del worker.');
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      // Verificar que permanece vivo durante varios intervalos de sondeo con cola vacia
      await new Promise((r) => setTimeout(r, 600));
      expect(child.exitCode).toBeNull();

      // Encolar un trabajo nuevo en SQLite mientras el worker ya esta corriendo
      const objId = randomUUID();
      const examId = randomUUID();
      const jobId = randomUUID();
      const nowIso = new Date().toISOString();
      const enqueueDb = openSqliteDatabase(workerDbPath);
      try {
        enqueueDb
          .prepare(
            `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
             VALUES (?, ?, 'application/pdf', 32, ?, 'CONFIRMADO', ?, ?, NULL)`,
          )
          .run(objId, `enunciados/test/${examId}/${objId}.pdf`, 'b'.repeat(64), nowIso, nowIso);
        enqueueDb
          .prepare(
            `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
             VALUES (?, ?, ?, ?, 'Trabajo en vivo', 100, 'EN_COLA', ?, ?)`,
          )
          .run(examId, SEED_IDS.paralelos.calculoA, liveElemId, objId, nowIso, nowIso);
        enqueueDb
          .prepare(
            `INSERT INTO trabajo_cola (id, tipo, recurso_id, estado, intentos, max_intentos, disponible_en, creado_en, actualizado_en)
             VALUES (?, 'REFERENCIA_EXAMEN', ?, 'EN_COLA', 0, 3, ?, ?, ?)`,
          )
          .run(jobId, examId, nowIso, nowIso, nowIso);
      } finally {
        enqueueDb.close();
      }

      // Confirmar que el worker vivo reclama y procesa el trabajo nuevo
      const processDeadline = Date.now() + 8_000;
      let attempts = 0;
      while (Date.now() < processDeadline) {
        const inspectDb = openSqliteDatabase(workerDbPath);
        try {
          const row = inspectDb
            .prepare('SELECT intentos, estado FROM trabajo_cola WHERE id = ?')
            .get(jobId) as { intentos: number; estado: string } | undefined;
          if (row && row.intentos >= 1 && row.estado !== 'EN_COLA') {
            attempts = row.intentos;
            break;
          }
        } finally {
          inspectDb.close();
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(attempts).toBe(1);
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise<void>((resolveExit) => {
          child.once('exit', () => resolveExit());
          setTimeout(() => resolveExit(), 3_000);
        });
      }
    }
  }, 15_000);
});
