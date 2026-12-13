import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
import { REGISTERED_MIGRATIONS, runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { BookletsWorkerService } from '../src/modules/booklets/application/booklets-worker.service.js';
import { BOOKLET_STAGE_EXECUTOR_PORT } from '../src/modules/booklets/application/ports/booklet-stage-executor.port.js';
import {
  BOOKLETS_REPOSITORY_PORT,
  type BookletsRepositoryPort,
} from '../src/modules/booklets/application/ports/booklets-repository.port.js';
import { REFERENCE_SOLVER_PORT } from '../src/modules/exams/application/ports/reference-solver.port.js';
import { ReferenceWorkerService } from '../src/modules/exams/application/reference-worker.service.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectStorageUnavailableError,
} from '../src/storage/object-storage.port.js';
import { ControlledBookletExecutor } from './doubles/controlled-booklet-executor.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReferenceSolver } from './doubles/controlled-reference-solver.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const CANDIDATE_021_PATH = resolve(
  process.cwd(),
  '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
);
const publishedContract = JSON.parse(
  readFileSync(resolve('contracts/openapi.json'), 'utf8'),
) as OpenApiDocumentSpec;

const SAMPLE_PDF = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
  'ascii',
);
const PAGE_ONE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('MAGNALIA-PAGINA-UNO-PNG-DISTINGUIBLE', 'ascii'),
]);
const PAGE_TWO_JPG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
  Buffer.from('MAGNALIA-PAGINA-DOS-JPG-DISTINGUIBLE', 'ascii'),
  Buffer.from([0xff, 0xd9]),
]);
const PAGE_THREE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('MAGNALIA-PAGINA-TRES-PNG-DISTINGUIBLE', 'ascii'),
]);

interface MountedTestInstance {
  readonly app: INestApplication;
  readonly storage: InMemoryObjectStorage;
  readonly executor: ControlledBookletExecutor;
  readonly solver: ControlledReferenceSolver;
  readonly bookletsWorker: BookletsWorkerService;
  readonly referenceWorker: ReferenceWorkerService;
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
  process.env['SESSION_SECRET'] = 'secreto-e2e-procesar-cuadernillos';
  process.env['GOOGLE_CLIENT_ID'] =
    '000000000000-e2e-cuadernillos.apps.googleusercontent.com';
  process.env['GOOGLE_CLIENT_SECRET'] = 'GOCSPX-e2e-cuadernillos';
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
  process.env['WORKER_LEASE_SECONDS'] = String(params.workerLeaseSeconds ?? 60);

  const executor = new ControlledBookletExecutor();
  const solver = new ControlledReferenceSolver();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(IDENTITY_PROVIDER_PORT)
    .useClass(ControlledIdentityProvider)
    .overrideProvider(OBJECT_STORAGE_PORT)
    .useValue(params.storage)
    .overrideProvider(REFERENCE_SOLVER_PORT)
    .useValue(solver)
    .overrideProvider(BOOKLET_STAGE_EXECUTOR_PORT)
    .useValue(executor)
    .compile();

  const app = moduleFixture.createNestApplication({ logger: false });
  configureApplication(app);
  await app.init();

  return {
    app,
    storage: params.storage,
    executor,
    solver,
    bookletsWorker: app.get(BookletsWorkerService),
    referenceWorker: app.get(ReferenceWorkerService),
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

describe('Phase 1 durable booklet intake and queue recovery', () => {
  let tempDir: string;
  let databasePath: string;
  let sharedStorage: InMemoryObjectStorage;
  let instance: MountedTestInstance;
  let candidateDoc: OpenApiDocumentSpec;

  const sectionOwned = SEED_IDS.sections.calculusA;
  const otherOwnedSection = SEED_IDS.sections.calculusB;
  const sectionForeign = SEED_IDS.sections.calculusC;

  let itemId: string;
  let examWithScaleId: string;
  let examWithoutScaleId: string;
  let examForeignId: string;
  let enrollmentOwnId: string;
  let enrollmentOtherSectionId: string;

  beforeAll(() => {
    candidateDoc = JSON.parse(
      readFileSync(CANDIDATE_021_PATH, 'utf8'),
    ) as OpenApiDocumentSpec;
  });

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'magnalia-cuadernillos-e2e-'));
    databasePath = join(tempDir, 'cuadernillos.sqlite');
    sharedStorage = new InMemoryObjectStorage();

    const db = openSqliteDatabase(databasePath);
    try {
      runMigrations(db);
      seedDemoData(db);
      const nowIso = new Date().toISOString();

      itemId = randomUUID();
      const itemForeignId = randomUUID();
      enrollmentOwnId = randomUUID();
      enrollmentOtherSectionId = randomUUID();

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Integrales', 'integrales', ?)`,
      ).run(itemId, sectionOwned, nowIso);
      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Vectores', 'vectores', ?)`,
      ).run(itemForeignId, sectionForeign, nowIso);

      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        enrollmentOwnId,
        sectionOwned,
        SEED_IDS.people.studentWithoutAccess,
        nowIso,
      );
      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        enrollmentOtherSectionId,
        otherOwnedSection,
        SEED_IDS.people.studentWithoutAccess,
        nowIso,
      );

      const objExam1 = randomUUID();
      const objExam2 = randomUUID();
      const objExamForeign = randomUUID();
      examWithScaleId = randomUUID();
      examWithoutScaleId = randomUUID();
      examForeignId = randomUUID();

      const insertObj = db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'application/pdf', ?, ?, 'CONFIRMADO', ?, ?, NULL)`,
      );
      insertObj.run(
        objExam1,
        `enunciados/${sectionOwned}/${examWithScaleId}/${objExam1}.pdf`,
        SAMPLE_PDF.length,
        '1'.repeat(64),
        nowIso,
        nowIso,
      );
      insertObj.run(
        objExam2,
        `enunciados/${sectionOwned}/${examWithoutScaleId}/${objExam2}.pdf`,
        SAMPLE_PDF.length,
        '2'.repeat(64),
        nowIso,
        nowIso,
      );
      insertObj.run(
        objExamForeign,
        `enunciados/${sectionForeign}/${examForeignId}/${objExamForeign}.pdf`,
        SAMPLE_PDF.length,
        '3'.repeat(64),
        nowIso,
        nowIso,
      );

      const insertExam = db.prepare(
        `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, ?, ?, 'EN_COLA', ?, ?)`,
      );
      insertExam.run(
        examWithScaleId,
        sectionOwned,
        itemId,
        objExam1,
        'Primer Parcial',
        100,
        nowIso,
        nowIso,
      );
      insertExam.run(
        examWithoutScaleId,
        sectionOwned,
        itemId,
        objExam2,
        'Practica sin escala',
        null,
        nowIso,
        nowIso,
      );
      insertExam.run(
        examForeignId,
        sectionForeign,
        itemForeignId,
        objExamForeign,
        'Parcial ajeno',
        50,
        nowIso,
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
    await instance.app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates a durable booklet, serves ordered distinguishable pages, and enforces ownership and validation', async () => {
    const server = instance.app.getHttpServer();
    const baseRoute = `/api/paralelos/${sectionOwned}/examenes/${examWithScaleId}/cuadernillos`;
    const fakeBookletId = randomUUID();

    // All five routes return 401 SESION_REQUERIDA without a session.
    for (const reqPromise of [
      request(server).get(baseRoute),
      request(server).post(baseRoute),
      request(server).get(`${baseRoute}/${fakeBookletId}`),
      request(server).get(`${baseRoute}/${fakeBookletId}/paginas/1`),
      request(server).post(`${baseRoute}/${fakeBookletId}/reintentos`),
    ]) {
      const res = await reqPromise.expect(401);
      expect(res.body.codigo).toBe('SESION_REQUERIDA');
    }

    const teacherOne = request.agent(server);
    const teacherTwo = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);
    await loginAs(teacherTwo, `test:${SEED_EMAILS.teacherTwo}`);

    // Uploading two distinct pages (PNG then JPEG) returns 202 and Location.
    const uploadKey = randomUUID();
    const created = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', uploadKey)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'hoja-1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'hoja-2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);

    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath: '/api/paralelos/{id}/examenes/{examenId}/cuadernillos',
        statusCode: 202,
        body: created.body,
      }),
    ).toEqual([]);
    expect(created.body).toMatchObject({
      inscripcionId: enrollmentOwnId,
      version: 1,
      estado: 'EN_COLA',
    });
    const bookletId = created.body.id as string;
    expect(created.headers['location']).toBe(`${baseRoute}/${bookletId}`);

    // Listing booklets for the exam returns 200.
    const listed = await teacherOne.get(baseRoute).expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath: '/api/paralelos/{id}/examenes/{examenId}/cuadernillos',
        statusCode: 200,
        body: listed.body,
      }),
    ).toEqual([]);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0].id).toBe(bookletId);

    const detail = await teacherOne
      .get(`${baseRoute}/${bookletId}`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedContract,
        method: 'get',
        routePath:
          '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}',
        statusCode: 200,
        body: detail.body,
      }),
    ).toEqual([]);
    expect(detail.body).toMatchObject({
      id: bookletId,
      inscripcionId: enrollmentOwnId,
      version: 1,
      estado: 'EN_COLA',
      paginas: [
        { numero: 1, tipo: 'image/png' },
        { numero: 2, tipo: 'image/jpeg' },
      ],
      transcripcion: [],
      observaciones: [],
      referenciaComparada: null,
      puntajeEstimado: null,
      puntajeMaximo: 100,
      incidencia: [],
      informeDisponible: false,
    });

    // Both page downloads return the exact original bytes with safe headers.
    const page1Res = await teacherOne
      .get(`${baseRoute}/${bookletId}/paginas/1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(page1Res.headers['content-type']).toContain('image/png');
    expect(page1Res.headers['cache-control']).toBe('no-store');
    expect(page1Res.headers['x-content-type-options']).toBe('nosniff');
    expect((page1Res.body as Buffer).equals(PAGE_ONE_PNG)).toBe(true);

    const page2Res = await teacherOne
      .get(`${baseRoute}/${bookletId}/paginas/2`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(page2Res.headers['content-type']).toContain('image/jpeg');
    expect(page2Res.headers['cache-control']).toBe('no-store');
    expect(page2Res.headers['x-content-type-options']).toBe('nosniff');
    expect((page2Res.body as Buffer).equals(PAGE_TWO_JPG)).toBe(true);

    // An exam without a scale returns puntajeMaximo: null in the detail.
    const createdNoScale = await teacherOne
      .post(
        `/api/paralelos/${sectionOwned}/examenes/${examWithoutScaleId}/cuadernillos`,
      )
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(202);
    const detailNoScale = await teacherOne
      .get(
        `/api/paralelos/${sectionOwned}/examenes/${examWithoutScaleId}/cuadernillos/${createdNoScale.body.id}`,
      )
      .expect(200);
    expect(detailNoScale.body.puntajeMaximo).toBeNull();

    // Invalid page numbers (01, 1e2, 0x1) return 400. Out-of-range pages return 404.
    for (const invalidNum of ['0', '-1', 'abc', '1.5', '01', '1e2', '0x1']) {
      const badNum = await teacherOne
        .get(`${baseRoute}/${bookletId}/paginas/${invalidNum}`)
        .expect(400);
      expect(badNum.body.codigo).toBe('SOLICITUD_INVALIDA');
    }
    const outOfRange = await teacherOne
      .get(`${baseRoute}/${bookletId}/paginas/3`)
      .expect(404);
    expect(outOfRange.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    // An absent resource and a resource owned by another teacher return the same 404.
    const foreignDetail = await teacherTwo
      .get(`${baseRoute}/${bookletId}`)
      .expect(404);
    const missingDetail = await teacherOne
      .get(`${baseRoute}/${randomUUID()}`)
      .expect(404);
    expect(foreignDetail.body).toEqual(missingDetail.body);
    expect(foreignDetail.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    await teacherTwo
      .get(`${baseRoute}/${bookletId}/paginas/1`)
      .expect(404);
    await teacherTwo.get(baseRoute).expect(404);
    await teacherTwo
      .post(`${baseRoute}/${bookletId}/reintentos`)
      .expect(404);

    // Enrollment outside the exam's section returns 404 without creating a booklet.
    const wrongParallelEnr = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOtherSectionId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(404);
    expect(wrongParallelEnr.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    // An exam owned by another teacher returns 404.
    await teacherOne
      .post(
        `/api/paralelos/${sectionForeign}/examenes/${examForeignId}/cuadernillos`,
      )
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(404);

    // Incomplete input or unexpected fields return 400 SOLICITUD_INVALIDA.
    const missingKey = await teacherOne
      .post(baseRoute)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(missingKey.body.codigo).toBe('SOLICITUD_INVALIDA');

    const zeroPages = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .expect(400);
    expect(zeroPages.body.codigo).toBe('SOLICITUD_INVALIDA');

    const extraField = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .field('inesperado', 'valor')
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(extraField.body.codigo).toBe('SOLICITUD_INVALIDA');

    const wrongFileField = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('archivo', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(wrongFileField.body.codigo).toBe('SOLICITUD_INVALIDA');

    // PDF or a MIME and byte mismatch returns 415 TIPO_ARCHIVO_INVALIDO.
    const pdfRejected = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', SAMPLE_PDF, {
        filename: 'doc.pdf',
        contentType: 'application/pdf',
      })
      .expect(415);
    expect(pdfRejected.body.codigo).toBe('TIPO_ARCHIVO_INVALIDO');

    const mimeMismatch = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'falsa.jpg',
        contentType: 'image/jpeg',
      })
      .expect(415);
    expect(mimeMismatch.body.codigo).toBe('TIPO_ARCHIVO_INVALIDO');

    // More than 10 pages returns 413 ARCHIVO_GRANDE.
    let elevenPagesReq = teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId);
    for (let i = 0; i < 11; i += 1) {
      elevenPagesReq = elevenPagesReq.attach('paginas', PAGE_ONE_PNG, {
        filename: `p-${i + 1}.png`,
        contentType: 'image/png',
      });
    }
    const elevenRes = await elevenPagesReq.expect(413);
    expect(elevenRes.body.codigo).toBe('ARCHIVO_GRANDE');

    // A page over 8 MiB returns 413 ARCHIVO_GRANDE.
    const oversizedPhoto = Buffer.concat([
      PAGE_ONE_PNG,
      Buffer.alloc(8 * 1024 * 1024 + 64),
    ]);
    const oversizedPhotoRes = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', oversizedPhoto, {
        filename: 'grande.png',
        contentType: 'image/png',
      })
      .expect(413);
    expect(oversizedPhotoRes.body.codigo).toBe('ARCHIVO_GRANDE');

    // A batch over 48 MiB returns 413 even when its pages meet the individual limits.
    const sevenHalfMiB = Buffer.concat([
      PAGE_ONE_PNG,
      Buffer.alloc(Math.floor(7.5 * 1024 * 1024) - PAGE_ONE_PNG.length),
    ]);
    let batchReq = teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId);
    for (let i = 0; i < 7; i += 1) {
      batchReq = batchReq.attach('paginas', sevenHalfMiB, {
        filename: `lote-${i + 1}.png`,
        contentType: 'image/png',
      });
    }
    const batchOverRes = await batchReq.expect(413);
    expect(batchOverRes.body.codigo).toBe('ARCHIVO_GRANDE');
  }, 20_000);

  it('replays after losing the response, deduplicates concurrent requests, and versions a changed page order', async () => {
    const server = instance.app.getHttpServer();
    const baseRoute = `/api/paralelos/${sectionOwned}/examenes/${examWithScaleId}/cuadernillos`;
    const teacherOne = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);

    // Send two concurrent requests with different keys and identical ordered pages.
    const keyA = randomUUID();
    const keyB = randomUUID();
    const [resA, resB] = await Promise.all([
      teacherOne
        .post(baseRoute)
        .set('Idempotency-Key', keyA)
        .field('inscripcionId', enrollmentOwnId)
        .attach('paginas', PAGE_ONE_PNG, {
          filename: 'p1.png',
          contentType: 'image/png',
        })
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'p2.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202),
      teacherOne
        .post(baseRoute)
        .set('Idempotency-Key', keyB)
        .field('inscripcionId', enrollmentOwnId)
        .attach('paginas', PAGE_ONE_PNG, {
          filename: 'p1.png',
          contentType: 'image/png',
        })
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'p2.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202),
    ]);

    expect(resA.body.id).toBe(resB.body.id);
    expect(resA.body.version).toBe(1);
    expect(resB.body.version).toBe(1);
    expect(resA.headers['location']).toBe(`${baseRoute}/${resA.body.id}`);
    expect(resB.headers['location']).toBe(`${baseRoute}/${resA.body.id}`);

    const db = instance.databaseService.getConnection();
    const countsAfterDedup = {
      booklets: (
        db.prepare('SELECT COUNT(*) AS c FROM cuadernillo').get() as {
          c: number;
        }
      ).c,
      jobs: (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM trabajo_cola WHERE tipo = 'PROCESAR_CUADERNILLO'",
          )
          .get() as { c: number }
      ).c,
    };
    expect(countsAfterDedup).toEqual({ booklets: 1, jobs: 1 });

    // Replaying keyA after losing the 202 returns the same ID, version, and Location.
    const replayA = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', keyA)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    expect(replayA.body.id).toBe(resA.body.id);
    expect(replayA.body.version).toBe(1);
    expect(replayA.headers['location']).toBe(resA.headers['location']);

    // Reusing keyA with a different page order returns 409 CLAVE_REUTILIZADA.
    const conflictOrder = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', keyA)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(409);
    expect(conflictOrder.body.codigo).toBe('CLAVE_REUTILIZADA');

    // Reusing keyA on another exam's route returns 409 CLAVE_REUTILIZADA.
    const conflictRoute = await teacherOne
      .post(
        `/api/paralelos/${sectionOwned}/examenes/${examWithoutScaleId}/cuadernillos`,
      )
      .set('Idempotency-Key', keyA)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(409);
    expect(conflictRoute.body.codigo).toBe('CLAVE_REUTILIZADA');

    // A new key with reversed page order creates version 2 and retains version 1.
    const v2Res = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(202);
    expect(v2Res.body.id).not.toBe(resA.body.id);
    expect(v2Res.body.version).toBe(2);

    // Verify page order in each version against the original bytes.
    const v1Page1 = await teacherOne
      .get(`${baseRoute}/${resA.body.id}/paginas/1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const v2Page1 = await teacherOne
      .get(`${baseRoute}/${v2Res.body.id}/paginas/1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((v1Page1.body as Buffer).equals(PAGE_ONE_PNG)).toBe(true);
    expect((v2Page1.body as Buffer).equals(PAGE_TWO_JPG)).toBe(true);

    // Both versions appear in the exam's list.
    const listBoth = await teacherOne.get(baseRoute).expect(200);
    expect(listBoth.body).toHaveLength(2);
    expect(listBoth.body.map((c: { version: number }) => c.version).sort()).toEqual([
      1, 2,
    ]);
  });

  it('keeps the key reusable after pre-commit failure and handles ambiguous PUTs and SQLITE_BUSY', async () => {
    const server = instance.app.getHttpServer();
    const baseRoute = `/api/paralelos/${sectionOwned}/examenes/${examWithScaleId}/cuadernillos`;
    const teacherOne = request.agent(server);
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);

    // Case A (#3): S3 fails the second page upload while deleteObject is paused.
    // Return 503 immediately, release the key, and let reconciliation remove the first page.
    const retryKey = randomUUID();
    let putCount = 0;
    let releaseDelete!: () => void;
    let deleteCalled = false;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    instance.storage.onBeforeDelete = async () => {
      deleteCalled = true;
      await deleteGate;
    };
    instance.storage.onAfterPut = () => {
      putCount += 1;
      if (putCount === 1) {
        instance.storage.failNextPut = true;
      }
    };

    const failSecondPage = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', retryKey)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(503);
    expect(failSecondPage.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    expect(deleteCalled).toBe(false);
    expect(instance.storage.size()).toBe(1);

    // Release deletion and verify that reconciliation removes the first pending page.
    instance.storage.onBeforeDelete = undefined;
    releaseDelete();
    const cleanedFailedBatch =
      await instance.referenceWorker.reconcilePendingObjects(
        new Date(Date.now() + 600_000),
        1,
      );
    expect(cleanedFailedBatch).toBe(2);
    expect(instance.storage.size()).toBe(0);

    // Retrying the same key now returns 202.
    const recovered = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', retryKey)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    expect(recovered.body.version).toBe(1);

    // Case B: an ambiguous PUT after two reconciliation passes returns 503 and schedules the object for cleanup.
    const ambiguousKey = randomUUID();
    let ambiguousStorageKey = '';
    const raceBaseMs = Date.now() + 600_000;
    instance.storage.onBeforePut = async (key) => {
      ambiguousStorageKey = key;
      await instance.referenceWorker.reconcilePendingObjects(
        new Date(raceBaseMs),
        1,
      );
      await instance.referenceWorker.reconcilePendingObjects(
        new Date(raceBaseMs + 10_000),
        1,
      );
    };
    instance.storage.onAfterPut = () => {
      throw new ObjectStorageUnavailableError(
        'Respuesta perdida tras guardar pagina en S3.',
      );
    };

    const ambiguousRes = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', ambiguousKey)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'p3.png',
        contentType: 'image/png',
      })
      .expect(503);
    expect(ambiguousRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    expect(ambiguousStorageKey).not.toBe('');
    expect(instance.storage.has(ambiguousStorageKey)).toBe(true);

    // A later reconciliation removes the orphan while retaining the confirmed pages of version 1.
    const cleaned = await instance.referenceWorker.reconcilePendingObjects(
      new Date(raceBaseMs + 30_000),
      1,
    );
    expect(cleaned).toBeGreaterThanOrEqual(1);
    expect(instance.storage.has(ambiguousStorageKey)).toBe(false);

    // The reusable ambiguousKey allows uploading version 2.
    const retriedAmbiguous = await teacherOne
      .post(baseRoute)
      .set('Idempotency-Key', ambiguousKey)
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'p3.png',
        contentType: 'image/png',
      })
      .expect(202);
    expect(retriedAmbiguous.body.version).toBe(2);

    // The original version 1 pages remain downloadable.
    await teacherOne
      .get(`${baseRoute}/${recovered.body.id}/paginas/1`)
      .expect(200);
    await teacherOne
      .get(`${baseRoute}/${recovered.body.id}/paginas/2`)
      .expect(200);

    // Case C: transient SQLITE_BUSY on booklet upload returns 503 and leaves the key reusable.
    const busyKey = randomUUID();
    const appDb = instance.databaseService.getConnection();
    appDb.pragma('busy_timeout = 10');
    const blockerDb = openSqliteDatabase(databasePath);
    try {
      blockerDb.exec('BEGIN IMMEDIATE');
      const busyRes = await teacherOne
        .post(baseRoute)
        .set('Idempotency-Key', busyKey)
        .field('inscripcionId', enrollmentOwnId)
        .attach('paginas', PAGE_ONE_PNG, {
          filename: 'p1.png',
          contentType: 'image/png',
        })
        .expect(503);
      expect(busyRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    } finally {
      blockerDb.exec('ROLLBACK');
      blockerDb.close();
      appDb.pragma('busy_timeout = 5000');
    }
  });

  it('recovers a reserved job after restart and expiry, fences late writes, and follows D-07 retries', async () => {
    const baseRoute = `/api/paralelos/${sectionOwned}/examenes/${examWithScaleId}/cuadernillos`;
    const teacherOneA = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOneA, `test:${SEED_EMAILS.teacherOne}`);

    const accepted = await teacherOneA
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    const bookletId = accepted.body.id as string;

    // Stop and restart the process before starting the worker.
    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });

    const teacherOneB = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOneB, `test:${SEED_EMAILS.teacherOne}`);

    // Retrying a queued job returns 202 without duplicating it.
    const retryQueued = await teacherOneB
      .post(`${baseRoute}/${bookletId}/reintentos`)
      .expect(202);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'post',
        routePath:
          '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}/reintentos',
        statusCode: 202,
        body: retryQueued.body,
      }),
    ).toEqual([]);
    expect(retryQueued.body.estado).toBe('EN_COLA');
    expect(retryQueued.headers['location']).toBe(
      `${baseRoute}/${bookletId}`,
    );

    // Worker A claims the job and pauses while holding its lease.
    let releaseStaleWorker!: () => void;
    const staleClaimed = new Promise<void>((resolveReady) => {
      instance.executor.enqueue({
        kind: 'transcription_ready',
        transcripcion: [
          {
            ejercicio: 'Salida tardia obsoleta',
            pagina: 1,
            paso: 1,
            latex: '0 = 999',
            lectura: 'LEGIBLE',
          },
        ],
        onCall: async (input) => {
          // Verify exact page order and absence of personal data.
          expect(input.pages.map((p) => p.number)).toEqual([1, 2]);
          expect(input.pages[0]!.bytes.equals(PAGE_ONE_PNG)).toBe(true);
          expect(input.pages[1]!.bytes.equals(PAGE_TWO_JPG)).toBe(true);
          resolveReady();
          await new Promise<void>((resolveRelease) => {
            releaseStaleWorker = resolveRelease;
          });
        },
      });
    });

    // Worker B recovers the expired reservation and commits the valid result.
    instance.executor.enqueue({
      kind: 'transcription_ready',
      transcripcion: [
        {
          ejercicio: 'Ejercicio 1',
          pagina: 1,
          paso: 1,
          latex: '\\int_0^1 x\\,dx = \\frac{1}{2}',
          lectura: 'LEGIBLE',
        },
      ],
    });

    const claimStartMs = Date.now() + 1_000;
    const stalePromise = instance.bookletsWorker.processNextJob(
      new Date(claimStartMs),
    );
    await staleClaimed;

    // Retrying while TRANSCRIBIENDO returns 202 idempotently.
    const retryInFlight = await teacherOneB
      .post(`${baseRoute}/${bookletId}/reintentos`)
      .expect(202);
    expect(retryInFlight.body.estado).toBe('TRANSCRIBIENDO');
    expect(retryInFlight.headers['location']).toBe(
      `${baseRoute}/${bookletId}`,
    );

    // After lease expiry (+120s), another attempt takes the same job and keeps its version.
    const recoveredOutcome =
      await instance.bookletsWorker.processNextJob(
        new Date(claimStartMs + 120_000),
      );
    expect(recoveredOutcome).toMatchObject({
      processed: true,
      bookletId,
      finalStatus: 'CONSOLIDADO',
    });

    // The expired lease fences the late attempt.
    releaseStaleWorker();
    const staleOutcome = await stalePromise;
    expect(staleOutcome).toMatchObject({
      processed: true,
      bookletId,
      finalStatus: 'DESCARTADO',
    });

    // With the reference still queued, the booklet commits as ESPERA_REFERENCIA under D-07.
    const detailAfterRecovery = await teacherOneB
      .get(`${baseRoute}/${bookletId}`)
      .expect(200);
    expect(detailAfterRecovery.body).toMatchObject({
      id: bookletId,
      version: 1,
      estado: 'ESPERA_REFERENCIA',
      transcripcion: [
        {
          ejercicio: 'Ejercicio 1',
          pagina: 1,
          paso: 1,
          latex: '\\int_0^1 x\\,dx = \\frac{1}{2}',
          lectura: 'LEGIBLE',
        },
      ],
      informeDisponible: false,
    });

    // The original pages survive restart and recovery.
    const page1After = await teacherOneB
      .get(`${baseRoute}/${bookletId}/paginas/1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((page1After.body as Buffer).equals(PAGE_ONE_PNG)).toBe(true);

    // D-07 returns 409 REINTENTO_NO_DISPONIBLE while ESPERA_REFERENCIA.
    const retryWaitRef = await teacherOneB
      .post(`${baseRoute}/${bookletId}/reintentos`)
      .expect(409);
    expect(retryWaitRef.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // D-07 covers retryable failures, exhausted attempts, and lease expiry without a competing claimant.
    const secondBooklet = await teacherOneB
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'v2.png',
        contentType: 'image/png',
      })
      .expect(202);
    const secondId = secondBooklet.body.id as string;

    // The first temporary failure is retryable and the retry returns 202.
    instance.executor.enqueue({
      kind: 'temporary_failure',
      mensaje: 'Proveedor temporalmente saturado.',
    });
    expect(
      await instance.bookletsWorker.processNextJob(),
    ).toMatchObject({
      processed: true,
      bookletId: secondId,
      finalStatus: 'FALLIDO',
    });

    const failedDetail1 = await teacherOneB
      .get(`${baseRoute}/${secondId}`)
      .expect(200);
    expect(failedDetail1.body).toMatchObject({
      estado: 'FALLIDO',
      incidencia: [
        {
          codigo: 'DEPENDENCIA_TEMPORAL',
          reintentable: true,
        },
      ],
    });

    const retryAccepted = await teacherOneB
      .post(`${baseRoute}/${secondId}/reintentos`)
      .expect(202);
    expect(retryAccepted.body.estado).toBe('EN_COLA');

    // The second failure is retryable. The third exhausts attempts and returns 409.
    instance.executor.enqueue({
      kind: 'temporary_failure',
      mensaje: 'Segundo fallo temporal.',
    });
    await instance.bookletsWorker.processNextJob();
    await teacherOneB.post(`${baseRoute}/${secondId}/reintentos`).expect(202);

    instance.executor.enqueue({
      kind: 'temporary_failure',
      codigo: 'RESULTADO_INVALIDO',
      mensaje: 'Tercer fallo, tope agotado.',
    });
    await instance.bookletsWorker.processNextJob();

    const exhaustedDetail = await teacherOneB
      .get(`${baseRoute}/${secondId}`)
      .expect(200);
    expect(exhaustedDetail.body).toMatchObject({
      estado: 'FALLIDO',
      incidencia: [
        {
          codigo: 'RESULTADO_INVALIDO',
          reintentable: false,
        },
      ],
    });
    const retryExhausted = await teacherOneB
      .post(`${baseRoute}/${secondId}/reintentos`)
      .expect(409);
    expect(retryExhausted.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // An expired lease alone prevents renewal and finalization.
    const thirdBooklet = await teacherOneB
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'v3.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    const repo = instance.app.get<BookletsRepositoryPort>(
      BOOKLETS_REPOSITORY_PORT,
    );
    const claimTime = new Date(Date.now() + 1_000);
    const claimed = repo.claimNextBookletJob(
      claimTime.toISOString(),
      10,
    );
    expect(claimed?.bookletId).toBe(thirdBooklet.body.id);
    const afterExpiryIso = new Date(claimTime.getTime() + 15_000).toISOString();

    expect(
      repo.renewBookletJobLease(
        claimed!.jobId,
        claimed!.leaseToken,
        60,
        afterExpiryIso,
      ),
    ).toBe(false);
    expect(
      repo.finalizeBookletTranscription({
        jobId: claimed!.jobId,
        leaseToken: claimed!.leaseToken,
        bookletId: claimed!.bookletId,
        examId: claimed!.examId,
        transcripcion: [],
        nowIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.markBookletJobForReview({
        jobId: claimed!.jobId,
        leaseToken: claimed!.leaseToken,
        bookletId: claimed!.bookletId,
        codigo: 'LECTURA_DUDOSA',
        mensaje: 'Ilegible',
        reintentable: false,
        nowIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.markBookletJobFailed({
        jobId: claimed!.jobId,
        leaseToken: claimed!.leaseToken,
        bookletId: claimed!.bookletId,
        codigo: 'DEPENDENCIA_TEMPORAL',
        mensaje: 'Timeout',
        attempts: claimed!.attempts,
        maxAttempts: claimed!.maxAttempts,
        nowIso: afterExpiryIso,
      }),
    ).toBe(false);

    // Restart with a job already in PROCESANDO and holding a lease.
    // Keep the same SQLite database and storage. Let the lease expire.
    // The restarted process resumes the same version and moves to COMPARANDO when the reference is ready.
    instance.databaseService
      .getConnection()
      .prepare("UPDATE examen SET estado_referencia = 'LISTA' WHERE id = ?")
      .run(examWithScaleId);

    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });

    instance.executor.enqueue({
      kind: 'transcription_ready',
      transcripcion: [
        {
          ejercicio: 'Ejercicio 2',
          pagina: 1,
          paso: 1,
          latex: '2x = 4',
          lectura: 'LEGIBLE',
        },
      ],
    });
    const postCrashRecovery =
      await instance.bookletsWorker.processNextJob(
        new Date(claimTime.getTime() + 20_000),
      );
    expect(postCrashRecovery).toMatchObject({
      processed: true,
      bookletId: thirdBooklet.body.id,
      finalStatus: 'CONSOLIDADO',
    });

    const teacherOneC = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOneC, `test:${SEED_EMAILS.teacherOne}`);

    const detailComparing = await teacherOneC
      .get(`${baseRoute}/${thirdBooklet.body.id}`)
      .expect(200);
    expect(detailComparing.body).toMatchObject({
      id: thirdBooklet.body.id,
      version: 3,
      estado: 'COMPARANDO',
      informeDisponible: false,
    });

    // Retrying an active COMPARANDO job returns 202 idempotently.
    const retryComparing = await teacherOneC
      .post(`${baseRoute}/${thirdBooklet.body.id}/reintentos`)
      .expect(202);
    expect(retryComparing.body.estado).toBe('COMPARANDO');

    // Retrying a completed LISTO booklet returns 409 REINTENTO_NO_DISPONIBLE.
    instance.databaseService
      .getConnection()
      .prepare(
        "UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1 WHERE id = ?",
      )
      .run(thirdBooklet.body.id);
    const retryReady = await teacherOneC
      .post(`${baseRoute}/${thirdBooklet.body.id}/reintentos`)
      .expect(409);
    expect(retryReady.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
  }, 20_000);

  it('covers six-page batch reservations, terminal lease expiry, and deduplication with pending deletion', async () => {
    const baseRoute = `/api/paralelos/${sectionOwned}/examenes/${examWithScaleId}/cuadernillos`;
    const teacherOne = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOne, `test:${SEED_EMAILS.teacherOne}`);

    const makeSixPageReq = (
      agent: ReturnType<typeof request.agent>,
      key: string,
      marker: string,
    ) => {
      let req = agent
        .post(baseRoute)
        .set('Idempotency-Key', key)
        .field('inscripcionId', enrollmentOwnId);
      for (let i = 1; i <= 6; i += 1) {
        const pageBytes = Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from(`${marker}-PAGINA-${i}`, 'ascii'),
        ]);
        req = req.attach('paginas', pageBytes, {
          filename: `p-${i}.png`,
          contentType: 'image/png',
        });
      }
      return req;
    };

    // #1A: Run reconciliation at +330s for six valid pages within the 360s batch reservation.
    // The active reservation prevents cleanup and registration returns 202.
    const batchStartMs = Date.now();
    let claimedAt330 = -1;
    const origPut = instance.storage.putObjectFromFile.bind(instance.storage);
    let interceptedPuts = 0;
    instance.storage.putObjectFromFile = async (putInput) => {
      interceptedPuts += 1;
      if (interceptedPuts === 6) {
        claimedAt330 =
          await instance.referenceWorker.reconcilePendingObjects(
            new Date(batchStartMs + 330_000),
            300,
          );
      }
      await origPut(putInput);
    };

    try {
      const sixPageKey = randomUUID();
      const sixPageOk = await makeSixPageReq(
        teacherOne,
        sixPageKey,
        'LOTE-ACTIVO',
      ).expect(202);
      expect(claimedAt330).toBe(0);
      expect(sixPageOk.body.version).toBe(1);

      // #1B: After the batch reservation expires (+365s), reconciliation claims all six pages.
      // Expiry prevents the late confirmation with a retryable 503. The second pass removes all six objects.
      interceptedPuts = 0;
      let claimedAfterDeadline = 0;
      const expiredBatchStartMs = Date.now();
      instance.storage.putObjectFromFile = async (putInput) => {
        interceptedPuts += 1;
        await origPut(putInput);
        if (interceptedPuts === 6) {
          claimedAfterDeadline =
            await instance.referenceWorker.reconcilePendingObjects(
              new Date(expiredBatchStartMs + 365_000),
              300,
            );
        }
      };

      const expiredKey = randomUUID();
      const expiredRes = await makeSixPageReq(
        teacherOne,
        expiredKey,
        'LOTE-VENCIDO',
      ).expect(503);
      expect(expiredRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
      expect(claimedAfterDeadline).toBe(6);

      // The second pass removes all six expired objects and leaves none pending.
      const pass2Expired =
        await instance.referenceWorker.reconcilePendingObjects(
          new Date(expiredBatchStartMs + 700_000),
          300,
        );
      expect(pass2Expired).toBe(6);
      const pendingLeft = instance.databaseService
        .getConnection()
        .prepare(
          "SELECT COUNT(*) AS total FROM objeto_privado WHERE estado = 'PENDIENTE'",
        )
        .get() as { total: number };
      expect(pendingLeft.total).toBe(0);
    } finally {
      instance.storage.putObjectFromFile = origPut;
    }

    // #3: Concurrent deduplication after upload proceeds while deleteObject is pending.
    let releaseDedupDelete!: () => void;
    let dedupDeleteCalled = false;
    const dedupDeleteGate = new Promise<void>((resolve) => {
      releaseDedupDelete = resolve;
    });
    instance.storage.onBeforeDelete = async () => {
      dedupDeleteCalled = true;
      await dedupDeleteGate;
    };
    const [dedupA, dedupB] = await Promise.all([
      teacherOne
        .post(baseRoute)
        .set('Idempotency-Key', randomUUID())
        .field('inscripcionId', enrollmentOwnId)
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'dup.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202),
      teacherOne
        .post(baseRoute)
        .set('Idempotency-Key', randomUUID())
        .field('inscripcionId', enrollmentOwnId)
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'dup.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202),
    ]);
    expect(dedupA.body.id).toBe(dedupB.body.id);
    expect(dedupDeleteCalled).toBe(false);
    instance.storage.onBeforeDelete = undefined;
    releaseDedupDelete();

    // #2: With max_intentos = 1, lease expiry grants no additional attempts.
    // The job and booklet become nonretryable FALLIDO and retry returns 409.
    // The worker then proceeds to the next job.
    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 1,
      workerLeaseSeconds: 60,
    });
    const teacherOneMax1 = request.agent(instance.app.getHttpServer());
    await loginAs(teacherOneMax1, `test:${SEED_EMAILS.teacherOne}`);

    // Clear previous jobs to isolate exactly two jobs with max_intentos = 1.
    instance.databaseService
      .getConnection()
      .prepare(
        "UPDATE trabajo_cola SET estado = 'COMPLETADO' WHERE tipo = 'PROCESAR_CUADERNILLO'",
      )
      .run();

    const bookletA = await teacherOneMax1
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'a.png',
        contentType: 'image/png',
      })
      .expect(202);
    const bookletB = await teacherOneMax1
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollmentOwnId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'b.png',
        contentType: 'image/png',
      })
      .expect(202);

    const repo = instance.app.get<BookletsRepositoryPort>(
      BOOKLETS_REPOSITORY_PORT,
    );
    const t0 = Date.now() + 1_000;
    // Claim A for its only attempt and simulate a crash without reporting failure.
    const claimA = repo.claimNextBookletJob(
      new Date(t0).toISOString(),
      60,
    );
    expect(claimA?.bookletId).toBe(bookletA.body.id);
    expect(claimA?.attempts).toBe(1);
    expect(claimA?.maxAttempts).toBe(1);

    // Once A's lease expires (+65s), the next claim closes it as terminal FALLIDO.
    // That transaction also claims B.
    const claimNext = repo.claimNextBookletJob(
      new Date(t0 + 65_000).toISOString(),
      60,
    );
    expect(claimNext?.bookletId).toBe(bookletB.body.id);
    expect(claimNext?.attempts).toBe(1);

    // A remains FALLIDO with no lease and one attempt. Retry returns 409.
    const jobA = instance.databaseService
      .getConnection()
      .prepare(
        "SELECT estado, intentos, lease_token, lease_expira_en FROM trabajo_cola WHERE tipo = 'PROCESAR_CUADERNILLO' AND recurso_id = ?",
      )
      .get(bookletA.body.id) as {
      estado: string;
      intentos: number;
      lease_token: string | null;
      lease_expira_en: string | null;
    };
    expect(jobA).toEqual({
      estado: 'FALLIDO',
      intentos: 1,
      lease_token: null,
      lease_expira_en: null,
    });

    const detailA = await teacherOneMax1
      .get(`${baseRoute}/${bookletA.body.id}`)
      .expect(200);
    expect(detailA.body).toMatchObject({
      id: bookletA.body.id,
      estado: 'FALLIDO',
      incidencia: [
        {
          codigo: 'DEPENDENCIA_TEMPORAL',
          reintentable: false,
        },
      ],
    });

    const retryA = await teacherOneMax1
      .post(`${baseRoute}/${bookletA.body.id}/reintentos`)
      .expect(409);
    expect(retryA.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // When B's lease also expires (+130s), the next claim closes B and returns null.
    const afterAllExpired = repo.claimNextBookletJob(
      new Date(t0 + 130_000).toISOString(),
      60,
    );
    expect(afterAllExpired).toBeNull();

    const jobB = instance.databaseService
      .getConnection()
      .prepare(
        "SELECT estado, intentos, lease_token FROM trabajo_cola WHERE tipo = 'PROCESAR_CUADERNILLO' AND recurso_id = ?",
      )
      .get(bookletB.body.id) as {
      estado: string;
      intentos: number;
      lease_token: string | null;
    };
    expect(jobB).toEqual({
      estado: 'FALLIDO',
      intentos: 1,
      lease_token: null,
    });
  }, 20_000);

  it('upgrades the first 008 schema through 009, preserves data and jobs, and reconciles a new upload', async () => {
    const legacy008DbPath = join(tempDir, 'legacy-first-008.sqlite');
    const legacyStorage = new InMemoryObjectStorage();
    const nowIso = new Date().toISOString();

    const legElemId = randomUUID();
    const legEnrId = randomUUID();
    const legExamObjId = randomUUID();
    const legExamId = randomUUID();
    const legBookletObjId = randomUUID();
    const legBookletId = randomUUID();
    const legPageId = randomUUID();
    const legJobId = randomUUID();

    // 1. Create SQLite with migrations 001 through the original 008 without reserva_expira_en.
    const db = openSqliteDatabase(legacy008DbPath);
    try {
      const migrationsUpTo008 = REGISTERED_MIGRATIONS.filter(
        (m) => m.version <= '008',
      );
      const res008 = runMigrations(db, migrationsUpTo008);
      expect(res008.applied).toEqual([
        '001',
        '002',
        '003',
        '004',
        '005',
        '006',
        '007',
        '008',
      ]);
      seedDemoData(db);

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Series', 'series', ?)`,
      ).run(legElemId, sectionOwned, nowIso);
      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        legEnrId,
        sectionOwned,
        SEED_IDS.people.studentWithoutAccess,
        nowIso,
      );
      db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'application/pdf', ?, ?, 'CONFIRMADO', ?, ?, NULL)`,
      ).run(
        legExamObjId,
        `enunciados/${sectionOwned}/${legExamId}/${legExamObjId}.pdf`,
        SAMPLE_PDF.length,
        'a'.repeat(64),
        nowIso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, 'Parcial en 008', 100, 'EN_COLA', ?, ?)`,
      ).run(legExamId, sectionOwned, legElemId, legExamObjId, nowIso, nowIso);
      db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'image/png', ?, ?, 'CONFIRMADO', ?, ?, NULL)`,
      ).run(
        legBookletObjId,
        `cuadernillos/${sectionOwned}/${legExamId}/${legBookletId}/1-${legBookletObjId}.png`,
        PAGE_ONE_PNG.length,
        'b'.repeat(64),
        nowIso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO cuadernillo (id, examen_id, inscripcion_id, version, huella_paginas, estado, puntaje_estimado, transcripcion_json, observaciones_json, incidencia_reintentable, informe_disponible, creado_en, actualizado_en)
         VALUES (?, ?, ?, 1, ?, 'EN_COLA', NULL, '[]', '[]', 0, 0, ?, ?)`,
      ).run(legBookletId, legExamId, legEnrId, 'c'.repeat(64), nowIso, nowIso);
      db.prepare(
        `INSERT INTO cuadernillo_pagina (id, cuadernillo_id, numero, objeto_id, creado_en)
         VALUES (?, ?, 1, ?, ?)`,
      ).run(legPageId, legBookletId, legBookletObjId, nowIso);
      db.prepare(
        `INSERT INTO trabajo_cola (id, tipo, recurso_id, estado, intentos, max_intentos, disponible_en, creado_en, actualizado_en)
         VALUES (?, 'PROCESAR_CUADERNILLO', ?, 'EN_COLA', 0, 3, ?, ?, ?)`,
      ).run(legJobId, legBookletId, nowIso, nowIso, nowIso);

      // 2. Run the full migrator to apply migrations after 008.
      const upgraded = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgraded).toEqual({
        applied: ['009', '010', '011', '012', '013'],
        skipped: ['001', '002', '003', '004', '005', '006', '007', '008'],
      });
    } finally {
      db.close();
    }

    // 3. Start the application and verify 202, data preservation, and reconciliation.
    const upgradedInstance = await mountTestInstance({
      databasePath: legacy008DbPath,
      storage: legacyStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });
    try {
      const teacher = request.agent(upgradedInstance.app.getHttpServer());
      await loginAs(teacher, `test:${SEED_EMAILS.teacherOne}`);

      const route = `/api/paralelos/${sectionOwned}/examenes/${legExamId}/cuadernillos`;
      const existingBefore = await teacher.get(route).expect(200);
      expect(existingBefore.body).toHaveLength(1);
      expect(existingBefore.body[0].id).toBe(legBookletId);

      const newUpload = await teacher
        .post(route)
        .set('Idempotency-Key', randomUUID())
        .field('inscripcionId', legEnrId)
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'nueva.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202);
      expect(newUpload.body.version).toBe(2);

      // Shared reconciliation succeeds and leaves confirmed records untouched.
      const cleaned =
        await upgradedInstance.referenceWorker.reconcilePendingObjects(
          new Date(Date.now() + 600_000),
          1,
        );
      expect(cleaned).toBe(0);

      // The preexisting 008 job stays in trabajo_cola.
      const oldJob = upgradedInstance.databaseService
        .getConnection()
        .prepare('SELECT id, estado FROM trabajo_cola WHERE id = ?')
        .get(legJobId) as { id: string; estado: string } | undefined;
      expect(oldJob).toEqual({ id: legJobId, estado: 'EN_COLA' });
    } finally {
      await upgradedInstance.app.close();
    }
  }, 15_000);
});
