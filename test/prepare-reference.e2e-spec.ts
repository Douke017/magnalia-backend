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
  EXAMS_REPOSITORY_PORT,
  type ExamsRepositoryPort,
} from '../src/modules/exams/application/ports/exams-repository.port.js';
import { REFERENCE_SOLVER_PORT } from '../src/modules/exams/application/ports/reference-solver.port.js';
import { ReferenceWorkerService } from '../src/modules/exams/application/reference-worker.service.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectStorageUnavailableError,
} from '../src/storage/object-storage.port.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReferenceSolver } from './doubles/controlled-reference-solver.js';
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
  readonly solver: ControlledReferenceSolver;
  readonly storage: InMemoryObjectStorage;
  readonly worker: ReferenceWorkerService;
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

  const solver = new ControlledReferenceSolver();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(IDENTITY_PROVIDER_PORT)
    .useClass(ControlledIdentityProvider)
    .overrideProvider(REFERENCE_SOLVER_PORT)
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
    worker: app.get(ReferenceWorkerService),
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

describe('Phase 1 private exam statements and LaTeX reference solutions', () => {
  let tempDir: string;
  let databasePath: string;
  let sharedStorage: InMemoryObjectStorage;
  let instance: MountedTestInstance;
  let candidateDoc: OpenApiDocumentSpec;
  let itemCalculusAId: string;
  let itemOtherSectionId: string;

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

      itemCalculusAId = randomUUID();
      itemOtherSectionId = randomUUID();
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        itemCalculusAId,
        SEED_IDS.sections.calculusA,
        'Integrales definidas',
        'integrales definidas',
        nowIso,
      );

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        itemOtherSectionId,
        SEED_IDS.sections.calculusB,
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

  it('uploads and downloads PDF, PNG, and JPEG statements, enforces safe headers, and validates failure responses', async () => {
    const server = instance.app.getHttpServer();
    const sectionOwned = SEED_IDS.sections.calculusA;
    const otherOwnedSection = SEED_IDS.sections.calculusB;
    const randomExamId = randomUUID();

    // All five operations return 401 without a session.
    const unauthList = await request(server)
      .get(`/api/paralelos/${sectionOwned}/examenes`)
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
      .get(`/api/paralelos/${sectionOwned}/examenes/${randomExamId}/enunciado`)
      .expect(401);
    expect(unauthDownload.body.codigo).toBe('SESION_REQUERIDA');

    const unauthRetry = await request(server)
      .post(`/api/paralelos/${sectionOwned}/examenes/${randomExamId}/reintentos`)
      .expect(401);
    expect(unauthRetry.body.codigo).toBe('SESION_REQUERIDA');

    const teacherOne = request.agent(server);
    const teacherTwo = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);
    await loginAs(teacherTwo, `test:${SEED_EMAILS.teacherTwo}`);

    // Missing Idempotency-Key, invalid puntajeMaximo, or an extra field returns 400.
    const missingKey = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Primer Parcial')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(missingKey.body.codigo).toBe('SOLICITUD_INVALIDA');

    const badScore = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Primer Parcial')
      .field('puntajeMaximo', '0')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(badScore.body.codigo).toBe('SOLICITUD_INVALIDA');

    const extraField = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Primer Parcial')
      .field('campoInesperado', 'valor')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(extraField.body.codigo).toBe('SOLICITUD_INVALIDA');

    // Magic bytes that do not match the declared MIME type return 415.
    const badMagic = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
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

    // A statement larger than 16 MiB returns 413.
    const oversized = Buffer.alloc(16 * 1024 * 1024 + 64, 0x20);
    SAMPLE_PDF.copy(oversized, 0);
    const tooBig = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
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

    // An item in another section returns 404 without creating a job.
    const wrongElement = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemOtherSectionId)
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

    // A valid PDF with empty puntajeMaximo is accepted with a null maximum.
    const createPdfRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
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
      `/api/paralelos/${sectionOwned}/examenes/${pdfExamId}`,
    );
    expect(createPdfRes.body.puntajeMaximo).toBeNull();
    expect(createPdfRes.body.estadoReferencia).toBe('EN_COLA');

    // Valid PNG and JPEG uploads with decimal puntajeMaximo return 202.
    const createPngRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Segundo Parcial PNG')
      .field('puntajeMaximo', '75.5')
      .attach('archivo', SAMPLE_PNG, {
        filename: 'hoja.png',
        contentType: 'image/png',
      })
      .expect(202);
    expect(createPngRes.body.puntajeMaximo).toBe(75.5);

    const createJpgRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Final JPG')
      .attach('archivo', SAMPLE_JPG, {
        filename: 'foto.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    expect(createJpgRes.body.puntajeMaximo).toBeNull();

    // GET /examenes lists the three exams of the owned section.
    const listRes = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes`)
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

    // GET /:examenId returns the queued exam detail.
    const detailRes = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes/${pdfExamId}`)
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

    // GET /:examenId/enunciado returns exact bytes, safe headers, and a safe filename.
    const downloadPdf = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes/${pdfExamId}/enunciado`)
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

    // The second teacher sees the same 404 as for a missing resource.
    const foreignList = await teacherTwo
      .get(`/api/paralelos/${sectionOwned}/examenes`)
      .expect(404);
    const missingList = await teacherTwo
      .get(`/api/paralelos/${randomUUID()}/examenes`)
      .expect(404);
    expect(foreignList.body).toEqual(missingList.body);

    const foreignDetail = await teacherTwo
      .get(`/api/paralelos/${sectionOwned}/examenes/${pdfExamId}`)
      .expect(404);
    const foreignDownload = await teacherTwo
      .get(`/api/paralelos/${sectionOwned}/examenes/${pdfExamId}/enunciado`)
      .expect(404);
    const foreignRetry = await teacherTwo
      .post(`/api/paralelos/${sectionOwned}/examenes/${pdfExamId}/reintentos`)
      .expect(404);
    const wrongSectionDetail = await teacherOne
      .get(`/api/paralelos/${otherOwnedSection}/examenes/${pdfExamId}`)
      .expect(404);
    expect(foreignDetail.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
    expect(foreignDownload.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
    expect(foreignRetry.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
    expect(wrongSectionDetail.body.codigo).toBe('RECURSO_NO_ENCONTRADO');
  });

  it('replays idempotently, rejects reused keys, leaves keys reusable on 503, and reconciles pending objects', async () => {
    const server = instance.app.getHttpServer();
    const teacherOne = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);

    const sectionOwned = SEED_IDS.sections.calculusA;
    const otherOwnedSection = SEED_IDS.sections.algebraA;
    const idempotencyKey = randomUUID();

    // Storage failure before durable persistence returns 503 and leaves the key reusable.
    instance.storage.failNextPut = true;
    const storageFailRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', itemCalculusAId)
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

    // The pending object from the 503 never appears as a confirmed exam.
    const listBeforeRetry = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes`)
      .expect(200);
    expect(listBeforeRetry.body).toEqual([]);

    // Replaying the same upload and key now returns 202.
    const firstAccepted = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen recuperable tras 503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    // Replaying after a lost response returns the same ID and Location and keeps one job.
    const replayAccepted = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', itemCalculusAId)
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

    // Reusing the same key with different data returns 409 CLAVE_REUTILIZADA.
    const conflictPayload = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', itemCalculusAId)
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

    // Reusing the same key on another owned section's route returns 409 CLAVE_REUTILIZADA.
    const conflictRoute = await teacherOne
      .post(`/api/paralelos/${otherOwnedSection}/examenes`)
      .set('Idempotency-Key', idempotencyKey)
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen recuperable tras 503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    expect(conflictRoute.body.codigo).toBe('CLAVE_REUTILIZADA');

    // One reconciliation pass removes the pending object scheduled after the 503.
    // The confirmed object remains intact.
    const pass1Base = Date.now() + 600_000;
    const cleanedPass1 = await instance.worker.reconcilePendingObjects(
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

  it('survives restart, publishes only one fenced reference version, and preserves the statement on transient failure', async () => {
    const sectionOwned = SEED_IDS.sections.calculusA;
    const teacherOneA = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOneA, `test:${SEED_EMAILS.teacherOne}`);

    const accepted = await teacherOneA
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen tras reinicio')
      .field('puntajeMaximo', '100')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    const examId = accepted.body.id as string;

    // Restart the process before starting the worker.
    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });

    // The second instance logs a transient first-attempt failure and retains the statement.
    instance.solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    const firstRun = await instance.worker.processNextJob();
    expect(firstRun).toMatchObject({
      processed: true,
      examId,
      finalStatus: 'FALLIDA',
    });

    const teacherOneB = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOneB, `test:${SEED_EMAILS.teacherOne}`);

    const failedDetail = await teacherOneB
      .get(`/api/paralelos/${sectionOwned}/examenes/${examId}`)
      .expect(200);
    expect(failedDetail.body).toMatchObject({
      id: examId,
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

    // The original statement stays downloadable after a transient failure.
    await teacherOneB
      .get(`/api/paralelos/${sectionOwned}/examenes/${examId}/enunciado`)
      .expect(200);

    // Pause the first worker during a retry until its lease expires.
    // A second worker completes first and its result becomes the only visible version.
    await teacherOneB
      .post(`/api/paralelos/${sectionOwned}/examenes/${examId}/reintentos`)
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
    const staleWorkerPromise = instance.worker.processNextJob(
      new Date(claimStartMs),
    );
    await staleWorkerStarted;

    // Retrying a PROCESANDO job returns 202 without duplicating it.
    const retryInFlight = await teacherOneB
      .post(`/api/paralelos/${sectionOwned}/examenes/${examId}/reintentos`)
      .expect(202);
    expect(retryInFlight.body.estadoReferencia).toBe('PROCESANDO');
    expect(retryInFlight.headers['location']).toBe(
      `/api/paralelos/${sectionOwned}/examenes/${examId}`,
    );

    // The second worker claims after lease expiry (+120s) and completes.
    const winnerOutcome = await instance.worker.processNextJob(
      new Date(claimStartMs + 120_000),
    );
    expect(winnerOutcome).toMatchObject({
      processed: true,
      examId,
      finalStatus: 'LISTA',
    });

    // The expired lease prevents the original worker from writing its late result.
    releaseStaleWorker();
    const staleOutcome = await staleWorkerPromise;
    expect(staleOutcome).toMatchObject({
      processed: true,
      examId,
      finalStatus: 'DESCARTADO',
    });

    const publishedDoc = JSON.parse(readFileSync('contracts/openapi.json', 'utf8')) as OpenApiDocumentSpec;
    const readyDetail = await teacherOneB
      .get(`/api/paralelos/${sectionOwned}/examenes/${examId}`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedDoc,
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
        criterioResultado: null,
        ejercicioId: expect.any(String),
        claveEjercicio: '1',
        clavePadre: null,
        pasos: [{ numero: 1, latex: '\\int_0^1 x\\,dx = \\frac{1}{2}' }],
      },
    ]);
    expect(readyDetail.body.incidencia).toEqual([]);
    // The provider model is recorded in SQLite and omitted from HTTP.
    expect('modelo' in readyDetail.body).toBe(false);

    const refRows = instance.databaseService
      .getConnection()
      .prepare('SELECT id, modelo FROM referencia_examen WHERE examen_id = ?')
      .all(examId) as Array<{ id: string; modelo: string }>;
    expect(refRows).toHaveLength(1);
    expect(refRows[0]?.modelo).toBe('gemini-4-hydrogen-winner');
  });

  it('retries idempotently for queued and active references and returns 409 for terminal states and exhausted attempts', async () => {
    const server = instance.app.getHttpServer();
    const sectionOwned = SEED_IDS.sections.calculusA;
    const teacherOne = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);

    // Retrying EN_COLA returns 202 without a duplicate job, then LISTA returns 409.
    const examA = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen A')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'a.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);

    const retryQueued = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes/${examA.body.id}/reintentos`)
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
      `/api/paralelos/${sectionOwned}/examenes/${examA.body.id}`,
    );

    const jobsA = instance.databaseService
      .getConnection()
      .prepare('SELECT COUNT(*) AS total FROM trabajo_cola WHERE recurso_id = ?')
      .get(examA.body.id) as { total: number };
    expect(jobsA.total).toBe(1);

    await instance.worker.processNextJob();
    const retryWhenReady = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes/${examA.body.id}/reintentos`)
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

    // An illegible statement yields nonretryable REQUIERE_REVISION and returns 409.
    const examB = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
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
    const outcomeB = await instance.worker.processNextJob();
    expect(outcomeB).toMatchObject({
      processed: true,
      finalStatus: 'REQUIERE_REVISION',
    });

    const detailB = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes/${examB.body.id}`)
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
    await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes/${examB.body.id}/reintentos`)
      .expect(409);

    // Exhausting REFERENCE_MAX_ATTEMPTS disables retries and returns 409.
    const examC = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen tope agotado')
      .attach('archivo', SAMPLE_JPG, {
        filename: 'c.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);

    instance.solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    await instance.worker.processNextJob();

    const detailCAfter1 = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes/${examC.body.id}`)
      .expect(200);
    expect(detailCAfter1.body.incidencia[0]?.reintentable).toBe(true);

    // The first retry is within the attempt limit and returns 202.
    await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes/${examC.body.id}/reintentos`)
      .expect(202);

    instance.solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    await instance.worker.processNextJob();

    // The second retry is within the attempt limit and returns 202.
    await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes/${examC.body.id}/reintentos`)
      .expect(202);

    // The third failure reaches max_intentos and disables retries.
    instance.solver.enqueue({ kind: 'RESULTADO_INVALIDO' });
    await instance.worker.processNextJob();

    const detailCExhausted = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes/${examC.body.id}`)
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

    const retryExhausted = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes/${examC.body.id}/reintentos`)
      .expect(409);
    expect(retryExhausted.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
  });

  it('covers exclusive atomic reconciliation, multipart limits, expired leases, and SQLITE_BUSY recovery', async () => {
    const server = instance.app.getHttpServer();
    const sectionOwned = SEED_IDS.sections.calculusA;
    const teacherOne = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);

    // #3: Multer rejects more than three text fields or a value over 4 KiB with 400 SOLICITUD_INVALIDA.
    const tooManyFields = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Parcial')
      .field('puntajeMaximo', '100')
      .field('extra', 'invalido')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(tooManyFields.body.codigo).toBe('SOLICITUD_INVALIDA');

    const hugeField = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'A'.repeat(5000))
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(hugeField.body.codigo).toBe('SOLICITUD_INVALIDA');

    // #1A: DELETE then PUT then 503. Reconciliation completes before S3 writes the bytes
    // The service's immediate deletion also fails transiently).
    // Return 503 with a reusable key and reschedule cleanup with confirmation disabled.
    // A later reconciliation pass must remove the orphaned bytes.
    const racedKey = randomUUID();
    let lateUploadedKey = '';
    const raceBaseMs = Date.now() + 600_000;
    instance.storage.onBeforePut = async (key) => {
      lateUploadedKey = key;
      // Two passes before the PUT initially mark the row ELIMINADO before the PUT writes.
      const p1 = await instance.worker.reconcilePendingObjects(
        new Date(raceBaseMs),
        1,
      );
      const p2 = await instance.worker.reconcilePendingObjects(
        new Date(raceBaseMs + 10_000),
        1,
      );
      expect(p1).toBe(1);
      expect(p2).toBe(1);
      // Simulate a transient error during immediate deletion after the PUT.
      instance.storage.failNextDelete = true;
    };

    const racedRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', racedKey)
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen en carrera DELETE->PUT->503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(503);
    expect(racedRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    expect(lateUploadedKey).not.toBe('');
    // The late PUT leaves bytes after immediate deletion fails transiently.
    expect(instance.storage.has(lateUploadedKey)).toBe(true);

    const listAfterRace = await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes`)
      .expect(200);
    expect(listAfterRace.body).toEqual([]);

    // The next reconciliation finds the rescheduled object, removes its bytes, and marks it ELIMINADO.
    const cleanupLate = await instance.worker.reconcilePendingObjects(
      new Date(raceBaseMs + 30_000),
      1,
    );
    expect(cleanupLate).toBe(1);
    expect(instance.storage.has(lateUploadedKey)).toBe(false);

    // #1B: The first DELETE pass precedes a late PUT and the API stops before confirmation.
    // The second pass after the grace period removes late bytes independently of the API.
    const crashObjId = randomUUID();
    const crashKey = `enunciados/${sectionOwned}/crash/${crashObjId}.pdf`;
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
      await instance.worker.reconcilePendingObjects(
        new Date(crashBaseMs),
        1,
      ),
    ).toBe(1);
    // A late PUT lands after the first pass and the API stops before confirmation.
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

    // The second pass removes late bytes and closes the row as ELIMINADO.
    expect(
      await instance.worker.reconcilePendingObjects(
        new Date(crashBaseMs + 10_000),
        1,
      ),
    ).toBe(1);
    expect(instance.storage.has(crashKey)).toBe(false);

    // #1C: Two passes mark the object ELIMINADO before an ambiguous late upload. S3 writes the bytes
    // The PUT response is lost and throws ObjectStorageUnavailableError).
    // Return 503, release the key, and reschedule the object in PENDIENTE.
    // Set reconciliacion_en to prevent confirmation and remove the bytes even if the first
    // reconciliation deletion attempt fails transiently.
    const ambiguousKey = randomUUID();
    let ambiguousObjectKey = '';
    const ambiguousBaseMs = Date.now() + 1_100_000;
    instance.storage.onBeforePut = async (key) => {
      ambiguousObjectKey = key;
      expect(
        await instance.worker.reconcilePendingObjects(
          new Date(ambiguousBaseMs),
          1,
        ),
      ).toBe(1);
      expect(
        await instance.worker.reconcilePendingObjects(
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

    const ambiguousRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', ambiguousKey)
      .field('elementoId', itemCalculusAId)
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

    // The rescheduled object remains ineligible for confirmation.
    const repoForAmbiguous = instance.app.get<ExamsRepositoryPort>(
      EXAMS_REPOSITORY_PORT,
    );
    expect(
      repoForAmbiguous.confirmExamWithJob({
        teacherId: SEED_IDS.people.teacherOne,
        sectionId: sectionOwned,
        itemId: itemCalculusAId,
        idempotencyKey: randomUUID(),
        requestFingerprint: 'd'.repeat(64),
        statementObjectId: ambiguousRow.id,
        examId: randomUUID(),
        jobId: randomUUID(),
        title: 'Intento tardio invalido',
        maximumScore: 100,
        maxAttempts: 3,
        nowIso: new Date().toISOString(),
      }),
    ).toEqual({ result: 'OBJETO_EXPIRADO' });

    // Replaying the same Idempotency-Key registers a new exam without conflict.
    const retriedAmbiguous = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', ambiguousKey)
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen con respuesta perdida tras PUT')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);
    expect(retriedAmbiguous.body.id).toBeTruthy();

    // A failed first cleanup leaves the object pending for the next reconciliation pass.
    instance.storage.failNextDelete = true;
    expect(
      await instance.worker.reconcilePendingObjects(
        new Date(ambiguousBaseMs + 30_000),
        1,
      ),
    ).toBe(0);
    expect(instance.storage.has(ambiguousObjectKey)).toBe(true);

    expect(
      await instance.worker.reconcilePendingObjects(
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

    // Replaying the Idempotency-Key from #1A now confirms and the original downloads with 200.
    const retriedRes = await teacherOne
      .post(`/api/paralelos/${sectionOwned}/examenes`)
      .set('Idempotency-Key', racedKey)
      .field('elementoId', itemCalculusAId)
      .field('titulo', 'Examen en carrera DELETE->PUT->503')
      .attach('archivo', SAMPLE_PDF, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      })
      .expect(202);
    const confirmedExamId = retriedRes.body.id as string;

    // Reconciliation leaves the confirmed object intact.
    const cleanedAfterConfirm = await instance.worker.reconcilePendingObjects(
      new Date(Date.now() + 1_200_000),
      1,
    );
    expect(cleanedAfterConfirm).toBe(0);
    await teacherOne
      .get(`/api/paralelos/${sectionOwned}/examenes/${confirmedExamId}/enunciado`)
      .expect(200);

    // #4: An expired lease cannot renew or finish the job even without a competing claim.
    const repo = instance.app.get<ExamsRepositoryPort>(
      EXAMS_REPOSITORY_PORT,
    );
    const claimTime = new Date(Date.now() + 1_000);
    const claimed = repo.claimNextReferenceJob(
      claimTime.toISOString(),
      10,
    );
    expect(claimed).not.toBeNull();
    const afterExpiryIso = new Date(claimTime.getTime() + 15_000).toISOString();

    expect(
      repo.renewJobLease(
        claimed!.jobId,
        claimed!.leaseToken,
        60,
        afterExpiryIso,
      ),
    ).toBe(false);
    expect(
      repo.completeReferenceJob({
        jobId: claimed!.jobId,
        leaseToken: claimed!.leaseToken,
        examId: claimed!.examId,
        referenceId: randomUUID(),
        statementObjectId: claimed!.statementObjectId,
        statementSha256: claimed!.statementSha256,
        modelo: 'gemini-4-hydrogen',
        ejercicios: [
          { ejercicio: '1', pasos: [{ numero: 1, latex: '1=1' }] },
        ],
        nowIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.markReferenceJobIncomplete({
        jobId: claimed!.jobId,
        leaseToken: claimed!.leaseToken,
        examId: claimed!.examId,
        mensaje: 'Ilegible',
        nowIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.markReferenceJobFailed({
        jobId: claimed!.jobId,
        leaseToken: claimed!.leaseToken,
        examId: claimed!.examId,
        codigo: 'DEPENDENCIA_TEMPORAL',
        mensaje: 'Timeout',
        attempts: claimed!.attempts,
        maxAttempts: claimed!.maxAttempts,
        nowIso: afterExpiryIso,
      }),
    ).toBe(false);

    // #5: Transient SQLITE_BUSY on the retry route returns 503 DEPENDENCIA_NO_DISPONIBLE.
    const appDb = instance.databaseService.getConnection();
    appDb.pragma('busy_timeout = 10');
    const blockerDb = openSqliteDatabase(databasePath);
    try {
      blockerDb.exec('BEGIN IMMEDIATE');
      const busyRes = await teacherOne
        .post(
          `/api/paralelos/${sectionOwned}/examenes/${confirmedExamId}/reintentos`,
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

  it('keeps the compiled worker alive on an empty queue and processes new work', async () => {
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
        .run(liveElemId, SEED_IDS.sections.calculusA, new Date().toISOString());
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
      // Wait for the worker to start.
      const startedDeadline = Date.now() + 8_000;
      while (!stdout.includes('worker_started')) {
        if (child.exitCode !== null) {
          throw new Error(`El worker salio prematuramente con codigo ${child.exitCode}`);
        }
        if (Date.now() > startedDeadline) {
          throw new Error('Timeout esperando arranque del worker.');
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      // Verify that the worker remains alive across several empty-queue polls.
      await new Promise((r) => setTimeout(r, 600));
      expect(child.exitCode).toBeNull();

      // Enqueue a new SQLite job while the worker is running.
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
          .run(examId, SEED_IDS.sections.calculusA, liveElemId, objId, nowIso, nowIso);
        enqueueDb
          .prepare(
            `INSERT INTO trabajo_cola (id, tipo, recurso_id, estado, intentos, max_intentos, disponible_en, creado_en, actualizado_en)
             VALUES (?, 'REFERENCIA_EXAMEN', ?, 'EN_COLA', 0, 3, ?, ?, ?)`,
          )
          .run(jobId, examId, nowIso, nowIso, nowIso);
      } finally {
        enqueueDb.close();
      }

      // Verify that the running worker claims and processes the new job.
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
