import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type Database from 'better-sqlite3';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApplication } from '../src/bootstrap.js';
import {
  DatabaseService,
  openSqliteDatabase,
} from '../src/database/database.service.js';
import {
  REGISTERED_MIGRATIONS,
  runMigrations,
} from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { BookletsWorkerService } from '../src/modules/booklets/application/booklets-worker.service.js';
import {
  BOOKLET_COMPARATOR,
  BOOKLET_REPORT_STORAGE,
  BOOKLET_PIPELINE_REPOSITORY,
  BOOKLET_TRANSCRIBER,
  type BookletReportStorage,
  type BookletPipelineRepository,
} from '../src/modules/booklets/application/ports/booklet-pipeline.port.js';
import {
  BOOKLETS_REPOSITORY_PORT,
  type BookletsRepositoryPort,
} from '../src/modules/booklets/application/ports/booklets-repository.port.js';
import {
  CONFIRM_BOOKLET_REPORT_OBJECT,
  type ConfirmBookletReportObject,
} from '../src/modules/booklets/infrastructure/booklet-pipeline.sqlite.repository.js';
import { REFERENCE_SOLVER_PORT } from '../src/modules/exams/application/ports/reference-solver.port.js';
import { ReferenceWorkerService } from '../src/modules/exams/application/reference-worker.service.js';
import { ExamsSqliteRepository } from '../src/modules/exams/infrastructure/exams.sqlite.repository.js';
import type { ReferenceExercise, ResultCriterion } from '../src/modules/exams/application/types/exams.types.js';
import type { PageStep } from '../src/modules/booklets/application/ports/booklet-pipeline.port.js';
import { REPORT_PDF_GENERATOR_PORT } from '../src/modules/reports/application/ports/report-pdf-generator.port.js';
import { TypstCliCompilerAdapter } from '../src/modules/reports/infrastructure/typst-cli-compiler.adapter.js';
import { OBJECT_STORAGE_PORT } from '../src/storage/object-storage.port.js';
import { ControlledComparison } from './doubles/controlled-comparison.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReportCompiler } from './doubles/controlled-report-compiler.js';
import { ControlledReferenceSolver } from './doubles/controlled-reference-solver.js';
import { ControlledTranscription } from './doubles/controlled-transcription.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const section = SEED_IDS.sections.calculusA;
const exams = `/api/paralelos/${section}/examenes`;
const template =
  '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}';
const publishedContract = JSON.parse(
  readFileSync(resolve('contracts/openapi.json'), 'utf8'),
) as OpenApiDocumentSpec;
const pdf = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
);
const png = (marker: number) =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker]);
const localReplay = process.env['TEST_ANONYMIZED_BOOKLET_REPLAY'];

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((solve) => {
    resolve = solve;
  });
  return { promise, resolve };
}

const sessionCookies = new WeakMap<ReturnType<typeof request.agent>, string>();

async function login(
  app: INestApplication,
  email: string = SEED_EMAILS.teacherOne,
) {
  const agent = request.agent(app.getHttpServer());
  const signIn = await agent.get('/api/auth/google').expect(302);
  const status = new URL(String(signIn.headers['location'])).searchParams.get(
    'state',
  );
  expect(status).toBeTruthy();
  const callback = await agent
    .get('/api/auth/google/callback')
    .query({ code: `test:${email}`, state: status })
    .expect(302);
  const cookie = (callback.headers['set-cookie'] as unknown as string[])
    .find((value) => value.startsWith('sesion_docente='))?.split(';')[0];
  if (cookie) sessionCookies.set(agent, cookie);
  return agent;
}

describe('Booklet transcription, comparison, and PDF processing', () => {
  let app: INestApplication | undefined;
  let db: Database.Database;
  let tempRoot: string;
  let dbPath: string;
  let item: string;
  let enrollment: string;
  let storage: InMemoryObjectStorage;
  let transcriber: ControlledTranscription;
  let comparator: ControlledComparison;
  let solver: ControlledReferenceSolver;
  let compiler: ControlledReportCompiler;
  let objects: Map<string, string>;
  let confirmed: string[];
  let confirmResult: boolean;

  const storeTemporaryReport: BookletReportStorage['storeTemporaryReport'] =
    async (bookletId) => {
      const id = randomUUID();
      objects.set(id, bookletId);
      return id;
    };
  const confirmObject: ConfirmBookletReportObject = (
    connection,
    { objectId, bookletId },
  ) => {
    expect(connection.inTransaction).toBe(true);
    expect(objects.get(objectId)).toBe(bookletId);
    if (confirmResult) confirmed.push(objectId);
    return confirmResult;
  };

  async function mount(useReportStorage = false): Promise<INestApplication> {
    const builder = Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(IDENTITY_PROVIDER_PORT)
      .useClass(ControlledIdentityProvider)
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(REFERENCE_SOLVER_PORT)
      .useValue(solver)
      .overrideProvider(BOOKLET_TRANSCRIBER)
      .useValue(transcriber)
      .overrideProvider(BOOKLET_COMPARATOR)
      .useValue(comparator)
      .overrideProvider(REPORT_PDF_GENERATOR_PORT)
      .useValue(compiler);
    if (!useReportStorage) {
      builder.overrideProvider(BOOKLET_REPORT_STORAGE).useValue({ storeTemporaryReport })
        .overrideProvider(CONFIRM_BOOKLET_REPORT_OBJECT).useValue(confirmObject);
    }
    const testing = await builder.compile();
    const nest = testing.createNestApplication({ logger: false });
    configureApplication(nest);
    await nest.init();
    db = nest.get(DatabaseService).getConnection();
    return nest;
  }

  function initialSteps() {
    transcriber.pages.set(1, [
      { ejercicio: '1', latex: '1+x = y', lectura: 'LEGIBLE' },
      { ejercicio: '1', latex: '2+3=6', lectura: 'LEGIBLE' },
    ]);
    transcriber.pages.set(2, [
      { ejercicio: '1', latex: 'x=z+1', lectura: 'LEGIBLE' },
      { ejercicio: '1', latex: null, lectura: 'DUDOSA' },
    ]);
  }

  async function createExam(agent: Awaited<ReturnType<typeof login>>, maximum: number | null) {
    const create = agent
      .post(exams)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', item)
      .field('titulo', 'Examen sintético')
      .attach('archivo', pdf, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      });
    if (maximum !== null) create.field('puntajeMaximo', String(maximum));
    const exam = await create.expect(202);
    return exam.body.id as string;
  }

  async function uploadBooklet(agent: Awaited<ReturnType<typeof login>>, examId: string, pages: number[]) {
    const upload = agent
      .post(`${exams}/${examId}/cuadernillos`)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollment);
    for (const marker of pages) {
      upload.attach('paginas', png(marker), {
        filename: `hoja-${marker}.png`,
        contentType: 'image/png',
      });
    }
    const booklet = await upload.expect(202);
    return {
      agent, examId, id: booklet.body.id as string,
      path: String(booklet.headers['location']),
    };
  }

  async function receive(maximum: number | null, migrate = true, pages = [1, 2]) {
    const agent = await login(app!);
    const examId = await createExam(agent, maximum);
    const booklet = await uploadBooklet(agent, examId, pages);
    if (migrate) {
      expect(runMigrations(db).applied).toEqual(['010', '011', '012', '013']);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    }
    return booklet;
  }

  function worker() {
    return app!.get(BookletsWorkerService);
  }

  async function solveReference() {
    solver.enqueue({
      kind: 'COMPLETA',
      ejercicios: [
        { ejercicio: 'Ejercicio 1', pasos: [{ numero: 1, latex: 'x+1 = y' }] },
      ],
    });
    expect(
      await app!.get(ReferenceWorkerService).processNextJob(),
    ).toMatchObject({ finalStatus: 'LISTA' });
  }

  it.skipIf(!localReplay)('replays an anonymized booklet with a checked transcription and real Typst', async () => {
    const directory = resolve(localReplay!);
    const input = JSON.parse(readFileSync(join(directory, 'replay.json'), 'utf8')) as {
      maximum: number;
      reference: ReferenceExercise[];
      criteria: Record<string, ResultCriterion>;
      transcription: PageStep[][];
      expected: {
        total: number | null;
        subtotal?: { puntos: number; puntajeMaximo: number };
        points: Record<string, number | null>;
      };
    };
    const typst = process.env['TEST_TYPST_BIN'];
    expect(typst).toBeTruthy();
    expect(runMigrations(db).applied).toEqual(['010', '011', '012', '013']);
    await app!.close();
    app = await mount(true);
    db.prepare('UPDATE persona SET nombre_completo = ?, correo_universitario = ? WHERE id = ?')
      .run('Identidad de prueba', 'estudiante@example.invalid', SEED_IDS.people.studentWithoutAccess);
    const actualCompiler = new TypstCliCompilerAdapter(typst!);
    vi.spyOn(compiler, 'generate').mockImplementation(async (report) => {
      compiler.calls.push(report);
      return actualCompiler.generate(report);
    });
    const agent = await login(app);
    const created = await agent.post(exams).set('Idempotency-Key', randomUUID())
      .field('elementoId', item).field('titulo', 'Cuadernillo anonimizado de aceptación')
      .field('puntajeMaximo', String(input.maximum))
      .attach('archivo', join(directory, 'enunciado.pdf')).expect(202);
    const examPath = exams + '/' + String(created.body.id);
    solver.enqueue({ kind: 'COMPLETA', ejercicios: input.reference });
    expect(await app.get(ReferenceWorkerService).processNextJob()).toMatchObject({ finalStatus: 'LISTA' });
    let exam = (await agent.get(examPath).expect(200)).body;
    for (const exercise of exam.referencia as (ReferenceExercise & { ejercicioId: string })[]) {
      const criterion = input.criteria[exercise.ejercicio];
      expect(criterion).toBeDefined();
      exam = (await agent.post(examPath + '/referencia/confirmaciones').set('Idempotency-Key', randomUUID())
        .send({ ejercicioId: exercise.ejercicioId, referenciaVersionBase: exam.referenciaVersion,
          pasos: exercise.pasos, criterioResultado: criterion }).expect(201)).body;
    }

    const upload = agent.post(examPath + '/cuadernillos').set('Idempotency-Key', randomUUID())
      .field('inscripcionId', enrollment).field('hojasCompletas', 'true');
    const pages = input.transcription.map((steps, index) => ({
      steps, bytes: readFileSync(join(directory, 'hoja-' + String(index + 1) + '.png')),
    }));
    vi.spyOn(transcriber, 'transcribe').mockImplementation(async ({ bytes }) => {
      const page = pages.find((candidate) => candidate.bytes.equals(bytes));
      if (!page) throw new Error('Unexpected page in the anonymized replay.');
      return { model: 'transcripcion-local-cotejada', steps: page.steps };
    });
    for (const [index, { bytes }] of pages.entries()) {
      upload.attach('paginas', bytes,
        { filename: 'hoja-' + String(index + 1) + '.png', contentType: 'image/png' });
    }
    const received = await upload.expect(202);
    const path = String(received.headers['location']);
    for (let index = 0; index < 3; index++) {
      expect(await worker().processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
    }
    const detail = await agent.get(path).expect(200);
    expect(validateResponseAgainstOpenApi({
      doc: publishedContract, method: 'get', routePath: template, statusCode: 200, body: detail.body,
    })).toEqual([]);
    const { valoracionPorResultado: assessment, puntajeEstimado, puntajeMaximo, referenciaComparada, version, estado } = detail.body;
    const stored = db.prepare(
      'SELECT referencia_comparada_id, version_cuadernillo_comparada, valoracion_resultado_json, puntaje_estimado FROM cuadernillo WHERE id = ?',
    ).get(received.body.id) as {
      referencia_comparada_id: string;
      version_cuadernillo_comparada: number;
      valoracion_resultado_json: string;
      puntaje_estimado: number | null;
    };
    expect(stored.referencia_comparada_id).toBe(exam.referenciaVersion);
    expect(stored.version_cuadernillo_comparada).toBe(version);
    expect(stored.puntaje_estimado).toBe(puntajeEstimado);
    expect(JSON.parse(stored.valoracion_resultado_json)).toEqual(assessment);
    const evidence = { assessment, puntajeEstimado, puntajeMaximo, version, estado,
      referenciaVersion: referenciaComparada?.referenciaVersion, hojasCompletas: detail.body.hojasCompletas,
      informeDisponible: detail.body.informeDisponible };
    writeFileSync(join(directory, 'detalle-anonimizado.json'), JSON.stringify(evidence, null, 2));
    const report = await agent.get(path + '/informe').expect(200).expect('Content-Type', /application\/pdf/u);
    writeFileSync(join(directory, 'informe.pdf'), report.body as Buffer);
    expect(detail.body).toMatchObject({
      hojasCompletas: true, informeDisponible: true, puntajeEstimado: input.expected.total,
      puntajeMaximo: input.maximum,
      referenciaComparada: { referenciaVersion: exam.referenciaVersion, cuadernilloVersion: version },
      valoracionPorResultado: { referenciaVersion: exam.referenciaVersion, cuadernilloVersion: version,
        subtotal: input.expected.subtotal ?? { puntos: input.expected.total, puntajeMaximo: input.maximum } },
    });
    expect(Object.fromEntries((assessment.items as { ejercicio: string; puntos: number | null }[])
      .map(({ ejercicio, puntos }) => [ejercicio, puntos]))).toEqual(input.expected.points);
    expect(compiler.calls.at(-1)?.assessment).toEqual(assessment);
    const verified = assessment.items.find(({ ejercicio }: { ejercicio: string }) => ejercicio === '3c');
    expect(verified).toMatchObject({ estado: 'CORRECTO', evidencia: { pagina: 2, paso: 7 } });
    expect(detail.body.observaciones).not.toContainEqual(expect.objectContaining({
      ejercicio: '3c', pagina: 2, paso: 7, categoria: 'PROCEDIMIENTO_POR_REVISAR',
    }));
    expect(detail.body.observaciones).toContainEqual(expect.objectContaining({
      ejercicio: '3c', pagina: 1, categoria: 'PROCEDIMIENTO_POR_REVISAR',
    }));
    const other = await login(app, SEED_EMAILS.teacherTwo);
    await other.get(path).expect(404);
    await other.get(path + '/informe').expect(404);
  }, 35_000);

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'magnalia-pipeline-'));
    dbPath = join(tempRoot, 'pruebas.sqlite');
    item = randomUUID();
    enrollment = randomUUID();
    const initial = openSqliteDatabase(dbPath);
    try {
      runMigrations(
        initial,
        REGISTERED_MIGRATIONS.filter(({ version }) => version <= '009'),
      );
      seedDemoData(initial);
      const now = new Date().toISOString();
      initial
        .prepare(
          `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
        VALUES (?, ?, 'Integrales', 'integrales', ?)`,
        )
        .run(item, section, now);
      initial
        .prepare(
          'INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en) VALUES (?, ?, ?, ?)',
        )
        .run(
          enrollment,
          section,
          SEED_IDS.people.studentWithoutAccess,
          now,
        );
    } finally {
      initial.close();
    }

    const env = {
      NODE_ENV: 'test',
      PORT: '3000',
      DATABASE_PATH: dbPath,
      ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
      SESSION_SECRET: 'secreto-sintetico-e2e-pipeline',
      GOOGLE_CLIENT_ID: '000000000000-pipeline.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-e2e-pipeline',
      GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
      SESSION_COOKIE_SECURE: 'false',
      FRONTEND_DIST_PATH: '',
      SWAGGER_ENABLED: 'false',
      S3_ENDPOINT: 'http://localhost:9000',
      S3_BUCKET: 'magnalia-privado',
      S3_ACCESS_KEY_ID: 'minio-e2e',
      S3_SECRET_ACCESS_KEY: 'minio-e2e',
      REFERENCE_MAX_ATTEMPTS: '3',
      WORKER_LEASE_SECONDS: '30',
    };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    storage = new InMemoryObjectStorage();
    transcriber = new ControlledTranscription();
    comparator = new ControlledComparison();
    solver = new ControlledReferenceSolver();
    compiler = new ControlledReportCompiler();
    objects = new Map();
    confirmed = [];
    confirmResult = true;
    app = await mount();
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      vi.unstubAllEnvs();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('retains the first page checkpoint on restart and rejects a write using the previous lease', async () => {
    const booklet = await receive(100);
    initialSteps();
    const pageTwo = signal();
    const previousOutput = signal();
    transcriber.beforeResponding = (marker) => {
      if (marker !== 2) return Promise.resolve();
      pageTwo.resolve();
      return previousOutput.promise;
    };
    const jobs = app!.get<BookletsRepositoryPort>(
      BOOKLETS_REPOSITORY_PORT,
    );
    const claim = vi.spyOn(jobs, 'claimNextBookletJob');
    const processInterrupted = worker()
      .processNextJob()
      .catch((error: unknown) => error);
    try {
      await pageTwo.promise;
      const previous = claim.mock.results[0]?.value;
      if (!previous) throw new Error('El worker no reclamó el cuadernillo.');
      expect(
        db
          .prepare(
            'SELECT numero, modelo FROM cuadernillo_transcripcion_pagina',
          )
          .all(),
      ).toEqual([{ numero: 1, modelo: 'vision-controlada-v1' }]);
      expect(solver.calls).toHaveLength(0);

      await app!.close();
      app = undefined;
      app = await mount();
      transcriber.beforeResponding = undefined;
      db.prepare(
        "UPDATE trabajo_cola SET lease_expira_en = '2000-01-01' WHERE recurso_id = ?",
      ).run(booklet.id);
      expect(await worker().processNextJob()).toMatchObject({
        finalStatus: 'CONSOLIDADO',
      });
      const checkpoint = app.get<BookletPipelineRepository>(
        BOOKLET_PIPELINE_REPOSITORY,
      );
      expect(
        checkpoint.saveCheckpoint(
          previous,
          2,
          { model: 'tardío', steps: [] },
          new Date().toISOString(),
        ),
      ).toBe(false);
      expect(transcriber.calls.map(({ bytes }) => bytes.at(-1))).toEqual([
        1, 2, 2,
      ]);
      expect(
        transcriber.calls.every(
          (input) => Object.keys(input).sort().join() === 'bytes,mimeType',
        ),
      ).toBe(true);
      expect(
        checkpoint
          .getTranscription(booklet.id)
          .map(({ pagina: page, paso: step }) => [page, step]),
      ).toEqual([
        [1, 1],
        [1, 2],
        [2, 3],
        [2, 4],
      ]);
      expect(
        db
          .prepare(
            'SELECT count(*) AS n FROM trabajo_cola WHERE recurso_id = ?',
          )
          .get(booklet.id),
      ).toEqual({ n: 1 });
      const agent = await login(app);
      await agent
        .get(booklet.path)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            id: booklet.id,
            version: 1,
            estado: 'ESPERA_REFERENCIA',
          });
        });
    } finally {
      previousOutput.resolve();
      await processInterrupted;
    }
  });

  it('resumes when the reference completes and retries PDF generation with stored observations and reading uncertainty', async () => {
    const { agent, path, id } = await receive(100);
    initialSteps();
    expect(await worker().processNextJob()).toMatchObject({
      finalStatus: 'CONSOLIDADO',
    });
    await agent
      .get(path)
      .expect(200)
      .expect(({ body }) => expect(body.estado).toBe('ESPERA_REFERENCIA'));
    expect(await worker().processNextJob()).toEqual({
      processed: false,
    });

    await solveReference();
    await agent
      .get(path)
      .expect(200)
      .expect(({ body }) => expect(body.estado).toBe('COMPARANDO'));
    expect(await worker().processNextJob()).toMatchObject({
      finalStatus: 'CONSOLIDADO',
    });

    const before = (await agent.get(path).expect(200)).body;
    expect(before.estado).toBe('GENERANDO_PDF');
    expect(before.puntajeEstimado).toBeNull();
    expect(
      before.observaciones.map(
        ({
          pagina: page,
          paso: step,
          categoria: category,
        }: {
          pagina: number;
          paso: number;
          categoria: string;
        }) => [page, step, category],
      ),
    ).toEqual([
      [2, 4, 'DUDA_DE_LECTURA'],
      [1, 2, 'ERROR_SUSTENTADO'],
      [2, 3, 'PROCEDIMIENTO_POR_REVISAR'],
    ]);
    expect(before.observaciones[0].detalle).toContain('en la página indicada');
    expect(before.transcripcion[3]).toEqual({
      ejercicio: '1',
      pagina: 2,
      paso: 4,
      latex: null,
      lectura: 'DUDOSA',
    });
    expect(
      db
        .prepare(
          'SELECT modelo_comparacion, referencia_comparada_id FROM cuadernillo WHERE id = ?',
        )
        .get(id),
    ).toMatchObject({
      modelo_comparacion: 'aritmetica-exacta-v2',
      referencia_comparada_id: expect.any(String),
    });

    compiler.failNext = true;
    expect(await worker().processNextJob()).toMatchObject({
      finalStatus: 'FALLIDO',
    });
    const failure = (await agent.get(path).expect(200)).body;
    expect(failure).toMatchObject({
      estado: 'FALLIDO',
      informeDisponible: false,
      incidencia: [{ codigo: 'COMPILACION_FALLIDA', reintentable: true }],
      transcripcion: before.transcripcion,
      observaciones: before.observaciones,
    });
    expect(objects.size).toBe(0);
    const other = await login(app!, SEED_EMAILS.teacherTwo);
    await other.post(path + '/reintentos').expect(404);

    for (let i = 0; i < 2; i++) {
      await agent
        .post(path + '/reintentos')
        .expect(202)
        .expect('Location', path)
        .expect(({ body }) => expect(body.estado).toBe('GENERANDO_PDF'));
    }
    expect(await worker().processNextJob()).toMatchObject({
      finalStatus: 'CONSOLIDADO',
    });
    const ready = await agent.get(path).expect(200);
    expect(ready.body).toMatchObject({
      estado: 'LISTO',
      informeDisponible: true,
      puntajeEstimado: null,
      incidencia: [{ codigo: 'LECTURA_DUDOSA', reintentable: false }],
      transcripcion: before.transcripcion,
      observaciones: before.observaciones,
    });
    expect(
      validateResponseAgainstOpenApi({
        doc: publishedContract,
        method: 'get',
        routePath: template,
        statusCode: 200,
        body: ready.body,
      }),
    ).toEqual([]);
    expect(transcriber.calls).toHaveLength(2);
    expect(comparator.calls).toHaveLength(1);
    expect(compiler.calls[0]).toEqual(compiler.calls[1]);
    expect(confirmed).toHaveLength(1);
    await other.get(path).expect(404);
    await agent.post(path + '/reintentos').expect(409);
  });

  it('closes an incomplete reference and records the issue in one transaction', async () => {
    const { agent, path, examId, id } = await receive(100);
    initialSteps();
    await worker().processNextJob();
    const repo = new ExamsSqliteRepository(app!.get(DatabaseService));
    const current = repo.claimNextReferenceJob(
      new Date().toISOString(),
      30,
    )!;
    const data = {
      jobId: current.jobId,
      leaseToken: current.leaseToken,
      examId,
      mensaje: 'Enunciado sintético incompleto',
      nowIso: new Date().toISOString(),
    };
    db.exec(`CREATE TEMP TRIGGER salida_bloqueada BEFORE UPDATE OF estado ON cuadernillo
      WHEN NEW.estado = 'REQUIERE_REVISION' BEGIN SELECT RAISE(ABORT, 'Bloqueo sintético'); END;`);
    expect(() => repo.markReferenceJobIncomplete(data)).toThrow(
      'Bloqueo sintético',
    );
    expect(
      db
        .prepare('SELECT estado_referencia FROM examen WHERE id = ?')
        .get(examId),
    ).toEqual({ estado_referencia: 'PROCESANDO' });
    expect(
      db
        .prepare('SELECT estado FROM trabajo_cola WHERE recurso_id = ?')
        .get(id),
    ).toEqual({ estado: 'COMPLETADO' });
    db.exec('DROP TRIGGER salida_bloqueada');
    expect(repo.markReferenceJobIncomplete(data)).toBe(true);
    await agent
      .get(path)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          estado: 'REQUIERE_REVISION',
          informeDisponible: false,
          incidencia: [
            { codigo: 'REFERENCIA_INCOMPLETA', reintentable: false },
          ],
        });
      });
    expect(await worker().processNextJob()).toEqual({
      processed: false,
    });
    expect(comparator.calls).toHaveLength(0);
    await agent.post(path + '/reintentos').expect(409);
  });

  async function failReferenceAttempt(
    { agent, examId }: Awaited<ReturnType<typeof receive>>,
    statusRetry: 202 | 409,
  ) {
    solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    expect(
      await app!.get(ReferenceWorkerService).processNextJob(),
    ).toMatchObject({ finalStatus: 'FALLIDA' });
    const attempt = await agent
      .post(`${exams}/${examId}/reintentos`)
      .expect(statusRetry);
    if (statusRetry === 409) {
      expect(attempt.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
    }
  }

  async function assertReviewAfterReferenceFailure(
    { agent, path, id }: Awaited<ReturnType<typeof receive>>,
  ) {
    const detail = await agent.get(path).expect(200);
    expect(detail.body).toMatchObject({
      estado: 'REQUIERE_REVISION',
      informeDisponible: false,
      observaciones: [],
      puntajeEstimado: null,
      incidencia: [{
        codigo: 'REFERENCIA_INCOMPLETA',
        mensaje: 'La solucion de referencia no pudo completarse y el cuadernillo requiere revision docente.',
        reintentable: false,
      }],
    });
    expect(detail.body.transcripcion).toHaveLength(4);
    expect(db.prepare(
      'SELECT estado, ultimo_error_codigo, lease_token FROM trabajo_cola WHERE recurso_id = ?',
    ).get(id)).toEqual({
      estado: 'REQUIERE_REVISION',
      ultimo_error_codigo: 'REFERENCIA_INCOMPLETA',
      lease_token: null,
    });
    await agent.post(path + '/reintentos').expect(409).expect(({ body }) => {
      expect(body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
    });
    expect(await worker().processNextJob()).toEqual({ processed: false });
  }

  it('moves a waiting booklet to review when the last reference attempt fails', async () => {
    const booklet = await receive(100);
    initialSteps();
    await worker().processNextJob();
    await failReferenceAttempt(booklet, 202);
    await booklet.agent.get(booklet.path).expect(200).expect(({ body }) => {
      expect(body.estado).toBe('ESPERA_REFERENCIA');
    });
    await failReferenceAttempt(booklet, 202);
    await failReferenceAttempt(booklet, 409);
    await assertReviewAfterReferenceFailure(booklet);
  });

  it('moves a waiting booklet to review when the final reference lease expires', async () => {
    const booklet = await receive(100);
    initialSteps();
    await worker().processNextJob();
    await failReferenceAttempt(booklet, 202);
    await failReferenceAttempt(booklet, 202);

    const repo = new ExamsSqliteRepository(app!.get(DatabaseService));
    const claimedAt = Date.now() + 1_000;
    const last = repo.claimNextReferenceJob(
      new Date(claimedAt).toISOString(), 1,
    );
    expect(last).toMatchObject({
      examId: booklet.examId,
      attempts: 3,
      maxAttempts: 3,
    });
    expect(repo.claimNextReferenceJob(
      new Date(claimedAt + 1_000).toISOString(), 1,
    )).toBeNull();
    await booklet.agent
      .post(`${exams}/${booklet.examId}/reintentos`)
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('REINTENTO_NO_DISPONIBLE'));
    await assertReviewAfterReferenceFailure(booklet);
  });

  it('retains a transcription that completes after terminal reference failure', async () => {
    const booklet = await receive(100);
    initialSteps();
    const pageTwo = signal();
    const finish = signal();
    transcriber.beforeResponding = async (marker) => {
      if (marker === 2) {
        pageTwo.resolve();
        await finish.promise;
      }
    };
    const process = worker().processNextJob();
    try {
      await pageTwo.promise;
      await failReferenceAttempt(booklet, 202);
      await failReferenceAttempt(booklet, 202);
      await failReferenceAttempt(booklet, 409);
      await booklet.agent.get(booklet.path).expect(200).expect(({ body }) => {
        expect(body.estado).toBe('TRANSCRIBIENDO');
      });
    } finally {
      finish.resolve();
      await process;
    }
    await assertReviewAfterReferenceFailure(booklet);
  });


  it('migrates an 011 reference and keeps the comparison and report on the version each job claimed', async () => {
    expect(runMigrations(db, REGISTERED_MIGRATIONS.slice(0, 11)).applied).toEqual(['010', '011']);
    const owner = await login(app!);
    const examId = await createExam(owner, 100);
    const examPath = `${exams}/${examId}`;
    const confirmationPath = examPath + '/referencia/confirmaciones';
    solver.enqueue({
      kind: 'COMPLETA',
      ejercicios: ['3a', '3b', '3c', '5. Continuidad', '5a', '5.1', '5.2'].map((ejercicio) => ({
        ejercicio, pasos: [{ numero: 1, latex: '1=1' }],
      })),
    });
    await app!.get(ReferenceWorkerService).processNextJob();
    const getStoredVersions = () => db.prepare(
      'SELECT id, ejercicios_json, vigente FROM referencia_examen WHERE examen_id = ? ORDER BY rowid',
    ).all(examId);
    const before = db.prepare('SELECT id, ejercicios_json FROM referencia_examen WHERE examen_id = ?').get(examId) as {
      id: string; ejercicios_json: string;
    };
    expect(runMigrations(db).applied).toEqual(['012', '013']);
    expect(getStoredVersions()).toEqual([{ ...before, vigente: 1 }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    await app!.close();
    app = await mount(true);
    const editor = await login(app);
    const secondEditor = await login(app);
    const stranger = await login(app, SEED_EMAILS.teacherTwo);
    const detail = (await editor.get(examPath).expect(200)).body;
    expect(detail.referenciaVersion).toBe(before.id);
    expect(detail.referencia.map((entry: { claveEjercicio: string; clavePadre: string | null }) =>
      [entry.claveEjercicio, entry.clavePadre],
    )).toEqual([['3a', '3'], ['3b', '3'], ['3c', '3'], ['5', null], ['5a', '5'], ['5.1', '5'], ['5.2', '5']]);

    initialSteps();
    const previous = await uploadBooklet(editor, examId, [1]);
    for (let index = 0; index < 3; index++) await worker().processNextJob();
    const report = await editor.get(previous.path + '/informe').expect(200);

    const inProgress = await uploadBooklet(editor, examId, [2]);
    await worker().processNextJob();
    const started = signal();
    const finish = signal();
    const comparison = vi.spyOn(comparator, 'compare').mockImplementationOnce(async (input) => {
      started.resolve();
      await finish.promise;
      expect(input.reference.map(({ pasos }) => pasos)).toEqual(
        (JSON.parse(before.ejercicios_json) as typeof input.reference).map(({ pasos }) => pasos),
      );
      throw new Error('Controlled interruption after claiming the comparison');
    });
    const execution = worker().processNextJob();
    try {
      await started.promise;
      const requestBody = {
        ejercicioId: detail.referencia[1].ejercicioId,
        referenciaVersionBase: before.id,
        pasos: [{ numero: 1, latex: '  \\text{Paso editado} \\frac{1}{2}  ' }],
      };
      const key = randomUUID();
      const submit = (agent: Awaited<ReturnType<typeof login>>, payload: typeof requestBody, id = randomUUID()) =>
        agent.post(confirmationPath).set('Idempotency-Key', id).send(payload);
      await request(app.getHttpServer()).post(confirmationPath).send(requestBody).expect(401);
      await submit(stranger, requestBody).expect(404);
      await submit(editor, { ...requestBody, pasos: [{ numero: 2, latex: '1=1' }] })
        .expect(400).expect(({ body }) => expect(body.paso).toBe(1));

      const rivalBody = { ...requestBody, pasos: [{ numero: 1, latex: '  2=2  ' }] };
      const rivalKey = randomUUID();
      const results = await Promise.all([submit(editor, requestBody, key), submit(secondEditor, rivalBody, rivalKey)]);
      expect(results.map(({ status }) => status).sort((a, b) => a - b)).toEqual([201, 409]);
      const committed = results.find(({ status }) => status === 201)!.body;
      expect(results.find(({ status }) => status === 409)!.body).toMatchObject({
        codigo: 'REFERENCIA_VERSION_OBSOLETA', referenciaVersion: committed.referenciaVersion,
      });
      const winningBody = results[0]?.status === 201 ? requestBody : rivalBody;
      const winningKey = results[0]?.status === 201 ? key : rivalKey;
      expect(committed.referencia[1].pasos).toEqual(winningBody.pasos);
      expect(committed.referencia.filter((_: unknown, index: number) => index !== 1))
        .toEqual(detail.referencia.filter((_: unknown, index: number) => index !== 1));
      await submit(editor, winningBody, winningKey).expect(201).expect(({ body }) => expect(body).toEqual(committed));
      await submit(editor, { ...winningBody, pasos: [{ numero: 1, latex: '3=3' }] }, winningKey)
        .expect(409).expect(({ body }) => expect(body.codigo).toBe('CLAVE_REUTILIZADA'));
      await editor.get(examPath).expect(200).expect(({ body }) => expect(body).toEqual(committed));
      expect(getStoredVersions()).toHaveLength(2);
      expect(getStoredVersions()[0]).toEqual({ ...before, vigente: 0 });
      const later = await submit(editor, {
        ...winningBody, referenciaVersionBase: committed.referenciaVersion,
        pasos: [{ numero: 1, latex: '4=4' }],
      }).expect(201);
      await submit(editor, winningBody, winningKey).expect(201).expect(({ body }) => expect(body).toEqual(committed));
      await editor.get(examPath).expect(200).expect(({ body }) => expect(body).toEqual(later.body));
    } finally {
      finish.resolve();
      expect(await execution).toMatchObject({ finalStatus: 'FALLIDO' });
      comparison.mockRestore();
    }

    await editor.post(inProgress.path + '/reintentos').expect(202);
    await worker().processNextJob();
    await worker().processNextJob();
    expect(comparator.calls.at(-1)?.reference.map(({ pasos }) => pasos)).toEqual(
      (JSON.parse(before.ejercicios_json) as readonly { pasos: unknown }[]).map(({ pasos }) => pasos),
    );
    await editor.get(previous.path + '/informe').expect(200).expect(({ body }) => expect(body).toEqual(report.body));
    const fresh = await uploadBooklet(editor, examId, [1, 2]);
    await worker().processNextJob();
    await worker().processNextJob();
    const links = (id: string) => db.prepare(
      'SELECT referencia_comparada_id, version_cuadernillo_comparada FROM cuadernillo WHERE id = ?',
    ).get(id);
    expect(links(inProgress.id)).toEqual({ referencia_comparada_id: before.id, version_cuadernillo_comparada: 2 });
    expect(links(fresh.id)).toEqual({
      referencia_comparada_id: (await editor.get(examPath).expect(200)).body.referenciaVersion,
      version_cuadernillo_comparada: 3,
    });
    expect(compiler.calls.at(-1)?.reference).toEqual(JSON.parse(before.ejercicios_json));
  });



  it('returns each booklet’s compared reference after publishing a new version and preserves unlinked historical reports', async () => {
    expect(runMigrations(db).applied).toEqual(['010', '011', '012', '013']);
    await app!.close();
    app = await mount(true);
    const owner = await login(app);
    const other = await login(app, SEED_EMAILS.teacherTwo);
    const examId = await createExam(owner, 100);
    const examPath = `${exams}/${examId}`;
    await solveReference();
    initialSteps();

    const firstReference = (await owner.get(examPath).expect(200)).body;
    const firstBooklet = await uploadBooklet(owner, examId, [1]);
    for (let stage = 0; stage < 3; stage++) {
      expect(await worker().processNextJob()).toMatchObject({
        finalStatus: 'CONSOLIDADO',
      });
    }
    const firstReport = await owner.get(firstBooklet.path + '/informe').expect(200);
    const secondReference = (await owner
      .post(examPath + '/referencia/confirmaciones')
      .set('Idempotency-Key', randomUUID())
      .send({
        ejercicioId: firstReference.referencia[0].ejercicioId,
        referenciaVersionBase: firstReference.referenciaVersion,
        pasos: [
          { numero: 1, latex: 'x=2' },
          { numero: 2, latex: '2+1=3' },
        ],
      })
      .expect(201)).body;
    expect(secondReference.referenciaVersion).not.toBe(firstReference.referenciaVersion);
    expect(secondReference.referencia).not.toEqual(firstReference.referencia);

    const replay = await uploadBooklet(owner, examId, [1]);
    expect(replay.id).toBe(firstBooklet.id);
    await owner.post(firstBooklet.path + '/reintentos').expect(409).expect(({ body }) =>
      expect(body.codigo).toBe('REINTENTO_NO_DISPONIBLE'));

    const firstDetail = (await owner.get(firstBooklet.path).expect(200)).body;
    expect(firstDetail.referenciaComparada).toEqual({
      referenciaVersion: firstReference.referenciaVersion,
      cuadernilloVersion: 1,
      ejercicios: firstReference.referencia,
    });
    await owner.get(firstBooklet.path + '/informe').expect(200)
      .expect(({ body }) => expect(body).toEqual(firstReport.body));

    const secondBooklet = await uploadBooklet(owner, examId, [2]);
    for (let stage = 0; stage < 3; stage++) {
      expect(await worker().processNextJob()).toMatchObject({
        finalStatus: 'CONSOLIDADO',
      });
    }
    const secondDetail = (await owner.get(secondBooklet.path).expect(200)).body;
    expect(secondDetail.referenciaComparada).toEqual({
      referenciaVersion: secondReference.referenciaVersion,
      cuadernilloVersion: 2,
      ejercicios: secondReference.referencia,
    });

    // Model a legacy report that has observations and PDF bytes but no stored comparison link.
    expect(firstDetail.observaciones.length).toBeGreaterThan(0);
    db.prepare(`
      UPDATE cuadernillo
      SET referencia_comparada_id = NULL, version_cuadernillo_comparada = NULL, valoracion_resultado_json = NULL
      WHERE id = ?
    `).run(firstBooklet.id);
    const historicalDetail = (await owner.get(firstBooklet.path).expect(200)).body;
    expect(historicalDetail).toEqual({ ...firstDetail, referenciaComparada: null, valoracionPorResultado: null });
    await owner.get(firstBooklet.path + '/informe').expect(200)
      .expect(({ body }) => expect(body).toEqual(firstReport.body));
    await other.get(firstBooklet.path).expect(404)
      .expect(({ body }) => expect(body.codigo).toBe('RECURSO_NO_ENCONTRADO'));
    await other.get(firstBooklet.path + '/informe').expect(404);

    expect(publishedContract.components.schemas.DetalleCuadernilloFase1?.required)
      .toContain('referenciaComparada');
    for (const body of [firstDetail, secondDetail, historicalDetail]) {
      expect(validateResponseAgainstOpenApi({
        doc: publishedContract,
        method: 'get',
        routePath: template,
        statusCode: 200,
        body,
      })).toEqual([]);
    }
  });

  it('scores confirmed rational targets, preserves the input across PDF retry, and versions page confirmation', async () => {
    runMigrations(db);
    await app!.close();
    app = await mount(true);
    const agent = await login(app);
    const other = await login(app, SEED_EMAILS.teacherTwo);
    const examId = await createExam(agent, 10);
    const examPath = `${exams}/${examId}`;
    const bookletPath = examPath + '/cuadernillos';
    const confirmationPath = examPath + '/referencia/confirmaciones';
    solver.enqueue({
      kind: 'COMPLETA',
      ejercicios: ['1', '2', '3a', '3b'].map((ejercicio) => ({
        ejercicio, pasos: [{ numero: 1, latex: '1=1' }],
      })),
    });
    await app.get(ReferenceWorkerService).processNextJob();
    let detail = (await agent.get(examPath).expect(200)).body;
    const criteria = [
      { objetivo: { tipo: 'VARIABLE', nombre: 'x' }, resultadoEsperado: '1/2', puntajeMaximo: 3 },
      { objetivo: { tipo: 'FUNCION', nombre: 'f', argumento: '3' }, resultadoEsperado: '5', puntajeMaximo: 2 },
      { objetivo: { tipo: 'VALOR' }, resultadoEsperado: '1', puntajeMaximo: 4 },
      { objetivo: { tipo: 'VARIABLE', nombre: 'z' }, resultadoEsperado: '4', puntajeMaximo: 1 },
    ];
    for (const [index, criterion] of criteria.entries()) {
      const exercise = detail.referencia[index];
      const key = randomUUID();
      const body = {
        ejercicioId: exercise.ejercicioId, referenciaVersionBase: detail.referenciaVersion,
        pasos: exercise.pasos, criterioResultado: criterion,
      };
      const confirm = (input: object) => agent.post(confirmationPath).set('Idempotency-Key', key).send(input);
      if (index === 0) {
        await confirm({ ...body, criterioResultado: { ...criterion, resultadoEsperado: '1/0' } }).expect(400);
      }
      detail = (await confirm(body).expect(201)).body;
      expect(detail.referencia[index].criterioResultado).toEqual(criterion);
      await confirm(body).expect(201).expect(({ body }) => expect(body.referenciaVersion).toBe(detail.referenciaVersion));
      await confirm({ ...body, criterioResultado: null }).expect(409);
    }
    const oldReference = detail.referenciaVersion;
    transcriber.pages.set(30, [
      { ejercicio: '1', latex: 'x=0.5', lectura: 'LEGIBLE', marcaCierre: 'RESPUESTA' },
      { ejercicio: '2', latex: 'f(3)=4', lectura: 'LEGIBLE', marcaCierre: 'RESPUESTA' },
      { ejercicio: '3a', latex: null, lectura: 'DUDOSA', marcaCierre: 'RESPUESTA' },
      { ejercicio: '3b', latex: 'z+2=6', lectura: 'LEGIBLE', marcaCierre: 'LIMITE_VISIBLE' },
    ]);
    const upload = (key: string, complete?: string, marker = 30) => {
      const call = agent.post(bookletPath).set('Idempotency-Key', key).field('inscripcionId', enrollment);
      if (complete !== undefined) call.field('hojasCompletas', complete);
      return call.attach('paginas', png(marker), { filename: 'hoja.png', contentType: 'image/png' });
    };
    const firstKey = randomUUID();
    const first = await upload(firstKey).expect(202);
    const firstPath = String(first.headers['location']);
    await upload(firstKey, 'false').expect(202).expect(({ body }) => expect(body.id).toBe(first.body.id));
    await upload(firstKey, 'true').expect(409);
    await upload(randomUUID(), 'yes').expect(400);
    await worker().processNextJob();
    await worker().processNextJob();
    const firstDetail = (await agent.get(firstPath).expect(200)).body;
    expect(firstDetail).toMatchObject({
      hojasCompletas: false, puntajeEstimado: null,
      valoracionPorResultado: {
        referenciaVersion: oldReference, cuadernilloVersion: 1, puntajeMaximo: 10,
        items: [
          { estado: 'CORRECTO', puntos: 3, evidencia: { pagina: 1, paso: 1 } },
          { estado: 'INCORRECTO', puntos: 0, evidencia: { pagina: 1, paso: 1 } },
          { estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 1, paso: 1 } },
          { estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 1, paso: 1 } },
        ],
        subtotal: { puntos: 3, puntajeMaximo: 5 },
      },
    });
    expect(validateResponseAgainstOpenApi({
      doc: publishedContract, method: 'get', routePath: template, statusCode: 200, body: firstDetail,
    })).toEqual([]);

    compiler.failNext = true;
    expect(await worker().processNextJob()).toMatchObject({ finalStatus: 'FALLIDO' });
    const next = (await agent.post(confirmationPath).set('Idempotency-Key', randomUUID()).send({
      ejercicioId: detail.referencia[0].ejercicioId, referenciaVersionBase: oldReference,
      pasos: detail.referencia[0].pasos,
      criterioResultado: { ...criteria[0], resultadoEsperado: '2/4' },
    }).expect(201)).body;
    expect(next.referenciaVersion).not.toBe(oldReference);
    const typst = process.env['TEST_TYPST_BIN'];
    if (typst) {
      const actualCompiler = new TypstCliCompilerAdapter(typst);
      vi.spyOn(compiler, 'generate').mockImplementation(async (input) => {
        compiler.calls.push(input);
        return actualCompiler.generate(input);
      });
    }
    await agent.post(firstPath + '/reintentos').expect(202);
    expect(await worker().processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
    const firstPdf = await agent.get(firstPath + '/informe').expect(200);
    expect(firstPdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(compiler.calls.at(-1)?.assessment).toEqual(firstDetail.valoracionPorResultado);
    await other.get(firstPath).expect(404);
    await other.get(firstPath + '/informe').expect(404);

    const second = await upload(randomUUID(), 'true').expect(202);
    const secondPath = String(second.headers['location']);
    expect(second.body.version).toBe(2);
    await upload(randomUUID(), 'true').expect(202).expect(({ body }) => expect(body.id).toBe(second.body.id));
    for (let stage = 0; stage < 3; stage++) {
      expect(await worker().processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
    }
    const secondDetail = (await agent.get(secondPath).expect(200)).body;
    expect(secondDetail).toMatchObject({
      version: 2, hojasCompletas: true, puntajeMaximo: 10, puntajeEstimado: null,
      referenciaComparada: { referenciaVersion: next.referenciaVersion, cuadernilloVersion: 2 },
      valoracionPorResultado: {
        referenciaVersion: next.referenciaVersion, cuadernilloVersion: 2, puntajeMaximo: 10,
        items: [
          { ejercicio: '1', estado: 'CORRECTO', resultadoEsperado: '2/4', puntos: 3, puntajeMaximo: 3, evidencia: { pagina: 1, paso: 1 } },
          { ejercicio: '2', estado: 'INCORRECTO', puntos: 0, puntajeMaximo: 2, evidencia: { pagina: 1, paso: 1 } },
          { ejercicio: '3a', estado: 'PENDIENTE', puntos: null, puntajeMaximo: 4, evidencia: { pagina: 1, paso: 1 } },
          { ejercicio: '3b', estado: 'INCONCLUSO', puntos: 0, puntajeMaximo: 1, evidencia: { pagina: 1, paso: 1 } },
        ],
        subtotal: { puntos: 3, puntajeMaximo: 6 },
      },
    });
    expect(compiler.calls.at(-1)).toMatchObject({
      referenceVersion: next.referenciaVersion,
      version: secondDetail.version,
      exam: { maximumScore: secondDetail.puntajeMaximo },
      estimatedScore: secondDetail.puntajeEstimado,
      assessment: secondDetail.valoracionPorResultado,
    });
    const secondPdf = await agent.get(secondPath + '/informe').expect(200)
      .expect('Content-Type', /application\/pdf/).expect('Cache-Control', 'no-store');
    expect(secondPdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    await other.get(secondPath + '/informe').expect(404);
    await agent.get(firstPath).expect(200).expect(({ body }) =>
      expect(body.valoracionPorResultado).toEqual(firstDetail.valoracionPorResultado));
    await agent.get(firstPath + '/informe').expect(200).expect(({ body }) =>
      expect(body).toEqual(firstPdf.body));
    vi.restoreAllMocks();
  });

  it('rejects criteria for a grouping exercise and uses the same score and observations for subitem aliases', async () => {
    runMigrations(db);
    await app!.close();
    app = await mount(true);
    const agent = await login(app);
    const examId = await createExam(agent, 2);
    const examPath = `${exams}/${examId}`;
    const confirmationPath = examPath + '/referencia/confirmaciones';
    solver.enqueue({
      kind: 'COMPLETA',
      ejercicios: [
        { ejercicio: '3', pasos: [{ numero: 1, latex: '2+2=4' }] },
        { ejercicio: '3a', pasos: [{ numero: 1, latex: 'x=3' }] },
      ],
    });
    await app.get(ReferenceWorkerService).processNextJob();
    const original = (await agent.get(examPath).expect(200)).body;
    const [parent, child] = original.referencia;
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' }, resultadoEsperado: '3', puntajeMaximo: 2 };
    const confirm = (exercise: typeof child, criterioResultado: unknown) => agent.post(confirmationPath)
      .set('Idempotency-Key', randomUUID()).send({
        ejercicioId: exercise.ejercicioId, referenciaVersionBase: original.referenciaVersion,
        pasos: exercise.pasos, criterioResultado,
      });
    await confirm(parent, criterion).expect(400).expect(({ body }) => {
      expect(body.codigo).toBe('SOLICITUD_INVALIDA');
      expect(body.message).toContain('agrupa');
    });
    await confirm(child, { ...criterion, objetivo: { tipo: 'FUNCION' } }).expect(400);
    const updated = (await confirm(child, criterion).expect(201)).body;
    expect(updated.referencia).toHaveLength(2);
    expect(updated.referencia[0]).toMatchObject({ ejercicio: '3', criterioResultado: null });
    const typst = process.env['TEST_TYPST_BIN'];
    const actualCompiler = typst ? new TypstCliCompilerAdapter(typst) : null;
    const originalGenerate = compiler.generate.bind(compiler);
    const generate = vi.spyOn(compiler, 'generate').mockImplementation(async (input) => {
      if (!actualCompiler) return originalGenerate(input);
      compiler.calls.push(input);
      return actualCompiler.generate(input);
    });
    try {
      for (const [index, label] of ['3a', '3 (a)', '3.a'].entries()) {
        const marker = 31 + index;
        transcriber.pages.set(marker, [
          { ejercicio: '3', latex: '2+2=5', lectura: 'LEGIBLE' },
          { ejercicio: label, latex: 'x=3', lectura: 'LEGIBLE', marcaCierre: 'RESPUESTA' },
          { ejercicio: '3a', latex: '2+2=5', lectura: 'LEGIBLE' },
          { ejercicio: '3 (a/b)', latex: 'z=8', lectura: 'LEGIBLE' },
        ]);
        const booklet = await uploadBooklet(agent, examId, [marker]);
        for (let stage = 0; stage < 3; stage++) {
          expect(await worker().processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        }
        const detail = (await agent.get(booklet.path).expect(200)).body;
        expect(detail).toMatchObject({
          puntajeEstimado: 2,
          valoracionPorResultado: {
            items: [{ ejercicio: '3a', estado: 'CORRECTO', puntos: 2 }],
            subtotal: { puntos: 2, puntajeMaximo: 2 },
          },
          transcripcion: [
            { ejercicio: '3', pagina: 1, paso: 1 },
            { ejercicio: label, pagina: 1, paso: 1 },
            { ejercicio: '3a', pagina: 1, paso: 2 },
            { ejercicio: '3 (a/b)', pagina: 1, paso: 1 },
          ],
        });
        expect(detail.observaciones).toEqual([
          expect.objectContaining({ ejercicio: '3', pagina: 1, paso: 1, categoria: 'ERROR_SUSTENTADO' }),
          expect.objectContaining({ ejercicio: '3a', pagina: 1, paso: 2, categoria: 'ERROR_SUSTENTADO' }),
          expect.objectContaining({
            ejercicio: '3 (a/b)', pagina: 1, paso: 1, categoria: 'PROCEDIMIENTO_POR_REVISAR',
            detalle: expect.stringContaining('ambigua'),
          }),
        ]);
        const pdf = await agent.get(booklet.path + '/informe').expect(200);
        expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
        expect(compiler.calls.at(-1)).toMatchObject({
          estimatedScore: 2, exam: { maximumScore: 2 }, assessment: detail.valoracionPorResultado,
          observations: detail.observaciones,
        });
      }
    } finally {
      generate.mockRestore();
    }
  });

  async function startCompiledBookletWorker(typst: string) {
    const upstream = createServer((incoming, outgoing) => {
      const handle = async () => {
        const path = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname;
        if (incoming.method === 'POST' && path.endsWith('/interactions')) {
          for await (const _chunk of incoming) { /* Drain the synthetic image request. */ }
          const text = JSON.stringify({ pasos: [{ ejercicio: '1', latex: '2+3=5', lectura: 'LEGIBLE' }] });
          outgoing.setHeader('Content-Type', 'application/json');
          outgoing.end(JSON.stringify({
            id: 'test-interaction', status: 'completed', model: 'gemini-test',
            steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
          }));
          return;
        }
        const prefix = '/magnalia-privado/';
        if (!path.startsWith(prefix)) {
          outgoing.writeHead(404).end();
          return;
        }
        const key = decodeURIComponent(path.slice(prefix.length));
        if (incoming.method === 'GET') {
          const bytes = await storage.getObjectBytes(key);
          outgoing.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
        } else if (incoming.method === 'PUT') {
          const chunks: Buffer[] = [];
          for await (const chunk of incoming) chunks.push(Buffer.from(chunk as Uint8Array));
          const bytes = Buffer.concat(chunks);
          const filePath = join(tempRoot, 'object-' + randomUUID());
          writeFileSync(filePath, bytes);
          await storage.putObjectFromFile({ key, filePath, contentType: 'application/pdf', contentLength: bytes.length });
          outgoing.writeHead(200).end();
        } else if (incoming.method === 'DELETE') {
          await storage.deleteObject(key);
          outgoing.writeHead(204).end();
        } else {
          outgoing.writeHead(405).end();
        }
      };
      void handle().catch(() => {
        if (!outgoing.headersSent) outgoing.writeHead(500);
        outgoing.end();
      });
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const endpoint = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const settings = Object.fromEntries([
      'NODE_ENV', 'ALLOWED_EMAIL_DOMAIN', 'SESSION_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REDIRECT_URI', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'SystemRoot',
    ].map((name) => [name, process.env[name]]));
    const child = spawn(process.execPath, [resolve('dist/worker.main.js')], {
      cwd: tempRoot,
      env: { ...settings, DATABASE_PATH: dbPath, S3_ENDPOINT: endpoint,
        GOOGLE_GEMINI_BASE_URL: endpoint, GEMINI_API_KEY: 'synthetic-test-key', TYPST_BIN: typst,
        WORKER_POLL_INTERVAL_MS: '100', AWS_REQUEST_CHECKSUM_CALCULATION: 'WHEN_REQUIRED',
      },
      stdio: 'ignore',
    });
    const exited = once(child, 'exit');
    return async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      upstream.closeAllConnections();
      await new Promise<void>((finish) => upstream.close(() => finish()));
    };
  }

  it('streams through the local proxy, reconciles on reconnect, and closes revoked sessions', async () => {
    runMigrations(db);
    await app!.close();
    app = await mount(true);
    await app.listen(0, '127.0.0.1');
    const owner = await login(app);
    const writer = await login(app);
    const stranger = await login(app, SEED_EMAILS.teacherTwo);
    const examId = await createExam(writer, 100);
    const otherId = await createExam(writer, 100);
    await solveReference();
    await solveReference();
    const path = `${exams}/${examId}`;
    const getEvents = (exam: string) => `${exams}/${exam}/eventos`;
    const [{ createServer }, proxyConfig] = await Promise.all([
      import('vite'),
      Promise.resolve(JSON.parse(readFileSync('../frontend/proxy.conf.json', 'utf8')) as {
        '/api': { target: string; secure: boolean; changeOrigin: boolean };
      }),
    ]);
    const proxy = await createServer({
      configFile: false, root: tempRoot, appType: 'custom',
      server: { host: '127.0.0.1', port: 0,
        proxy: { '/api': { ...proxyConfig['/api'], target: await app.getUrl() } },
      },
    });
    const requests: AbortController[] = [];
    let stopWorker: (() => Promise<void>) | undefined;
    try {
      await proxy.listen();
      const address = proxy.httpServer?.address() as { port: number };
      const endpoint = `http://127.0.0.1:${address.port}`;
      const cookie = sessionCookies.get(owner)!;
      await fetch(endpoint + getEvents(examId)).then(async (response) => {
        expect(response.status).toBe(401);
        await response.body?.cancel();
      });
      await fetch(endpoint + getEvents(examId), { headers: { cookie: sessionCookies.get(stranger)! } })
        .then(async (response) => {
          expect(response.status).toBe(404);
          await response.body?.cancel();
        });
      const open = async (id: string) => {
        const abort = new AbortController();
        requests.push(abort);
        const stream = await fetch(endpoint + getEvents(id), {
          headers: { cookie }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
        });
        expect(stream.status).toBe(200);
        expect(stream.headers.get('content-type')).toContain('text/event-stream');
        expect(stream.headers.get('cache-control')).toContain('no-store');
        return { reader: stream.body!.pipeThrough(new TextDecoderStream()).getReader(), abort };
      };
      const watch = await open(examId);
      await writer.get(path + '/cuadernillos').expect(200).expect(({ body }) => expect(body).toEqual([]));
      initialSteps();
      const booklet = await uploadBooklet(writer, examId, [1]);
      const typst = process.env['TEST_TYPST_BIN'];
      if (typst) stopWorker = await startCompiledBookletWorker(typst);
      else for (let index = 0; index < 3; index++) await worker().processNextJob();

      const collect = async (reader: ReadableStreamDefaultReader<string>, condition: (text: string) => boolean) => {
        let data = '';
        while (!condition(data)) {
          const part = await reader.read();
          if (part.done) throw new Error('SSE closed before the expected event');
          data += part.value;
        }
        return data;
      };
      const messages = await collect(watch.reader, (data) => data.includes('"cambio":"informe"'));
      const events = messages.split('\n').filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
      expect(events[0]).toEqual({ tipo: 'cuadernillo', examenId: examId, cuadernilloId: booklet.id, cambio: 'recepcion' });
      expect(events.some((event) => event.cambio === 'avance')).toBe(true);
      expect(events.at(-1)?.cambio).toBe('informe');
      expect(events.every((event) => event.examenId === examId && Object.keys(event).length === 4)).toBe(true);
      await owner.get(booklet.path + '/informe').expect(200);

      watch.abort.abort();
      const confirm = async (id: string) => {
        const resource = `${exams}/${id}`;
        const detail = (await writer.get(resource).expect(200)).body;
        return writer.post(resource + '/referencia/confirmaciones')
          .set('Idempotency-Key', randomUUID())
          .send({ ejercicioId: detail.referencia[0].ejercicioId,
            referenciaVersionBase: detail.referenciaVersion, pasos: [{ numero: 1, latex: '4=4' }] })
          .expect(201);
      };
      const update = await confirm(examId);
      const reconnected = await open(examId);
      await owner.get(path).expect(200).expect(({ body }) =>
        expect(body.referenciaVersion).toBe(update.body.referenciaVersion));
      await confirm(otherId);
      await confirm(examId);
      const referenceMessages = await collect(reconnected.reader, (data) => data.includes('"cambio":"version"'));
      expect(referenceMessages).toContain(`"examenId":"${examId}"`);
      expect(referenceMessages).not.toContain(otherId);
      reconnected.abort.abort();
      const revoked = await open(examId);
      await owner.post('/api/auth/logout').expect(204);
      await confirm(examId);
      const afterLogout = await revoked.reader.read();
      if (!afterLogout.done) expect(afterLogout.value).toBe(': connected\n\n');
      expect((await revoked.reader.read()).done).toBe(true);
    } finally {
      for (const abort of requests) abort.abort();
      await stopWorker?.();
      await proxy.close();
    }
  }, 25_000);

  it('upgrades from 009 with legacy analysis and leaves the estimate unset without a scale or object confirmation', async () => {
    const { agent, path, id, examId } = await receive(null, false, [1]);
    await solveReference();
    const repo = app!.get<BookletsRepositoryPort>(
      BOOKLETS_REPOSITORY_PORT,
    );
    const lease = repo.claimNextBookletJob(
      new Date().toISOString(),
      30,
    )!;
    expect(
      repo.finalizeBookletTranscription({
        ...lease,
        bookletId: id,
        examId,
        nowIso: new Date().toISOString(),
        transcripcion: [
          {
            ejercicio: '1',
            pagina: 1,
            paso: 1,
            latex: '1+x=y',
            lectura: 'LEGIBLE',
          },
        ],
      }),
    ).toBe(true);
    db.prepare(
      "UPDATE cuadernillo SET estado = 'ESPERA_REFERENCIA' WHERE id = ?",
    ).run(id);
    expect(runMigrations(db).applied).toEqual(['010', '011', '012', '013']);
    expect(runMigrations(db)).toEqual({
      applied: [],
      skipped: REGISTERED_MIGRATIONS.map(({ version }) => version),
    });
    expect(db.pragma('foreign_key_check')).toEqual([]);

    await agent
      .get(path)
      .expect(200)
      .expect(({ body }) => expect(body.estado).toBe('COMPARANDO'));
    await worker().processNextJob();
    confirmResult = false;
    expect(await worker().processNextJob()).toMatchObject({
      finalStatus: 'DESCARTADO',
    });
    await agent
      .get(path)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          estado: 'GENERANDO_PDF',
          puntajeMaximo: null,
          puntajeEstimado: null,
          informeDisponible: false,
        }),
      );
    expect(transcriber.calls).toHaveLength(0);
    expect(confirmed).toHaveLength(0);
  });
});
