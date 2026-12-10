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
import { CuadernillosWorkerService } from '../src/modules/cuadernillos/application/cuadernillos-worker.service.js';
import { CUADERNILLO_STAGE_EXECUTOR_PORT } from '../src/modules/cuadernillos/application/ports/cuadernillo-stage-executor.port.js';
import {
  CUADERNILLOS_REPOSITORY_PORT,
  type CuadernillosRepositoryPort,
} from '../src/modules/cuadernillos/application/ports/cuadernillos-repository.port.js';
import { REFERENCIA_SOLVER_PORT } from '../src/modules/examenes/application/ports/referencia-solver.port.js';
import { ReferenciaWorkerService } from '../src/modules/examenes/application/referencia-worker.service.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectStorageUnavailableError,
} from '../src/storage/object-storage.port.js';
import { ControlledCuadernilloExecutor } from './doubles/controlled-cuadernillo-executor.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReferenciaSolver } from './doubles/controlled-referencia-solver.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const CANDIDATE_021_PATH = resolve(
  process.cwd(),
  '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
);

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
  readonly executor: ControlledCuadernilloExecutor;
  readonly solver: ControlledReferenciaSolver;
  readonly cuadernillosWorker: CuadernillosWorkerService;
  readonly referenciaWorker: ReferenciaWorkerService;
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

  const executor = new ControlledCuadernilloExecutor();
  const solver = new ControlledReferenciaSolver();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(IDENTITY_PROVIDER_PORT)
    .useClass(ControlledIdentityProvider)
    .overrideProvider(OBJECT_STORAGE_PORT)
    .useValue(params.storage)
    .overrideProvider(REFERENCIA_SOLVER_PORT)
    .useValue(solver)
    .overrideProvider(CUADERNILLO_STAGE_EXECUTOR_PORT)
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
    cuadernillosWorker: app.get(CuadernillosWorkerService),
    referenciaWorker: app.get(ReferenciaWorkerService),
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

describe('Fase 1 · Tarea 3.2: Recepcion durable de cuadernillos y recuperacion de cola (HU-E1-07 y HU-E1-08) (e2e)', () => {
  let tempDir: string;
  let databasePath: string;
  let sharedStorage: InMemoryObjectStorage;
  let instance: MountedTestInstance;
  let candidateDoc: OpenApiDocumentSpec;

  const paraleloPropio = SEED_IDS.paralelos.calculoA;
  const otroParaleloPropio = SEED_IDS.paralelos.calculoB;
  const paraleloAjeno = SEED_IDS.paralelos.calculoC;

  let elementoId: string;
  let examenConEscalaId: string;
  let examenSinEscalaId: string;
  let examenAjenoId: string;
  let inscripcionPropiaId: string;
  let inscripcionOtroParaleloId: string;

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

      elementoId = randomUUID();
      const elementoAjenoId = randomUUID();
      inscripcionPropiaId = randomUUID();
      inscripcionOtroParaleloId = randomUUID();

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Integrales', 'integrales', ?)`,
      ).run(elementoId, paraleloPropio, nowIso);
      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Vectores', 'vectores', ?)`,
      ).run(elementoAjenoId, paraleloAjeno, nowIso);

      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        inscripcionPropiaId,
        paraleloPropio,
        SEED_IDS.personas.estudianteSinAcceso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        inscripcionOtroParaleloId,
        otroParaleloPropio,
        SEED_IDS.personas.estudianteSinAcceso,
        nowIso,
      );

      const objExam1 = randomUUID();
      const objExam2 = randomUUID();
      const objExamAjeno = randomUUID();
      examenConEscalaId = randomUUID();
      examenSinEscalaId = randomUUID();
      examenAjenoId = randomUUID();

      const insertObj = db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'application/pdf', ?, ?, 'CONFIRMADO', ?, ?, NULL)`,
      );
      insertObj.run(
        objExam1,
        `enunciados/${paraleloPropio}/${examenConEscalaId}/${objExam1}.pdf`,
        SAMPLE_PDF.length,
        '1'.repeat(64),
        nowIso,
        nowIso,
      );
      insertObj.run(
        objExam2,
        `enunciados/${paraleloPropio}/${examenSinEscalaId}/${objExam2}.pdf`,
        SAMPLE_PDF.length,
        '2'.repeat(64),
        nowIso,
        nowIso,
      );
      insertObj.run(
        objExamAjeno,
        `enunciados/${paraleloAjeno}/${examenAjenoId}/${objExamAjeno}.pdf`,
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
        examenConEscalaId,
        paraleloPropio,
        elementoId,
        objExam1,
        'Primer Parcial',
        100,
        nowIso,
        nowIso,
      );
      insertExam.run(
        examenSinEscalaId,
        paraleloPropio,
        elementoId,
        objExam2,
        'Practica sin escala',
        null,
        nowIso,
        nowIso,
      );
      insertExam.run(
        examenAjenoId,
        paraleloAjeno,
        elementoAjenoId,
        objExamAjeno,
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

  it('criterio 1: alta durable, detalle completo, descarga de dos paginas distinguibles en orden, acceso ajeno y validaciones 400/401/404/413/415', async () => {
    const server = instance.app.getHttpServer();
    const baseRoute = `/api/paralelos/${paraleloPropio}/examenes/${examenConEscalaId}/cuadernillos`;
    const fakeCuadernilloId = randomUUID();

    // Sin sesion -> 401 SESION_REQUERIDA en las 5 rutas
    for (const reqPromise of [
      request(server).get(baseRoute),
      request(server).post(baseRoute),
      request(server).get(`${baseRoute}/${fakeCuadernilloId}`),
      request(server).get(`${baseRoute}/${fakeCuadernilloId}/paginas/1`),
      request(server).post(`${baseRoute}/${fakeCuadernilloId}/reintentos`),
    ]) {
      const res = await reqPromise.expect(401);
      expect(res.body.codigo).toBe('SESION_REQUERIDA');
    }

    const docenteUno = request.agent(server);
    const docenteDos = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);
    await loginAs(docenteDos, `test:${SEED_EMAILS.docenteDos}`);

    // Alta valida con 2 paginas distinguibles (PNG luego JPG) -> 202 + Location
    const uploadKey = randomUUID();
    const created = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', uploadKey)
      .field('inscripcionId', inscripcionPropiaId)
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
      inscripcionId: inscripcionPropiaId,
      version: 1,
      estado: 'EN_COLA',
    });
    const cuadernilloId = created.body.id as string;
    expect(created.headers['location']).toBe(`${baseRoute}/${cuadernilloId}`);

    // Lista del examen -> 200
    const listed = await docenteUno.get(baseRoute).expect(200);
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
    expect(listed.body[0].id).toBe(cuadernilloId);

    // Detalle del cuadernillo -> 200 con todos los campos requeridos por DetalleCuadernilloFase1
    const detail = await docenteUno
      .get(`${baseRoute}/${cuadernilloId}`)
      .expect(200);
    expect(
      validateResponseAgainstOpenApi({
        doc: candidateDoc,
        method: 'get',
        routePath:
          '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}',
        statusCode: 200,
        body: detail.body,
      }),
    ).toEqual([]);
    expect(detail.body).toMatchObject({
      id: cuadernilloId,
      inscripcionId: inscripcionPropiaId,
      version: 1,
      estado: 'EN_COLA',
      paginas: [
        { numero: 1, tipo: 'image/png' },
        { numero: 2, tipo: 'image/jpeg' },
      ],
      transcripcion: [],
      observaciones: [],
      puntajeEstimado: null,
      puntajeMaximo: 100,
      incidencia: [],
      informeDisponible: false,
    });

    // Descarga de pagina 1 y pagina 2 devuelve bytes originales exactos y cabeceras seguras
    const page1Res = await docenteUno
      .get(`${baseRoute}/${cuadernilloId}/paginas/1`)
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

    const page2Res = await docenteUno
      .get(`${baseRoute}/${cuadernilloId}/paginas/2`)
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

    // Examen sin escala devuelve puntajeMaximo: null en el detalle
    const createdNoScale = await docenteUno
      .post(
        `/api/paralelos/${paraleloPropio}/examenes/${examenSinEscalaId}/cuadernillos`,
      )
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(202);
    const detailNoScale = await docenteUno
      .get(
        `/api/paralelos/${paraleloPropio}/examenes/${examenSinEscalaId}/cuadernillos/${createdNoScale.body.id}`,
      )
      .expect(200);
    expect(detailNoScale.body.puntajeMaximo).toBeNull();

    // Numero de pagina invalido -> 400 (incluye formatos no canonicos 01, 1e2, 0x1); fuera de rango -> 404
    for (const invalidNum of ['0', '-1', 'abc', '1.5', '01', '1e2', '0x1']) {
      const badNum = await docenteUno
        .get(`${baseRoute}/${cuadernilloId}/paginas/${invalidNum}`)
        .expect(400);
      expect(badNum.body.codigo).toBe('SOLICITUD_INVALIDA');
    }
    const outOfRange = await docenteUno
      .get(`${baseRoute}/${cuadernilloId}/paginas/3`)
      .expect(404);
    expect(outOfRange.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    // Acceso ajeno y recurso ausente devuelven 404 identico
    const foreignDetail = await docenteDos
      .get(`${baseRoute}/${cuadernilloId}`)
      .expect(404);
    const missingDetail = await docenteUno
      .get(`${baseRoute}/${randomUUID()}`)
      .expect(404);
    expect(foreignDetail.body).toEqual(missingDetail.body);
    expect(foreignDetail.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    await docenteDos
      .get(`${baseRoute}/${cuadernilloId}/paginas/1`)
      .expect(404);
    await docenteDos.get(baseRoute).expect(404);
    await docenteDos
      .post(`${baseRoute}/${cuadernilloId}/reintentos`)
      .expect(404);

    // Inscripcion fuera del paralelo del examen -> 404 sin crear cuadernillo
    const wrongParallelInsc = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionOtroParaleloId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(404);
    expect(wrongParallelInsc.body.codigo).toBe('RECURSO_NO_ENCONTRADO');

    // Examen ajeno -> 404
    await docenteUno
      .post(
        `/api/paralelos/${paraleloAjeno}/examenes/${examenAjenoId}/cuadernillos`,
      )
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(404);

    // Entrada incompleta / campos inesperados -> 400 SOLICITUD_INVALIDA
    const missingKey = await docenteUno
      .post(baseRoute)
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(missingKey.body.codigo).toBe('SOLICITUD_INVALIDA');

    const zeroPages = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .expect(400);
    expect(zeroPages.body.codigo).toBe('SOLICITUD_INVALIDA');

    const extraField = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .field('inesperado', 'valor')
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(extraField.body.codigo).toBe('SOLICITUD_INVALIDA');

    const wrongFileField = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('archivo', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(wrongFileField.body.codigo).toBe('SOLICITUD_INVALIDA');

    // Tipo invalido (PDF o discrepancia bytes/MIME) -> 415 TIPO_ARCHIVO_INVALIDO
    const pdfRejected = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', SAMPLE_PDF, {
        filename: 'doc.pdf',
        contentType: 'application/pdf',
      })
      .expect(415);
    expect(pdfRejected.body.codigo).toBe('TIPO_ARCHIVO_INVALIDO');

    const mimeMismatch = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'falsa.jpg',
        contentType: 'image/jpeg',
      })
      .expect(415);
    expect(mimeMismatch.body.codigo).toBe('TIPO_ARCHIVO_INVALIDO');

    // Exceso de cantidad (> 10 paginas) -> 413 ARCHIVO_GRANDE
    let elevenPagesReq = docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId);
    for (let i = 0; i < 11; i += 1) {
      elevenPagesReq = elevenPagesReq.attach('paginas', PAGE_ONE_PNG, {
        filename: `p-${i + 1}.png`,
        contentType: 'image/png',
      });
    }
    const elevenRes = await elevenPagesReq.expect(413);
    expect(elevenRes.body.codigo).toBe('ARCHIVO_GRANDE');

    // Exceso de tamano individual (> 8 MiB) -> 413 ARCHIVO_GRANDE
    const oversizedPhoto = Buffer.concat([
      PAGE_ONE_PNG,
      Buffer.alloc(8 * 1024 * 1024 + 64),
    ]);
    const oversizedPhotoRes = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', oversizedPhoto, {
        filename: 'grande.png',
        contentType: 'image/png',
      })
      .expect(413);
    expect(oversizedPhotoRes.body.codigo).toBe('ARCHIVO_GRANDE');

    // Exceso de lote (> 48 MiB con fotos <= 8 MiB y <= 10 fotos: 7 x 7.5 MiB = 52.5 MiB) -> 413 ARCHIVO_GRANDE
    const sevenHalfMiB = Buffer.concat([
      PAGE_ONE_PNG,
      Buffer.alloc(Math.floor(7.5 * 1024 * 1024) - PAGE_ONE_PNG.length),
    ]);
    let batchReq = docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId);
    for (let i = 0; i < 7; i += 1) {
      batchReq = batchReq.attach('paginas', sevenHalfMiB, {
        filename: `lote-${i + 1}.png`,
        contentType: 'image/png',
      });
    }
    const batchOverRes = await batchReq.expect(413);
    expect(batchOverRes.body.codigo).toBe('ARCHIVO_GRANDE');
  }, 20_000);

  it('criterio 2: reenvio tras perder 202, deduplicacion concurrente con claves distintas, cambio de orden crea nueva version y 409 CLAVE_REUTILIZADA', async () => {
    const server = instance.app.getHttpServer();
    const baseRoute = `/api/paralelos/${paraleloPropio}/examenes/${examenConEscalaId}/cuadernillos`;
    const docenteUno = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);

    // Dos solicitudes simultaneas con CLAVES DISTINTAS y las MISMAS paginas en el MISMO orden
    const keyA = randomUUID();
    const keyB = randomUUID();
    const [resA, resB] = await Promise.all([
      docenteUno
        .post(baseRoute)
        .set('Idempotency-Key', keyA)
        .field('inscripcionId', inscripcionPropiaId)
        .attach('paginas', PAGE_ONE_PNG, {
          filename: 'p1.png',
          contentType: 'image/png',
        })
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'p2.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202),
      docenteUno
        .post(baseRoute)
        .set('Idempotency-Key', keyB)
        .field('inscripcionId', inscripcionPropiaId)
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
      cuadernillos: (
        db.prepare('SELECT COUNT(*) AS c FROM cuadernillo').get() as {
          c: number;
        }
      ).c,
      trabajos: (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM trabajo_cola WHERE tipo = 'PROCESAR_CUADERNILLO'",
          )
          .get() as { c: number }
      ).c,
    };
    expect(countsAfterDedup).toEqual({ cuadernillos: 1, trabajos: 1 });

    // Reenvio tras perder la respuesta 202 con keyA -> mismo ID, version y Location
    const replayA = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', keyA)
      .field('inscripcionId', inscripcionPropiaId)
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

    // Reutilizar keyA con distinto orden -> 409 CLAVE_REUTILIZADA
    const conflictOrder = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', keyA)
      .field('inscripcionId', inscripcionPropiaId)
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

    // Reutilizar keyA en otra ruta (otro examen propio) -> 409 CLAVE_REUTILIZADA
    const conflictRoute = await docenteUno
      .post(
        `/api/paralelos/${paraleloPropio}/examenes/${examenSinEscalaId}/cuadernillos`,
      )
      .set('Idempotency-Key', keyA)
      .field('inscripcionId', inscripcionPropiaId)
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

    // Clave nueva con las mismas imagenes en ORDEN INVERTIDO -> crea version 2 y conserva version 1
    const v2Res = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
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

    // Verificar orden preservado en v1 y v2 por sus bytes originales
    const v1Page1 = await docenteUno
      .get(`${baseRoute}/${resA.body.id}/paginas/1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const v2Page1 = await docenteUno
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

    // Ambas versiones coexisten en la lista del examen
    const listBoth = await docenteUno.get(baseRoute).expect(200);
    expect(listBoth.body).toHaveLength(2);
    expect(listBoth.body.map((c: { version: number }) => c.version).sort()).toEqual([
      1, 2,
    ]);
  });

  it('criterio 3: fallo previo al commit deja clave reutilizable (503), maneja PUT ambiguo tras reconciliacion y SQLITE_BUSY', async () => {
    const server = instance.app.getHttpServer();
    const baseRoute = `/api/paralelos/${paraleloPropio}/examenes/${examenConEscalaId}/cuadernillos`;
    const docenteUno = request.agent(server);
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);

    // Caso A (#3): falla S3 al subir la segunda pagina con deleteObject suspendido ->
    // 503 responde inmediatamente sin esperar borrado sincrono, deja clave libre y el reconciliador limpia pagina 1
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

    const failSecondPage = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', retryKey)
      .field('inscripcionId', inscripcionPropiaId)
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

    // Liberar borrado y comprobar que el reconciliador retira la pagina 1 pendiente
    instance.storage.onBeforeDelete = undefined;
    releaseDelete();
    const cleanedFailedBatch =
      await instance.referenciaWorker.reconciliarObjetosPendientes(
        new Date(Date.now() + 600_000),
        1,
      );
    expect(cleanedFailedBatch).toBe(2);
    expect(instance.storage.size()).toBe(0);

    // Reintentar con la MISMA clave ahora tiene exito (202)
    const recovered = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', retryKey)
      .field('inscripcionId', inscripcionPropiaId)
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

    // Caso B: PUT ambiguo tras dos pasadas de reconciliacion -> 503, objeto re-armado y limpiado luego sin afectar confirmados
    const ambiguousKey = randomUUID();
    let ambiguousStorageKey = '';
    const raceBaseMs = Date.now() + 600_000;
    instance.storage.onBeforePut = async (key) => {
      ambiguousStorageKey = key;
      await instance.referenciaWorker.reconciliarObjetosPendientes(
        new Date(raceBaseMs),
        1,
      );
      await instance.referenciaWorker.reconciliarObjetosPendientes(
        new Date(raceBaseMs + 10_000),
        1,
      );
    };
    instance.storage.onAfterPut = () => {
      throw new ObjectStorageUnavailableError(
        'Respuesta perdida tras guardar pagina en S3.',
      );
    };

    const ambiguousRes = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', ambiguousKey)
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'p3.png',
        contentType: 'image/png',
      })
      .expect(503);
    expect(ambiguousRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
    expect(ambiguousStorageKey).not.toBe('');
    expect(instance.storage.has(ambiguousStorageKey)).toBe(true);

    // Un ciclo posterior de reconciliacion limpia el objeto huerfano sin afectar las paginas confirmadas de v1
    const cleaned = await instance.referenciaWorker.reconciliarObjetosPendientes(
      new Date(raceBaseMs + 30_000),
      1,
    );
    expect(cleaned).toBeGreaterThanOrEqual(1);
    expect(instance.storage.has(ambiguousStorageKey)).toBe(false);

    // La clave ambiguousKey sigue libre y permite subir la version 2
    const retriedAmbiguous = await docenteUno
      .post(baseRoute)
      .set('Idempotency-Key', ambiguousKey)
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'p3.png',
        contentType: 'image/png',
      })
      .expect(202);
    expect(retriedAmbiguous.body.version).toBe(2);

    // Las paginas originales de v1 siguen descargando 200
    await docenteUno
      .get(`${baseRoute}/${recovered.body.id}/paginas/1`)
      .expect(200);
    await docenteUno
      .get(`${baseRoute}/${recovered.body.id}/paginas/2`)
      .expect(200);

    // Caso C: contencion transitoria SQLITE_BUSY en POST .../cuadernillos -> 503 con clave libre
    const busyKey = randomUUID();
    const appDb = instance.databaseService.getConnection();
    appDb.pragma('busy_timeout = 10');
    const blockerDb = openSqliteDatabase(databasePath);
    try {
      blockerDb.exec('BEGIN IMMEDIATE');
      const busyRes = await docenteUno
        .post(baseRoute)
        .set('Idempotency-Key', busyKey)
        .field('inscripcionId', inscripcionPropiaId)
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

  it('criterio 4: reinicio real con trabajo reservado, recuperacion tras vencer reserva, fencing contra intento tardio y matriz D-07 de reintentos', async () => {
    const baseRoute = `/api/paralelos/${paraleloPropio}/examenes/${examenConEscalaId}/cuadernillos`;
    const docenteUnoA = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUnoA, `test:${SEED_EMAILS.docenteUno}`);

    const accepted = await docenteUnoA
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'p1.png',
        contentType: 'image/png',
      })
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'p2.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    const cuadernilloId = accepted.body.id as string;

    // Interrumpir / reiniciar completamente el proceso ANTES de ejecutar el trabajador
    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });

    const docenteUnoB = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUnoB, `test:${SEED_EMAILS.docenteUno}`);

    // Reintento en EN_COLA -> 202 idempotente sin duplicar trabajo
    const retryQueued = await docenteUnoB
      .post(`${baseRoute}/${cuadernilloId}/reintentos`)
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
      `${baseRoute}/${cuadernilloId}`,
    );

    // Simular procesador A que reclama el trabajo y se detiene mientras sostiene la reserva
    let releaseStaleWorker!: () => void;
    const staleClaimed = new Promise<void>((resolveReady) => {
      instance.executor.enqueue({
        kind: 'TRANSCRIPCION_LISTA',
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
          // Verificar que las paginas llegaron en orden exacto sin PII
          expect(input.paginas.map((p) => p.numero)).toEqual([1, 2]);
          expect(input.paginas[0]!.bytes.equals(PAGE_ONE_PNG)).toBe(true);
          expect(input.paginas[1]!.bytes.equals(PAGE_TWO_JPG)).toBe(true);
          resolveReady();
          await new Promise<void>((resolveRelease) => {
            releaseStaleWorker = resolveRelease;
          });
        },
      });
    });

    // Procesador B (recuperacion tras vencimiento de reserva) consolidara la salida valida
    instance.executor.enqueue({
      kind: 'TRANSCRIPCION_LISTA',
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
    const stalePromise = instance.cuadernillosWorker.procesarSiguienteTrabajo(
      new Date(claimStartMs),
    );
    await staleClaimed;

    // Mientras esta TRANSCRIBIENDO, POST .../reintentos responde 202 idempotente
    const retryInFlight = await docenteUnoB
      .post(`${baseRoute}/${cuadernilloId}/reintentos`)
      .expect(202);
    expect(retryInFlight.body.estado).toBe('TRANSCRIBIENDO');
    expect(retryInFlight.headers['location']).toBe(
      `${baseRoute}/${cuadernilloId}`,
    );

    // Tras vencer la reserva (+120s), otro intento retoma el MISMO trabajo sin crear otra version
    const recoveredOutcome =
      await instance.cuadernillosWorker.procesarSiguienteTrabajo(
        new Date(claimStartMs + 120_000),
      );
    expect(recoveredOutcome).toMatchObject({
      procesado: true,
      cuadernilloId,
      estadoFinal: 'CONSOLIDADO',
    });

    // El intento tardio con reserva vencida es descartado por fencing
    releaseStaleWorker();
    const staleOutcome = await stalePromise;
    expect(staleOutcome).toMatchObject({
      procesado: true,
      cuadernilloId,
      estadoFinal: 'DESCARTADO',
    });

    // Como la referencia sigue EN_COLA, el cuadernillo consolida en ESPERA_REFERENCIA (D-07)
    const detailAfterRecovery = await docenteUnoB
      .get(`${baseRoute}/${cuadernilloId}`)
      .expect(200);
    expect(detailAfterRecovery.body).toMatchObject({
      id: cuadernilloId,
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

    // Las paginas originales siguen intactas tras reinicio y recuperacion
    const page1After = await docenteUnoB
      .get(`${baseRoute}/${cuadernilloId}/paginas/1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((page1After.body as Buffer).equals(PAGE_ONE_PNG)).toBe(true);

    // D-07: en ESPERA_REFERENCIA, POST .../reintentos devuelve 409 REINTENTO_NO_DISPONIBLE
    const retryWaitRef = await docenteUnoB
      .post(`${baseRoute}/${cuadernilloId}/reintentos`)
      .expect(409);
    expect(retryWaitRef.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // Matriz D-07 de fallos recuperables, agotamiento de tope y lease vencido sin ladron
    const secondBooklet = await docenteUnoB
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'v2.png',
        contentType: 'image/png',
      })
      .expect(202);
    const secondId = secondBooklet.body.id as string;

    // Intento 1 falla temporalmente -> FALLIDO (reintentable: true) -> POST .../reintentos devuelve 202
    instance.executor.enqueue({
      kind: 'FALLO_TEMPORAL',
      mensaje: 'Proveedor temporalmente saturado.',
    });
    expect(
      await instance.cuadernillosWorker.procesarSiguienteTrabajo(),
    ).toMatchObject({
      procesado: true,
      cuadernilloId: secondId,
      estadoFinal: 'FALLIDO',
    });

    const failedDetail1 = await docenteUnoB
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

    const retryAccepted = await docenteUnoB
      .post(`${baseRoute}/${secondId}/reintentos`)
      .expect(202);
    expect(retryAccepted.body.estado).toBe('EN_COLA');

    // Intento 2 falla -> reintentable: true -> reintento 202 -> Intento 3 falla -> tope agotado -> 409
    instance.executor.enqueue({
      kind: 'FALLO_TEMPORAL',
      mensaje: 'Segundo fallo temporal.',
    });
    await instance.cuadernillosWorker.procesarSiguienteTrabajo();
    await docenteUnoB.post(`${baseRoute}/${secondId}/reintentos`).expect(202);

    instance.executor.enqueue({
      kind: 'FALLO_TEMPORAL',
      codigo: 'RESULTADO_INVALIDO',
      mensaje: 'Tercer fallo, tope agotado.',
    });
    await instance.cuadernillosWorker.procesarSiguienteTrabajo();

    const exhaustedDetail = await docenteUnoB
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
    const retryExhausted = await docenteUnoB
      .post(`${baseRoute}/${secondId}/reintentos`)
      .expect(409);
    expect(retryExhausted.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // Verificar lease vencido SIN otro worker: renovacion y consolidaciones rechazadas
    const thirdBooklet = await docenteUnoB
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_TWO_JPG, {
        filename: 'v3.jpg',
        contentType: 'image/jpeg',
      })
      .expect(202);
    const repo = instance.app.get<CuadernillosRepositoryPort>(
      CUADERNILLOS_REPOSITORY_PORT,
    );
    const claimTime = new Date(Date.now() + 1_000);
    const claimed = repo.reclamarSiguienteTrabajoCuadernillo(
      claimTime.toISOString(),
      10,
    );
    expect(claimed?.cuadernilloId).toBe(thirdBooklet.body.id);
    const afterExpiryIso = new Date(claimTime.getTime() + 15_000).toISOString();

    expect(
      repo.renovarLeaseTrabajoCuadernillo(
        claimed!.trabajoId,
        claimed!.leaseToken,
        60,
        afterExpiryIso,
      ),
    ).toBe(false);
    expect(
      repo.consolidarTranscripcionCuadernillo({
        trabajoId: claimed!.trabajoId,
        leaseToken: claimed!.leaseToken,
        cuadernilloId: claimed!.cuadernilloId,
        examenId: claimed!.examenId,
        transcripcion: [],
        ahoraIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.marcarTrabajoCuadernilloRequiereRevision({
        trabajoId: claimed!.trabajoId,
        leaseToken: claimed!.leaseToken,
        cuadernilloId: claimed!.cuadernilloId,
        codigo: 'LECTURA_DUDOSA',
        mensaje: 'Ilegible',
        reintentable: false,
        ahoraIso: afterExpiryIso,
      }),
    ).toBe(false);
    expect(
      repo.marcarTrabajoCuadernilloFallido({
        trabajoId: claimed!.trabajoId,
        leaseToken: claimed!.leaseToken,
        cuadernilloId: claimed!.cuadernilloId,
        codigo: 'DEPENDENCIA_TEMPORAL',
        mensaje: 'Timeout',
        intentos: claimed!.intentos,
        maxIntentos: claimed!.maxIntentos,
        ahoraIso: afterExpiryIso,
      }),
    ).toBe(false);

    // Reinicio real DESPUES de reservar un trabajo (trabajo queda en PROCESANDO con lease):
    // al reiniciar con la misma SQLite y el mismo almacenamiento y vencer la reserva,
    // el nuevo proceso retoma el MISMO trabajo sin duplicar version y consolida COMPARANDO cuando la referencia esta LISTA.
    instance.databaseService
      .getConnection()
      .prepare("UPDATE examen SET estado_referencia = 'LISTA' WHERE id = ?")
      .run(examenConEscalaId);

    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });

    instance.executor.enqueue({
      kind: 'TRANSCRIPCION_LISTA',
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
      await instance.cuadernillosWorker.procesarSiguienteTrabajo(
        new Date(claimTime.getTime() + 20_000),
      );
    expect(postCrashRecovery).toMatchObject({
      procesado: true,
      cuadernilloId: thirdBooklet.body.id,
      estadoFinal: 'CONSOLIDADO',
    });

    const docenteUnoC = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUnoC, `test:${SEED_EMAILS.docenteUno}`);

    const detailComparing = await docenteUnoC
      .get(`${baseRoute}/${thirdBooklet.body.id}`)
      .expect(200);
    expect(detailComparing.body).toMatchObject({
      id: thirdBooklet.body.id,
      version: 3,
      estado: 'COMPARANDO',
      informeDisponible: false,
    });

    // En COMPARANDO (en curso), POST .../reintentos devuelve 202 idempotente
    const retryComparing = await docenteUnoC
      .post(`${baseRoute}/${thirdBooklet.body.id}/reintentos`)
      .expect(202);
    expect(retryComparing.body.estado).toBe('COMPARANDO');

    // En LISTO, POST .../reintentos devuelve 409 REINTENTO_NO_DISPONIBLE
    instance.databaseService
      .getConnection()
      .prepare(
        "UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1 WHERE id = ?",
      )
      .run(thirdBooklet.body.id);
    const retryReady = await docenteUnoC
      .post(`${baseRoute}/${thirdBooklet.body.id}/reintentos`)
      .expect(409);
    expect(retryReady.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
  }, 20_000);

  it('regresion revision 3.2 (#1, #2 y #3): reserva total del lote de 6 paginas, cierre terminal al vencer ultimo lease (max_intentos=1) y deduplicacion sin bloqueo por delete', async () => {
    const baseRoute = `/api/paralelos/${paraleloPropio}/examenes/${examenConEscalaId}/cuadernillos`;
    const docenteUno = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUno, `test:${SEED_EMAILS.docenteUno}`);

    const makeSixPageReq = (
      agent: ReturnType<typeof request.agent>,
      key: string,
      marker: string,
    ) => {
      let req = agent
        .post(baseRoute)
        .set('Idempotency-Key', key)
        .field('inscripcionId', inscripcionPropiaId);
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

    // #1A: 6 paginas validas con reconciliacion ejecutada a +330s (> 300s previos, < 360s plazo real del lote).
    // El reconciliador debe respetar la reserva activa (0 reclamados) y el alta confirma 202.
    const batchStartMs = Date.now();
    let claimedAt330 = -1;
    const origPut = instance.storage.putObjectFromFile.bind(instance.storage);
    let interceptedPuts = 0;
    instance.storage.putObjectFromFile = async (putInput) => {
      interceptedPuts += 1;
      if (interceptedPuts === 6) {
        claimedAt330 =
          await instance.referenciaWorker.reconciliarObjetosPendientes(
            new Date(batchStartMs + 330_000),
            300,
          );
      }
      await origPut(putInput);
    };

    try {
      const sixPageKey = randomUUID();
      const sixPageOk = await makeSixPageReq(
        docenteUno,
        sixPageKey,
        'LOTE-ACTIVO',
      ).expect(202);
      expect(claimedAt330).toBe(0);
      expect(sixPageOk.body.version).toBe(1);

      // #1B: al vencer el plazo real del lote (+365s > 360s), el reconciliador reclama las 6 paginas,
      // impide confirmacion tardia (503 con clave libre) y la pasada 2 limpia los 6 objetos.
      interceptedPuts = 0;
      let claimedAfterDeadline = 0;
      const expiredBatchStartMs = Date.now();
      instance.storage.putObjectFromFile = async (putInput) => {
        interceptedPuts += 1;
        await origPut(putInput);
        if (interceptedPuts === 6) {
          claimedAfterDeadline =
            await instance.referenciaWorker.reconciliarObjetosPendientes(
              new Date(expiredBatchStartMs + 365_000),
              300,
            );
        }
      };

      const expiredKey = randomUUID();
      const expiredRes = await makeSixPageReq(
        docenteUno,
        expiredKey,
        'LOTE-VENCIDO',
      ).expect(503);
      expect(expiredRes.body.codigo).toBe('DEPENDENCIA_NO_DISPONIBLE');
      expect(claimedAfterDeadline).toBe(6);

      // Pasada 2 retira los 6 objetos vencidos y deja 0 pendientes
      const pass2Expired =
        await instance.referenciaWorker.reconciliarObjetosPendientes(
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

    // #3: deduplicacion concurrente tras subir archivos NO queda retenida por un deleteObject pendiente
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
      docenteUno
        .post(baseRoute)
        .set('Idempotency-Key', randomUUID())
        .field('inscripcionId', inscripcionPropiaId)
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'dup.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202),
      docenteUno
        .post(baseRoute)
        .set('Idempotency-Key', randomUUID())
        .field('inscripcionId', inscripcionPropiaId)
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

    // #2: con max_intentos = 1, dejar vencer el lease NO concede intentos adicionales;
    // cierra trabajo y cuadernillo como FALLIDO (reintentable: false), responde 409 en reintentos
    // y continua con el trabajo siguiente sin quedar bloqueado.
    await instance.app.close();
    instance = await mountTestInstance({
      databasePath,
      storage: sharedStorage,
      referenceMaxAttempts: 1,
      workerLeaseSeconds: 60,
    });
    const docenteUnoMax1 = request.agent(instance.app.getHttpServer());
    await loginAs(docenteUnoMax1, `test:${SEED_EMAILS.docenteUno}`);

    // Limpiar trabajos previos para aislar exactamente dos trabajos con max_intentos = 1
    instance.databaseService
      .getConnection()
      .prepare(
        "UPDATE trabajo_cola SET estado = 'COMPLETADO' WHERE tipo = 'PROCESAR_CUADERNILLO'",
      )
      .run();

    const bookletA = await docenteUnoMax1
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_ONE_PNG, {
        filename: 'a.png',
        contentType: 'image/png',
      })
      .expect(202);
    const bookletB = await docenteUnoMax1
      .post(baseRoute)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcionPropiaId)
      .attach('paginas', PAGE_THREE_PNG, {
        filename: 'b.png',
        contentType: 'image/png',
      })
      .expect(202);

    const repo = instance.app.get<CuadernillosRepositoryPort>(
      CUADERNILLOS_REPOSITORY_PORT,
    );
    const t0 = Date.now() + 1_000;
    // Reclamo 1: toma A con intentos = 1 (igual a max_intentos = 1) y simula caida sin reportar fallo
    const claimA = repo.reclamarSiguienteTrabajoCuadernillo(
      new Date(t0).toISOString(),
      60,
    );
    expect(claimA?.cuadernilloId).toBe(bookletA.body.id);
    expect(claimA?.intentos).toBe(1);
    expect(claimA?.maxIntentos).toBe(1);

    // Tras vencer el lease de A (+65s), el siguiente reclamo cierra A como FALLIDO terminal
    // y reclama directamente B en la misma transaccion
    const claimNext = repo.reclamarSiguienteTrabajoCuadernillo(
      new Date(t0 + 65_000).toISOString(),
      60,
    );
    expect(claimNext?.cuadernilloId).toBe(bookletB.body.id);
    expect(claimNext?.intentos).toBe(1);

    // Verificar A: estado FALLIDO, lease borrado, intentos sigue en 1 (nunca 2 ni 3) y reintento -> 409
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

    const detailA = await docenteUnoMax1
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

    const retryA = await docenteUnoMax1
      .post(`${baseRoute}/${bookletA.body.id}/reintentos`)
      .expect(409);
    expect(retryA.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');

    // Al vencer tambien el lease de B (+130s), el siguiente reclamo cierra B y devuelve null (0 trabajos reclamables)
    const afterAllExpired = repo.reclamarSiguienteTrabajoCuadernillo(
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

  it('regresion migracion 009: actualiza una base con la primera 008 asentada, conserva datos/trabajos, confirma nueva carga 202 y ejecuta reconciliacion', async () => {
    const legacy008DbPath = join(tempDir, 'legacy-first-008.sqlite');
    const legacyStorage = new InMemoryObjectStorage();
    const nowIso = new Date().toISOString();

    const legElemId = randomUUID();
    const legInscId = randomUUID();
    const legExamObjId = randomUUID();
    const legExamId = randomUUID();
    const legBookletObjId = randomUUID();
    const legBookletId = randomUUID();
    const legPageId = randomUUID();
    const legJobId = randomUUID();

    // 1. Crear base SQLite aplicando exactamente 001..008 (primera 008, sin reserva_expira_en)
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
      ).run(legElemId, paraleloPropio, nowIso);
      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        legInscId,
        paraleloPropio,
        SEED_IDS.personas.estudianteSinAcceso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'application/pdf', ?, ?, 'CONFIRMADO', ?, ?, NULL)`,
      ).run(
        legExamObjId,
        `enunciados/${paraleloPropio}/${legExamId}/${legExamObjId}.pdf`,
        SAMPLE_PDF.length,
        'a'.repeat(64),
        nowIso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, 'Parcial en 008', 100, 'EN_COLA', ?, ?)`,
      ).run(legExamId, paraleloPropio, legElemId, legExamObjId, nowIso, nowIso);
      db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, ?, 'image/png', ?, ?, 'CONFIRMADO', ?, ?, NULL)`,
      ).run(
        legBookletObjId,
        `cuadernillos/${paraleloPropio}/${legExamId}/${legBookletId}/1-${legBookletObjId}.png`,
        PAGE_ONE_PNG.length,
        'b'.repeat(64),
        nowIso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO cuadernillo (id, examen_id, inscripcion_id, version, huella_paginas, estado, puntaje_estimado, transcripcion_json, observaciones_json, incidencia_reintentable, informe_disponible, creado_en, actualizado_en)
         VALUES (?, ?, ?, 1, ?, 'EN_COLA', NULL, '[]', '[]', 0, 0, ?, ?)`,
      ).run(legBookletId, legExamId, legInscId, 'c'.repeat(64), nowIso, nowIso);
      db.prepare(
        `INSERT INTO cuadernillo_pagina (id, cuadernillo_id, numero, objeto_id, creado_en)
         VALUES (?, ?, 1, ?, ?)`,
      ).run(legPageId, legBookletId, legBookletObjId, nowIso);
      db.prepare(
        `INSERT INTO trabajo_cola (id, tipo, recurso_id, estado, intentos, max_intentos, disponible_en, creado_en, actualizado_en)
         VALUES (?, 'PROCESAR_CUADERNILLO', ?, 'EN_COLA', 0, 3, ?, ?, ?)`,
      ).run(legJobId, legBookletId, nowIso, nowIso, nowIso);

      // 2. Ejecutar migrador completo sobre esa base -> aplica las migraciones posteriores a 008
      const upgraded = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgraded).toEqual({
        applied: ['009', '010', '011'],
        skipped: ['001', '002', '003', '004', '005', '006', '007', '008'],
      });
    } finally {
      db.close();
    }

    // 3. Arrancar la aplicacion sobre la base actualizada y comprobar 202, preservacion y reconciliacion
    const upgradedInstance = await mountTestInstance({
      databasePath: legacy008DbPath,
      storage: legacyStorage,
      referenceMaxAttempts: 3,
      workerLeaseSeconds: 60,
    });
    try {
      const docente = request.agent(upgradedInstance.app.getHttpServer());
      await loginAs(docente, `test:${SEED_EMAILS.docenteUno}`);

      const route = `/api/paralelos/${paraleloPropio}/examenes/${legExamId}/cuadernillos`;
      const existingBefore = await docente.get(route).expect(200);
      expect(existingBefore.body).toHaveLength(1);
      expect(existingBefore.body[0].id).toBe(legBookletId);

      const newUpload = await docente
        .post(route)
        .set('Idempotency-Key', randomUUID())
        .field('inscripcionId', legInscId)
        .attach('paginas', PAGE_TWO_JPG, {
          filename: 'nueva.jpg',
          contentType: 'image/jpeg',
        })
        .expect(202);
      expect(newUpload.body.version).toBe(2);

      // El reconciliador compartido ejecuta sin error y no afecta registros confirmados
      const cleaned =
        await upgradedInstance.referenciaWorker.reconciliarObjetosPendientes(
          new Date(Date.now() + 600_000),
          1,
        );
      expect(cleaned).toBe(0);

      // El trabajo previo de 008 sigue presente en trabajo_cola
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
