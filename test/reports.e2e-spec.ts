import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type Database from 'better-sqlite3';
import request, { type Response } from 'supertest';
import { configureApplication } from '../src/bootstrap.js';
import { AppConfigModule } from '../src/config/app-config.module.js';
import { APP_CONFIG_KEY, type AppConfig } from '../src/config/app.config.js';
import { DatabaseModule } from '../src/database/database.module.js';
import {
  DatabaseService,
  openSqliteDatabase,
  runImmediateTransaction,
} from '../src/database/database.service.js';
import { runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { ReferenceWorkerService } from '../src/modules/exams/application/reference-worker.service.js';
import { ExamsSqliteRepository } from '../src/modules/exams/infrastructure/exams.sqlite.repository.js';
import { ReportStorageService } from '../src/modules/reports/application/report-storage.service.js';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
  REPORT_PDF_GENERATOR_PORT,
  type ReportPdfGeneratorPort,
} from '../src/modules/reports/application/ports/report-pdf-generator.port.js';
import { ReportsModule } from '../src/modules/reports/reports.module.js';
import { confirmBookletReport } from '../src/modules/reports/infrastructure/reports.sqlite.repository.js';
import { createOpenApiDocument } from '../src/openapi/openapi-document.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectStorageUnavailableError,
} from '../src/storage/object-storage.port.js';
import { StorageModule } from '../src/storage/storage.module.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReportCompiler } from './doubles/controlled-report-compiler.js';
import { ControlledReferenceSolver } from './doubles/controlled-reference-solver.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const sectionId = SEED_IDS.sections.calculusA;
const openApiPath =
  '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}/informe';
const candidate = JSON.parse(
  readFileSync(
    resolve(
      '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
    ),
    'utf8',
  ),
) as OpenApiDocumentSpec;

function verifyResponse(response: Response, binary = false): void {
  expect(
    validateResponseAgainstOpenApi({
      doc: candidate,
      routePath: openApiPath,
      method: 'get',
      statusCode: response.status,
      body: response.body,
      headers: response.headers,
      expectBody: binary ? 'binary' : 'json',
      contentType: response.type,
    }),
  ).toEqual([]);
}

async function startSession(
  app: INestApplication,
  email: string,
): Promise<ReturnType<typeof request.agent>> {
  const agent = request.agent(app.getHttpServer());
  const start = await agent.get('/api/auth/google').expect(302);
  const status = new URL(String(start.headers['location'])).searchParams.get(
    'state',
  );
  expect(status).toBeTruthy();
  await agent
    .get('/api/auth/google/callback')
    .query({ code: `test:${email}`, state: status })
    .expect(302);
  return agent;
}

describe('Private booklet reports', () => {
  let app: INestApplication | undefined;
  let db: Database.Database;
  let tempRoot: string;
  let storage: InMemoryObjectStorage;
  let compiler: ControlledReportCompiler;
  let examId: string;
  let bookletId: string;
  let owner: ReturnType<typeof request.agent>;
  let foreign: ReturnType<typeof request.agent>;

  function path(exam = examId, booklet = bookletId): string {
    return `/api/paralelos/${sectionId}/examenes/${exam}/cuadernillos/${booklet}/informe`;
  }

  function prepareData(connection: Database.Database): void {
    seedDemoData(connection);
    const now = new Date().toISOString();
    const itemId = randomUUID();
    const enrollmentId = randomUUID();
    const statementId = randomUUID();

    connection
      .prepare(
        `
      INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
      VALUES (?, ?, 'Integrales', 'integrales', ?)
    `,
      )
      .run(itemId, sectionId, now);
    connection
      .prepare(
        `
      INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en) VALUES (?, ?, ?, ?)
    `,
      )
      .run(
        enrollmentId,
        sectionId,
        SEED_IDS.people.studentWithoutAccess,
        now,
      );
    connection
      .prepare(
        `
      INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en)
      VALUES (?, ?, 'application/pdf', 10, ?, 'CONFIRMADO', ?)
    `,
      )
      .run(statementId, 'enunciado-sintetico.pdf', 'a'.repeat(64), now);
    connection
      .prepare(
        `
      INSERT INTO examen (
        id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo,
        estado_referencia, creado_en, actualizado_en
      ) VALUES (?, ?, ?, ?, 'Parcial', 100, 'LISTA', ?, ?)
    `,
      )
      .run(examId, sectionId, itemId, statementId, now, now);
    connection
      .prepare(
        `
      INSERT INTO cuadernillo (
        id, examen_id, inscripcion_id, version, huella_paginas, estado, creado_en, actualizado_en
      ) VALUES (?, ?, ?, 1, ?, 'GENERANDO_PDF', ?, ?)
    `,
      )
      .run(
        bookletId,
        examId,
        enrollmentId,
        'b'.repeat(64),
        now,
        now,
      );
  }

  function generateInput(): GenerateReportPdfInput {
    return {
      bookletId,
      version: 1,
      section: {
        subjectCode: 'MAT-101',
        subjectName: 'Matemáticas',
        termPeriod: '2026-2',
        designation: 'Paralelo 1',
      },
      exam: { title: 'Parcial', maximumScore: 100 },
      student: { name: 'Alumno de prueba', email: 'alumno@ejemplo.edu' },
      reference: [],
      transcription: [],
      observations: [],
      estimatedScore: null,
      issues: [],
    };
  }

  function confirm(objectId: string): boolean {
    return confirmBookletReport(db, {
      bookletId,
      objectId,
      nowIso: new Date().toISOString(),
    });
  }

  async function save(
    object: Awaited<ReturnType<ReportPdfGeneratorPort['generate']>>,
  ): Promise<string> {
    return app!
      .get(ReportStorageService)
      .storeTemporaryReport(bookletId, object);
  }

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'magnalia-informe-e2e-'));
    const databasePath = join(tempRoot, 'pruebas.sqlite');
    examId = randomUUID();
    bookletId = randomUUID();
    const preparation = openSqliteDatabase(databasePath);
    try {
      runMigrations(preparation);
      prepareData(preparation);
      expect(preparation.pragma('foreign_key_check')).toEqual([]);
    } finally {
      preparation.close();
    }

    const env = {
      NODE_ENV: 'test',
      PORT: '3000',
      DATABASE_PATH: databasePath,
      ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
      SESSION_SECRET: 'secreto-e2e-informes-sintetico',
      GOOGLE_CLIENT_ID: '000000000000-e2e-informes.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-e2e-informes',
      GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
      SESSION_COOKIE_SECURE: 'false',
      FRONTEND_DIST_PATH: '',
      SWAGGER_ENABLED: 'false',
      S3_ENDPOINT: 'http://localhost:9000',
      S3_BUCKET: 'magnalia-privado',
      S3_ACCESS_KEY_ID: 'minio-e2e',
      S3_SECRET_ACCESS_KEY: 'minio-e2e',
    };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);

    storage = new InMemoryObjectStorage();
    compiler = new ControlledReportCompiler();
    const module = await Test.createTestingModule({
      imports: [AppConfigModule, DatabaseModule, StorageModule, ReportsModule],
    })
      .overrideProvider(IDENTITY_PROVIDER_PORT)
      .useClass(ControlledIdentityProvider)
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(REPORT_PDF_GENERATOR_PORT)
      .useValue(compiler)
      .compile();

    app = module.createNestApplication({ logger: false });
    configureApplication(app);
    await app.init();
    db = app.get(DatabaseService).getConnection();
    owner = await startSession(app, SEED_EMAILS.teacherOne);
    foreign = await startSession(app, SEED_EMAILS.teacherTwo);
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

  it('serves the frozen 0.2.1 operation from the isolated controller', () => {
    const published = createOpenApiDocument(app!);
    const get = published.paths[openApiPath]?.get;
    expect(get).toBeDefined();
    expect(get).toEqual(candidate.paths?.[openApiPath]?.['get']);
    expect(published.components?.schemas?.['ErrorFase1']).toEqual(
      candidate.components?.schemas?.['ErrorFase1'],
    );
  });

  it('checks session, UUID, and resource ancestry before disclosing report status', async () => {
    await request(app!.getHttpServer())
      .get(path())
      .expect(401)
      .expect(({ body }) => {
        expect(body).toMatchObject({ codigo: 'SESION_REQUERIDA' });
      });
    await owner
      .get(path('formato-invalido'))
      .expect(400)
      .expect(({ body }) => {
        expect(body).toMatchObject({ codigo: 'SOLICITUD_INVALIDA' });
      });
    const rejectionForeign = await foreign.get(path()).expect(404);
    const rejectionMissing = await owner
      .get(path(randomUUID()))
      .expect(404);
    const otherSection = await owner
      .get(path().replace(sectionId, SEED_IDS.sections.calculusB))
      .expect(404);
    expect(rejectionForeign.body).toMatchObject({
      codigo: 'RECURSO_NO_ENCONTRADO',
    });
    expect(rejectionForeign.body).toEqual(rejectionMissing.body);
    expect(rejectionForeign.body).toEqual(otherSection.body);
    const pending = await owner.get(path()).expect(409);
    expect(pending.body).toMatchObject({ codigo: 'INFORME_PENDIENTE' });
    verifyResponse(pending);
  });

  it.each([1, 2])('confirms and downloads report bytes with version %i headers', async (version) => {
    db.prepare('UPDATE cuadernillo SET version = ? WHERE id = ?').run(
      version,
      bookletId,
    );
    const output = await app!
      .get<ReportPdfGeneratorPort>(REPORT_PDF_GENERATOR_PORT)
      .generate({ ...generateInput(), version });
    const objectId = await save(output);
    expect(storage.size()).toBe(1);
    await owner.get(path()).expect(409);

    runImmediateTransaction(db, () => {
      expect(confirm(objectId)).toBe(true);
      db.prepare(
        "UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1 WHERE id = ?",
      ).run(bookletId);
    });
    expect(
      db
        .prepare(
          'SELECT estado, sha256, tamano_bytes FROM objeto_privado WHERE id = ?',
        )
        .get(objectId),
    ).toEqual({
      estado: 'CONFIRMADO',
      sha256: output.sha256,
      tamano_bytes: output.sizeBytes,
    });

    const response = await owner
      .get(path())
      .expect(200)
      .expect('Content-Type', 'application/pdf')
      .expect(
        'Content-Disposition',
        `attachment; filename="informe-cuadernillo-${bookletId}-v${version}.pdf"`,
      )
      .expect('Cache-Control', 'no-store')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Content-Length', String(output.sizeBytes));
    expect(response.body).toEqual(output.pdfBytes);
    verifyResponse(response, true);
    await foreign.get(path()).expect(404);

    storage.failNextGet = true;
    const error = await owner.get(path()).expect(503);
    expect(error.body).toMatchObject({ codigo: 'DEPENDENCIA_NO_DISPONIBLE' });
    verifyResponse(error);
  });

  it('reconciles reservations from a rolled-back transaction and a lost lease', async () => {
    const output = await compiler.generate(generateInput());
    const first = await save(output);
    const second = await save(output);
    // The worker discards this result if it loses the lease before finalizing.
    const discarded = await save(output);

    expect(() =>
      runImmediateTransaction(db, () => {
        expect(confirm(first)).toBe(true);
        throw new Error('falla simulada antes del cierre de la cola');
      }),
    ).toThrow('falla simulada');
    expect(
      db.prepare('SELECT estado FROM objeto_privado WHERE id = ?').get(first),
    ).toEqual({ estado: 'PENDIENTE' });
    expect(
      db.prepare('SELECT objeto_id FROM informe_cuadernillo').all(),
    ).toEqual([]);
    await owner.get(path()).expect(409);

    runImmediateTransaction(db, () => {
      expect(confirm(second)).toBe(true);
      expect(confirm(first)).toBe(false);
      db.prepare(
        "UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1 WHERE id = ?",
      ).run(bookletId);
    });
    expect(
      db.prepare('SELECT objeto_id FROM informe_cuadernillo').all(),
    ).toEqual([{ objeto_id: second }]);

    const config = app!.get<AppConfig>(APP_CONFIG_KEY);
    const reconciler = new ReferenceWorkerService(
      new ExamsSqliteRepository(app!.get(DatabaseService)),
      storage,
      new ControlledReferenceSolver(),
      config,
    );
    expect(await reconciler.reconcilePendingObjects()).toBe(0);
    expect(storage.size()).toBe(3);
    const interval = (config.pendingObjectReconcileAgeSeconds + 1) * 1000;
    const onExpiry = Date.now() + interval;
    expect(
      await reconciler.reconcilePendingObjects(new Date(onExpiry)),
    ).toBe(2);
    expect(storage.size()).toBe(1);
    expect(
      await reconciler.reconcilePendingObjects(
        new Date(onExpiry + interval),
      ),
    ).toBe(2);
    expect(
      db
        .prepare(
          "SELECT id FROM objeto_privado WHERE estado = 'ELIMINADO' ORDER BY id",
        )
        .all(),
    ).toEqual([first, discarded].sort().map((id) => ({ id })));
    await owner.get(path()).expect(200);
  });

  it('keeps the reservation after an ambiguous PUT and refuses to confirm after expiry', async () => {
    const output = await compiler.generate(generateInput());
    storage.onAfterPut = () => {
      throw new ObjectStorageUnavailableError();
    };
    await expect(save(output)).rejects.toThrow(
      ObjectStorageUnavailableError,
    );
    const object = db
      .prepare<[], { id: string; estado: string }>(
        "SELECT id, estado FROM objeto_privado WHERE clave_almacenamiento LIKE 'informes/%'",
      )
      .get();
    expect(object?.estado).toBe('PENDIENTE');
    expect(storage.size()).toBe(1);
    db.prepare(
      "UPDATE objeto_privado SET reserva_expira_en = '2000-01-01' WHERE id = ?",
    ).run(object?.id);
    expect(runImmediateTransaction(db, () => confirm(object!.id))).toBe(
      false,
    );
    await owner.get(path()).expect(409);
  });

  it('reports compilation failure without creating objects or marking the booklet available', async () => {
    compiler.failNext = true;
    const port = app!.get<ReportPdfGeneratorPort>(REPORT_PDF_GENERATOR_PORT);
    await expect(port.generate(generateInput())).rejects.toThrow(
      ReportCompilationError,
    );
    expect(storage.size()).toBe(0);
    expect(
      db.prepare('SELECT objeto_id FROM informe_cuadernillo').all(),
    ).toEqual([]);
    await owner.get(path()).expect(409);
  });
});
