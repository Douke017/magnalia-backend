import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApplication } from '../src/bootstrap.js';
import { SafeLogger } from '../src/common/logging/safe-logger.js';
import { APP_CONFIG_KEY, validateAppEnv } from '../src/config/app.config.js';
import { setCurrentTerm } from '../src/database/current-term.js';
import { DatabaseService } from '../src/database/database.service.js';
import { migratePostgres } from '../src/database/postgres-migrator.js';
import { openPostgresPool } from '../src/database/sql-connection.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { ArtifactCache } from '../src/storage/artifact-cache.js';
import { serializePageTranscriptionYaml } from '../src/storage/yaml-document.js';
import { loadOriginalBookletTranscription } from '../src/modules/booklets/infrastructure/booklet-records.helpers.js';
import { BookletsWorkerService } from '../src/modules/booklets/application/booklets-worker.service.js';
import {
  BOOKLET_COMPARATOR,
  BOOKLET_PIPELINE_REPOSITORY,
  type BookletPipelineRepository,
  BOOKLET_TRANSCRIBER,
} from '../src/modules/booklets/application/ports/booklet-pipeline.port.js';
import { REFERENCE_SOLVER_PORT } from '../src/modules/exams/application/ports/reference-solver.port.js';
import { ReferenceWorkerService } from '../src/modules/exams/application/reference-worker.service.js';
import { REPORT_PDF_GENERATOR_PORT, ReportCompilationError } from '../src/modules/reports/application/ports/report-pdf-generator.port.js';
import { TypstCliCompilerAdapter } from '../src/modules/reports/infrastructure/typst-cli-compiler.adapter.js';
import { OBJECT_STORAGE_PORT } from '../src/storage/object-storage.port.js';
import { ControlledComparison } from './doubles/controlled-comparison.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledReferenceSolver } from './doubles/controlled-reference-solver.js';
import { ControlledReportCompiler } from './doubles/controlled-report-compiler.js';
import { ControlledTranscription } from './doubles/controlled-transcription.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import { buildXlsxBuffer } from './helpers/xlsx-fixture.js';

const postgresUrl = process.env['TEST_POSTGRES_URL'];
const typstBin = process.env['TEST_TYPST_BIN'];
const testPdf = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
);
const testPage = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
]);

describe.runIf(Boolean(postgresUrl))(
  'PostgreSQL 16 end-to-end 26-table zero-JSON academic workflow',
  () => {
    it('enforces 3NF 26-table zero-JSON schema, R2 YAML/Markdown cache, subject rubric P1-09 matrix, NUMERIC(6,2) 2.91 precision, booklet pipeline, and Typst PDF download', async () => {
      const schema = 'e2e_' + randomUUID().replaceAll('-', '');
      const admin = openPostgresPool(postgresUrl!);
      const url = new URL(postgresUrl!);
      url.searchParams.set('options', `-c search_path=${schema}`);
      const setupPool = openPostgresPool(url.href);
      let app: INestApplication | undefined;
      try {
        await admin.query(`CREATE SCHEMA ${schema}`);
        expect(await migratePostgres(setupPool)).toBe(true);
        expect(await migratePostgres(setupPool)).toBe(false);

        const solver = new ControlledReferenceSolver();
        const transcriber = new ControlledTranscription();
        const objectStorage = new InMemoryObjectStorage();
        transcriber.pages.set(1, [
          {
            ejercicio: '1',
            latex: 'x=2',
            lectura: 'LEGIBLE',
            marcaCierre: 'RESPUESTA',
          },
        ]);
        solver.enqueue({
          kind: 'COMPLETA',
          ejercicios: [
            {
              ejercicio: '1',
              enunciado: 'Resolver 2x=4.',
              pasos: [{ numero: 1, latex: 'x=2' }],
              criterioResultado: {
                resultadoEsperado: 'x=2',
                puntajeMaximo: 2.91,
              },
            },
          ],
        });
        const config = validateAppEnv({
          NODE_ENV: 'test',
          DATABASE_URL: url.href,
          ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
          SESSION_SECRET: 'postgres-e2e-secreto-de-prueba',
          GOOGLE_CLIENT_ID: '000000000000-test.apps.googleusercontent.com',
          GOOGLE_CLIENT_SECRET: 'GOCSPX-postgres-test',
          GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
          CORS_ORIGIN: 'https://frontend.example.com',
          S3_ENDPOINT: 'http://localhost:9000',
          S3_BUCKET: 'test-bucket',
          S3_ACCESS_KEY_ID: 'test-key',
          S3_SECRET_ACCESS_KEY: 'test-secret',
        });
        const reportCompiler = typstBin
          ? new TypstCliCompilerAdapter(typstBin, 30_000)
          : new ControlledReportCompiler();
        SafeLogger.info({
          operation: 'e2e.bootstrap',
          event: 'report_compiler_configured',
          provider: typstBin ? 'typst-cli-real' : 'controlled-report-compiler',
        });
        const makeModule = () =>
          Test.createTestingModule({
            imports: [AppModule],
          })
            .overrideProvider(APP_CONFIG_KEY)
            .useValue(config)
            .overrideProvider(IDENTITY_PROVIDER_PORT)
            .useClass(ControlledIdentityProvider)
            .overrideProvider(OBJECT_STORAGE_PORT)
            .useValue(objectStorage)
            .overrideProvider(REFERENCE_SOLVER_PORT)
            .useValue(solver)
            .overrideProvider(BOOKLET_TRANSCRIBER)
            .useValue(transcriber)
            .overrideProvider(BOOKLET_COMPARATOR)
            .useClass(ControlledComparison)
            .overrideProvider(REPORT_PDF_GENERATOR_PORT)
            .useValue(reportCompiler)
            .compile();
        const testing = await makeModule();
        app = testing.createNestApplication({ logger: false });
        configureApplication(app);
        await app.init();

        const sql = app.get(DatabaseService).sql;

        // 1. Structural assertions: 26 base tables + 48 indexed FKs + 8 puntaje domain columns + 1 view + 0 JSON/JSONB/BYTEA columns.
        const baseTableCount = await sql
          .prepare<[string], { total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM information_schema.tables
             WHERE table_schema = ?
               AND table_type = 'BASE TABLE'
               AND table_name <> 'migraciones_aplicadas'`,
          )
          .get(schema);
        expect(baseTableCount?.total).toBe(26);

        const fkStats = await sql
          .prepare<[string], { fks: number; unindexed: number }>(
            `SELECT
               COUNT(*)::int AS fks,
               COUNT(*) FILTER (
                 WHERE NOT EXISTS (
                   SELECT 1
                   FROM pg_index i
                   WHERE i.indrelid = c.conrelid
                     AND i.indisvalid
                     AND i.indpred IS NULL
                     AND i.indnkeyatts >= cardinality(c.conkey)
                     AND NOT EXISTS (
                       SELECT 1 FROM generate_subscripts(c.conkey, 1) AS k
                       WHERE i.indkey[k - 1] IS DISTINCT FROM c.conkey[k]
                     )
                 )
               )::int AS unindexed
             FROM pg_constraint c
             JOIN pg_namespace n ON n.oid = c.connamespace
             WHERE c.contype = 'f' AND n.nspname = ?`,
          )
          .get(schema);
        expect(fkStats).toEqual({ fks: 51, unindexed: 0 });

        const puntajeDomainCount = await sql
          .prepare<[string], { total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM information_schema.columns
             WHERE table_schema = ?
               AND column_name LIKE 'puntaje_%'
               AND domain_name = 'puntaje'`,
          )
          .get(schema);
        expect(puntajeDomainCount?.total).toBe(8);

        await expect(
          sql.prepare('SELECT puntaje_exacto(2.915)').get(),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          sql.prepare('SELECT puntaje_exacto(6.004)').get(),
        ).rejects.toMatchObject({ code: '23514' });

        const viewCount = await sql
          .prepare<[string], { total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM information_schema.views
             WHERE table_schema = ?
               AND table_name = 'v_resumen_errores_paralelo'`,
          )
          .get(schema);
        expect(viewCount?.total).toBe(1);

        const forbiddenColumns = await sql
          .prepare<
            [string],
            { table_name: string; column_name: string; data_type: string }
          >(
            `SELECT table_name, column_name, data_type
             FROM information_schema.columns
             WHERE table_schema = ?
               AND data_type IN ('json', 'jsonb', 'bytea')`,
          )
          .all(schema);
        expect(forbiddenColumns).toEqual([]);

        const obsoleteTables = await sql
          .prepare<[string], { table_name: string }>(
            `SELECT table_name
             FROM information_schema.tables
             WHERE table_schema = ?
               AND table_name IN (
                 'oauth_estado',
                 'evento_examen',
                 'confirmacion_referencia',
                 'referencia_examen',
                 'cuadernillo_transcripcion_pagina',
                 'cuadernillo_valoracion_item',
                 'cuadernillo_observacion',
                 'informe_cuadernillo'
               )`,
          )
          .all(schema);
        expect(obsoleteTables).toEqual([]);

        const teacher = randomUUID();
        const foreignTeacher = randomUUID();
        const term = randomUUID();
        const email = 'docente-prueba@ucb.edu.bo';
        const foreignEmail = 'docente-ajeno@ucb.edu.bo';
        await sql
          .prepare(
            "INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en) VALUES (?, ?, 'Docente', 'DOCENTE', ?)",
          )
          .run(teacher, email, '2026-01-01T00:00:00.000Z');
        await sql
          .prepare(
            "INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en) VALUES (?, ?, 'Docente Ajeno', 'DOCENTE', ?)",
          )
          .run(foreignTeacher, foreignEmail, '2026-01-01T00:00:00.000Z');
        await sql
          .prepare(
            "INSERT INTO semestre (id, periodo, vigente) VALUES (?, '1-2026', TRUE)",
          )
          .run(term);

        const agent = request.agent(app.getHttpServer());
        const start = await agent.get('/api/auth/google').expect(302);
        const state = new URL(
          String(start.headers['location']),
        ).searchParams.get('state');
        const callback = await agent
          .get('/api/auth/google/callback')
          .query({ code: `test:${email}`, state })
          .expect(302);
        const redirectLocation = String(callback.headers['location']);
        expect(redirectLocation).toMatch(
          /^https:\/\/frontend\.example\.com\/paralelos#sesion=/,
        );
        const bearerToken = decodeURIComponent(
          redirectLocation.split('#sesion=')[1]!,
        );

        await request(app.getHttpServer())
          .get('/api/paralelos')
          .set('Authorization', `Bearer ${bearerToken}`)
          .expect(200);

        const section = (
          await agent
            .post('/api/paralelos')
            .send({
              semestreId: term,
              materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
              designacion: 'Paralelo 1',
            })
            .expect(201)
        ).body.id as string;
        const sectionRoute = `/api/paralelos/${section}`;

        const foreignAgent = request.agent(app.getHttpServer());
        const foreignStart = await foreignAgent
          .get('/api/auth/google')
          .expect(302);
        const foreignState = new URL(
          String(foreignStart.headers['location']),
        ).searchParams.get('state');
        const foreignLogin = await foreignAgent
          .get('/api/auth/google/callback')
          .query({ code: `test:${foreignEmail}`, state: foreignState })
          .expect(302);
        await foreignAgent.get(sectionRoute).expect(404);
        await foreignAgent.get(sectionRoute + '/rubrica').expect(404);

        // Cross-teacher section designation uniqueness on the same subject & term returns 409.
        await foreignAgent
          .post('/api/paralelos')
          .send({
            semestreId: term,
            materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
            designacion: 'Paralelo 1',
          })
          .expect(409);

        // Verify auto-provisioned editable 3-criterion GENERAL rubric template (P1-03).
        const initialRubric = (
          await agent.get(sectionRoute + '/rubrica').expect(200)
        ).body;
        expect(initialRubric.confirmada).toBe(false);
        expect(initialRubric.criterios).toHaveLength(3);
        expect(
          initialRubric.criterios.every(
            (c: { grupoCodigo: string; activo: boolean }) =>
              c.grupoCodigo === 'GENERAL' && c.activo,
          ),
        ).toBe(true);

        // Verify 4-element competency limit per section.
        const item = (
          await agent
            .post(sectionRoute + '/elementos')
            .send({ nombre: 'Límites' })
            .expect(201)
        ).body.id as string;
        await agent
          .post(sectionRoute + '/elementos')
          .send({ nombre: 'Derivadas' })
          .expect(201);
        await agent
          .post(sectionRoute + '/elementos')
          .send({ nombre: 'Integrales' })
          .expect(201);
        await agent
          .post(sectionRoute + '/elementos')
          .send({ nombre: 'Series' })
          .expect(201);
        await agent
          .post(sectionRoute + '/elementos')
          .send({ nombre: 'Extra' })
          .expect(409);

        // Import roster via XLSX and verify student cannot log in as teacher (403).
        const studentEmail = 'alumno-prueba@ucb.edu.bo';
        const xlsx = buildXlsxBuffer([
          {
            name: 'Nomina',
            rows: [
              ['nombre', 'correo'],
              ['Estudiante de prueba', studentEmail],
            ],
          },
        ]);
        await agent
          .post(sectionRoute + '/nomina/importaciones')
          .attach('archivo', xlsx, {
            filename: 'nomina.xlsx',
            contentType:
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          })
          .expect(200);
        const enrollment = (
          await agent.get(sectionRoute + '/nomina').expect(200)
        ).body[0].id as string;

        const student = request.agent(app.getHttpServer());
        const studentStart = await student.get('/api/auth/google').expect(302);
        const studentState = new URL(
          String(studentStart.headers['location']),
        ).searchParams.get('state');
        await student
          .get('/api/auth/google/callback')
          .query({ code: `test:${studentEmail}`, state: studentState })
          .expect(403);
        await student.get(sectionRoute + '/nomina').expect(401);

        for (const invalidMax of ['100.01', '-0.01', '5.001']) {
          await agent.post(sectionRoute + '/examenes')
            .set('Idempotency-Key', randomUUID())
            .field('elementoId', item)
            .field('titulo', 'Escala inválida')
            .field('puntajeMaximo', invalidMax)
            .attach('archivo', testPdf, { filename: 'enunciado.pdf', contentType: 'application/pdf' })
            .expect(400);
        }
        // Create exam with exact 2-decimal score 2.91 (DN-38 NUMERIC(6,2)).
        const exam = (
          await agent
            .post(sectionRoute + '/examenes')
            .set('Idempotency-Key', randomUUID())
            .field('elementoId', item)
            .field('titulo', 'Examen PostgreSQL')
            .field('puntajeMaximo', '2.91')
            .attach('archivo', testPdf, {
              filename: 'enunciado.pdf',
              contentType: 'application/pdf',
            })
            .expect(202)
        ).body.id as string;
        const examRoute = sectionRoute + '/examenes/' + exam;

        const foreignToken = decodeURIComponent(String(foreignLogin.headers.location).split('#sesion=')[1]!);
        await request(app.getHttpServer()).get(examRoute + '/eventos')
          .set('Authorization', 'Bearer ' + foreignToken).timeout(3000).expect(404);

        // Verify SSE strictly rejects session tokens passed in query string (D5 security fix).
        await request(app.getHttpServer())
          .get(examRoute + '/eventos')
          .query({ sesion: bearerToken })
          .expect(401);

        await agent.delete(`${sectionRoute}/elementos/${item}`).expect(409);
        await expect(
          sql
            .prepare('DELETE FROM elemento_competencia WHERE id = ?')
            .run(item),
        ).rejects.toMatchObject({ code: '23503' });

        // Open a live SSE stream over PostgreSQL LISTEN/NOTIFY before submitting the booklet.
        const serverAddress = app.getHttpServer().listen().address();
        const port =
          typeof serverAddress === 'object' && serverAddress !== null
            ? serverAddress.port
            : 0;
        const sseAbort = new AbortController();
        const sseRes = await fetch(
          `http://127.0.0.1:${port}${examRoute}/eventos`,
          {
            headers: {
              Accept: 'text/event-stream',
              Authorization: `Bearer ${bearerToken}`,
            },
            signal: sseAbort.signal,
          },
        );
        expect(sseRes.status).toBe(200);
        const sseReader = sseRes.body!.getReader();
        const sseDecoder = new TextDecoder();
        let sseBuffer = '';
        while (!sseBuffer.includes(': connected')) {
          const chunk = await sseReader.read();
          if (chunk.done) break;
          sseBuffer += sseDecoder.decode(chunk.value, { stream: true });
        }
        expect(sseBuffer).toContain(': connected');

        const booklet = await agent
          .post(examRoute + '/cuadernillos')
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', enrollment)
          .field('hojasCompletas', 'true')
          .attach('paginas', testPage, {
            filename: 'hoja.png',
            contentType: 'image/png',
          })
          .expect(202);
        const path = String(booklet.headers['location']);

        while (!sseBuffer.includes('"cambio":"recepcion"')) {
          const chunk = await sseReader.read();
          if (chunk.done) break;
          sseBuffer += sseDecoder.decode(chunk.value, { stream: true });
        }
        sseAbort.abort();
        await sseReader.cancel().catch(() => undefined);
        expect(sseBuffer).toContain(`"examenId":"${exam}"`);
        expect(sseBuffer).toContain('"tipo":"cuadernillo"');
        expect(sseBuffer).toContain('"cambio":"recepcion"');

        // A fresh Nest context receives only shared storage and the durable queue.
        const firstProcessor = await makeModule();
        try {
          await firstProcessor.init();
          const processor = firstProcessor.get(BookletsWorkerService);
          expect(await processor.processNextJob()).toMatchObject({
            processed: true,
          });
        } finally {
          await firstProcessor.close();
        }
        const worker = app.get(BookletsWorkerService);
        expect((await agent.get(path).expect(200)).body.estado).toBe(
          'ESPERA_REFERENCIA',
        );
        expect(
          await app.get(ReferenceWorkerService).processNextJob(),
        ).toMatchObject({
          finalStatus: 'LISTA',
        });
        const statementDetail = (await agent.get(examRoute).expect(200)).body;
        expect(statementDetail.referencia[0]).toMatchObject({
          enunciado: 'Resolver 2x=4.',
          pasos: [{ numero: 1, latex: 'x=2' }],
        });
        const comparison = app.get<ControlledComparison>(BOOKLET_COMPARATOR);
        const alreadyRead = transcriber.calls.length;
        const waiting = (await agent.get(path).expect(200)).body;
        expect(waiting.estado).toBe('ESPERA_RUBRICA');
        expect(waiting.transcripcion.length).toBeGreaterThan(0);
        expect(waiting.puedeCorregir).toBe(false);
        await agent
          .post(path + '/correcciones')
          .send({
            actualizadoEnBase: waiting.actualizadoEn,
            puntaje: { ejercicioId: randomUUID(), puntos: 0 },
          })
          .expect(409);
        expect(
          (await agent.get(examRoute + '/cuadernillos').expect(200)).body[0]
            .estado,
        ).toBe('ESPERA_RUBRICA');
        for (let attempt = 0; attempt < 4; attempt++) {
          expect(await worker.processNextJob()).toMatchObject({
            processed: false,
          });
        }
        expect(comparison.calls).toHaveLength(0);
        expect(
          await sql
            .prepare(
              'SELECT intentos,estado FROM trabajo_cola WHERE referencia_entidad_id=?',
            )
            .get(booklet.body.id),
        ).toMatchObject({ intentos: 0, estado: 'EN_COLA' });
        // P1-09 Matrix: Create Paralelo 2 of MAT-101 (shared teacher_subject) and MAT-202 (distinct subject).
        const otherSection = (
          await agent
            .post('/api/paralelos')
            .send({
              semestreId: term,
              materia: { codigo: 'MAT-101', nombre: 'Cálculo I' },
              designacion: 'Paralelo 2',
            })
            .expect(201)
        ).body.id as string;
        const otherItem = (
          await agent
            .post(`/api/paralelos/${otherSection}/elementos`)
            .send({ nombre: 'Vectores' })
            .expect(201)
        ).body.id as string;
        const closedExamInParallel2 = (
          await agent
            .post(`/api/paralelos/${otherSection}/examenes`)
            .set('Idempotency-Key', randomUUID())
            .field('elementoId', otherItem)
            .field('titulo', 'Parcial Cerrado P2')
            .field('puntajeMaximo', '10')
            .attach('archivo', testPdf, {
              filename: 'enunciado-p2.pdf',
              contentType: 'application/pdf',
            })
            .expect(202)
        ).body.id as string;

        const distinctSubjectSection = (
          await agent
            .post('/api/paralelos')
            .send({
              semestreId: term,
              materia: { codigo: 'MAT-202', nombre: 'Álgebra Lineal' },
              designacion: 'Paralelo 1',
            })
            .expect(201)
        ).body.id as string;
        const distinctItem = (
          await agent
            .post(`/api/paralelos/${distinctSubjectSection}/elementos`)
            .send({ nombre: 'Matrices' })
            .expect(201)
        ).body.id as string;
        await agent
          .post(`/api/paralelos/${distinctSubjectSection}/examenes`)
          .set('Idempotency-Key', randomUUID())
          .field('elementoId', distinctItem)
          .field('titulo', 'Parcial Algebra')
          .field('puntajeMaximo', '15')
          .attach('archivo', testPdf, {
            filename: 'enunciado-alg.pdf',
            contentType: 'application/pdf',
          })
          .expect(202);

        // M09: Closing Parcial Cerrado P2 requires reference CONFIRMADA first.
        await expect(
          sql
            .prepare(
              "UPDATE examen SET estado_ciclo = 'CERRADO', cerrado_por = ?, cerrado_en = ? WHERE id = ?",
            )
            .run(teacher, '2026-03-01T00:00:00.000Z', closedExamInParallel2),
        ).rejects.toMatchObject({ code: '23514' });

        solver.enqueue({
          kind: 'COMPLETA',
          ejercicios: [
            {
              ejercicio: '1',
              pasos: [{ numero: 1, latex: 'v=1' }],
              criterioResultado: {
                resultadoEsperado: 'v=1',
                puntajeMaximo: 10,
              },
            },
          ],
        });
        expect(
          await app.get(ReferenceWorkerService).processNextJob(),
        ).toMatchObject({
          finalStatus: 'LISTA',
        });

        // Close Parcial Cerrado P2 (0 unconfirmed booklets, reference CONFIRMADA) and verify impact preview excludes CERRADO exams.
        await sql
          .prepare(
            "UPDATE examen SET estado_ciclo = 'CERRADO', cerrado_por = ?, cerrado_en = ? WHERE id = ?",
          )
          .run(teacher, '2026-03-01T00:00:00.000Z', closedExamInParallel2);

        const closedWeightPreview = await agent
          .get(
            `/api/paralelos/${otherSection}/examenes/${closedExamInParallel2}/impacto-ponderacion`,
          )
          .expect(200);
        expect(closedWeightPreview.body.afectados).toHaveLength(0);
        expect(closedWeightPreview.body.excluidosCerrados).toHaveLength(1);

        const impactBeforeReopen = (
          await agent.get(sectionRoute + '/rubrica/impacto').expect(200)
        ).body;
        expect(
          impactBeforeReopen.afectados.map(
            (e: { examenId: string }) => e.examenId,
          ),
        ).toEqual([exam]);
        expect(
          impactBeforeReopen.excluidosCerrados.map(
            (e: { examenId: string }) => e.examenId,
          ),
        ).toEqual([closedExamInParallel2]);

        // Reopen Parcial Cerrado P2 (C10: CERRADO -> REABIERTO in current term) and verify it now enters impact preview!
        await sql
          .prepare(
            "UPDATE examen SET estado_ciclo = 'REABIERTO', cerrado_por = NULL, cerrado_en = NULL WHERE id = ?",
          )
          .run(closedExamInParallel2);

        // C10: REABIERTO cannot return to ABIERTO and blocks new booklet deliveries (409).
        await expect(
          sql
            .prepare("UPDATE examen SET estado_ciclo = 'ABIERTO' WHERE id = ?")
            .run(closedExamInParallel2),
        ).rejects.toMatchObject({ code: '23514' });

        await agent
          .post(`/api/paralelos/${otherSection}/nomina/importaciones`)
          .attach('archivo', xlsx, {
            filename: 'nomina-p2.xlsx',
            contentType:
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          })
          .expect(200);
        const enrollmentP2 = (
          await agent.get(`/api/paralelos/${otherSection}/nomina`).expect(200)
        ).body[0].id as string;

        await agent
          .post(
            `/api/paralelos/${otherSection}/examenes/${closedExamInParallel2}/cuadernillos`,
          )
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', enrollmentP2)
          .field('hojasCompletas', 'true')
          .attach('paginas', testPage, {
            filename: 'hoja.png',
            contentType: 'image/png',
          })
          .expect(409);

        const p2Enrollment = `/api/paralelos/${otherSection}/nomina/${enrollmentP2}`;
        await foreignAgent.delete(p2Enrollment).expect(404);
        await agent.delete(sectionRoute + '/nomina/' + enrollment).expect(409);
        await agent.delete(p2Enrollment).expect(204);
        await agent.delete(p2Enrollment).expect(404);
        expect(
          (await agent.get(sectionRoute + '/nomina').expect(200)).body[0].id,
        ).toBe(enrollment);

        const impactAfterReopen = (
          await agent.get(sectionRoute + '/rubrica/impacto').expect(200)
        ).body;
        expect(impactAfterReopen.afectados).toHaveLength(2);
        expect(
          impactAfterReopen.afectados.map(
            (e: { examenId: string }) => e.examenId,
          ),
        ).toEqual(expect.arrayContaining([exam, closedExamInParallel2]));
        expect(impactAfterReopen.excluidosCerrados).toHaveLength(0);

        // Weight impact preview is scoped strictly to the single target exam (P1-07).
        const weightImpact = (
          await agent.get(`${examRoute}/impacto-ponderacion`).expect(200)
        ).body;
        expect(weightImpact.afectados).toHaveLength(1);
        expect(weightImpact.afectados[0].examenId).toBe(exam);

        // Save confirmed subject rubric (.yaml RUBRICA_DOC in R2) and verify Paralelo 2 shares it while MAT-202 does not.
        const firstKey = randomUUID();
        const initialPayload = {
          rubricaHashBase: null,
          criterios: [
            {
              id: initialRubric.criterios[0].id,
              grupoCodigo: 'GENERAL',
              orden: 1,
              nombre: 'Planteamiento exacto',
              descripcion: 'Formula correctamente el modelo matemático.',
              activo: true,
            },
            {
              grupoCodigo: 'LIMITES',
              orden: 1,
              nombre: 'Justificación de indeterminación',
              descripcion: 'Identifica la forma indeterminada antes de operar.',
              activo: true,
            },
          ],
        };
        const publish = (
          key: string,
          payload: typeof initialPayload,
          impact: string,
        ) =>
          agent
            .put(sectionRoute + '/rubrica')
            .set('Idempotency-Key', key)
            .send({ ...payload, impactoHashBase: impact });
        const staleImpact = await publish(
          randomUUID(),
          initialPayload,
          impactBeforeReopen.impactoHash,
        ).expect(409);
        expect(staleImpact.body.codigo).toBe('RUBRICA_IMPACTO_OBSOLETO');
        expect(
          (await agent.get(sectionRoute + '/rubrica').expect(200)).body
            .confirmada,
        ).toBe(false);
        // Reject confirming a subject rubric without at least one active GENERAL criterion in Phase 1 (Audit Finding 4).
        const onlySpecificActive = await publish(
          randomUUID(),
          {
            ...initialPayload,
            criterios: [
              { ...initialPayload.criterios[0]!, activo: false },
              { ...initialPayload.criterios[1]!, activo: true },
            ],
          },
          impactAfterReopen.impactoHash,
        ).expect(400);
        expect(onlySpecificActive.body.codigo).toBe('SOLICITUD_INVALIDA');

        const retryA = () =>
          publish(firstKey, initialPayload, impactAfterReopen.impactoHash);
        const savedRubricOutcome = (await retryA().expect(200)).body;
        // A semester change while the comparator is running must not commit
        // grades, discard page checkpoints or be reported as a model timeout.
        comparison.nextHandler = async (input) => {
          await setCurrentTerm(sql, null);
          return new ControlledComparison().compare(input);
        };
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'FALLIDO',
        });
        expect(
          (await agent.get(path).expect(200)).body.incidencia,
        ).toMatchObject([
          { codigo: 'SEMESTRE_NO_VIGENTE', reintentable: true },
        ]);
        expect(
          (await agent.post(path + '/reintentos').expect(409)).body.codigo,
        ).toBe('CONFLICTO_ACADEMICO');
        expect(comparison.calls).toHaveLength(1);
        expect(
          await sql.prepare('SELECT 1 FROM valoracion_ejercicio').all(),
        ).toHaveLength(0);
        comparison.nextHandler = null;
        await setCurrentTerm(sql, '1-2026');
        await agent.post(path + '/reintentos').expect(202);
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
        });
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
        });

        expect(transcriber.calls).toHaveLength(alreadyRead);
        expect(comparison.calls).toHaveLength(2);

        // Reconnect two sessions independently and reconcile with the persisted state.
        const secondSession = request.agent(app.getHttpServer());
        const secondLogin = await secondSession
          .get('/api/auth/google')
          .expect(302);
        const state2 = new URL(
          String(secondLogin.headers.location),
        ).searchParams.get('state');
        const callback2 = await secondSession
          .get('/api/auth/google/callback')
          .query({ code: `test:${email}`, state: state2 })
          .expect(302);
        const token2 = decodeURIComponent(
          String(callback2.headers.location).split('#sesion=')[1]!,
        );
        expect(token2).not.toBe(bearerToken);
        const reconnect = async (token: string) => {
          const controller = new AbortController();
          const stop = setTimeout(() => controller.abort(), 5000);
          try {
            const stream = await fetch(
              `http://127.0.0.1:${port}${examRoute}/eventos`,
              {
                headers: {
                  Accept: 'text/event-stream',
                  Authorization: `Bearer ${token}`,
                },
                signal: controller.signal,
              },
            );
            expect(stream.status).toBe(200);
            const reader = stream.body!.getReader();
            let firstEvent = '';
            while (!firstEvent.includes(': connected')) {
              const chunk = await reader.read();
              if (chunk.done) break;
              firstEvent += new TextDecoder().decode(chunk.value);
            }
            expect(firstEvent).toContain(': connected');
            const current = await request(app!.getHttpServer())
              .get(path)
              .set('Authorization', `Bearer ${token}`)
              .expect(200);
            expect(current.body.estado).toBe('LISTO');
          } finally {
            clearTimeout(stop);
            controller.abort();
          }
        };
        await reconnect(token2);
        await Promise.all([reconnect(token2), reconnect(bearerToken)]);

        expect((await retryA().expect(200)).body.rubrica).toEqual(
          savedRubricOutcome.rubrica,
        );
        const changedPreview = await publish(
          firstKey,
          initialPayload,
          impactBeforeReopen.impactoHash,
        ).expect(409);
        expect(changedPreview.body.codigo).toBe('CLAVE_REUTILIZADA');
        const different = {
          ...initialPayload,
          criterios: initialPayload.criterios.slice(0, 1),
        };
        expect(
          (
            await publish(
              firstKey,
              different,
              impactAfterReopen.impactoHash,
            ).expect(409)
          ).body.codigo,
        ).toBe('CLAVE_REUTILIZADA');
        const savedRubric = savedRubricOutcome.rubrica;
        expect(savedRubric.confirmada).toBe(true);
        expect(savedRubric.rubricaHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(savedRubric.criterios).toHaveLength(2);
        expect(savedRubricOutcome.impacto.afectados).toHaveLength(2);

        const sharedInParallel2 = (
          await agent.get(`/api/paralelos/${otherSection}/rubrica`).expect(200)
        ).body;
        expect(sharedInParallel2.rubricaHash).toBe(savedRubric.rubricaHash);
        expect(sharedInParallel2.criterios).toEqual(savedRubric.criterios);

        // Publish rubric V2 and verify V1 criteria remain preserved in criterio_rubrica by rubrica_objeto_id (DN-05/DN-40).
        const savedRubricV2Outcome = (
          await secondSession
            .put(`/api/paralelos/${otherSection}/rubrica`)
            .set('Idempotency-Key', randomUUID())
            .send({
              rubricaHashBase: savedRubric.rubricaHash,
              criterios: [
                {
                  id: savedRubric.criterios[0].id,
                  grupoCodigo: 'GENERAL',
                  orden: 1,
                  nombre: 'Planteamiento exacto v2',
                  descripcion: 'Formula y justifica el modelo matemático.',
                  activo: true,
                },
                {
                  id: savedRubric.criterios[1].id,
                  grupoCodigo: 'LIMITES',
                  orden: 1,
                  nombre: 'Justificación de indeterminación',
                  descripcion:
                    'Identifica la forma indeterminada o racionaliza.',
                  activo: true,
                },
                {
                  grupoCodigo: 'GENERAL',
                  orden: 2,
                  nombre: 'Desactivado',
                  descripcion: 'Fuera del contexto de comparación.',
                  activo: false,
                },
              ],
            })
            .expect(200)
        ).body;
        expect(savedRubricV2Outcome.rubrica.rubricaHash).not.toBe(
          savedRubric.rubricaHash,
        );
        const countRubricObjects = async () =>
          sql
            .prepare(
              "SELECT count(*)::int AS total FROM objeto_privado WHERE proposito = 'RUBRICA_DOC'",
            )
            .get();
        const countBeforeRetry = await countRubricObjects();
        expect(countBeforeRetry).toEqual({ total: 2 });
        const obsoleteRetry = await retryA().expect(409);
        expect(obsoleteRetry.body).toMatchObject({
          codigo: 'RUBRICA_VERSION_OBSOLETA',
          rubricaHashActual: savedRubricV2Outcome.rubrica.rubricaHash,
        });
        expect(await countRubricObjects()).toEqual(countBeforeRetry);
        expect(
          (await agent.get(sectionRoute + '/rubrica').expect(200)).body
            .rubricaHash,
        ).toBe(savedRubricV2Outcome.rubrica.rubricaHash);
        const storedVersions = await sql
          .prepare<[string], { versions: number; total_rows: number }>(
            `SELECT
               COUNT(DISTINCT rubrica_objeto_id)::int AS versions,
               COUNT(*)::int AS total_rows
             FROM criterio_rubrica
             WHERE docente_materia_id = ?`,
          )
          .get(savedRubric.docenteMateriaId);
        expect(storedVersions).toEqual({ versions: 2, total_rows: 5 });

        const historyPath = sectionRoute + '/rubrica/historial';
        await foreignAgent.get(historyPath).expect(404);
        await agent.get('/api/paralelos/' + distinctSubjectSection + '/rubrica/historial').expect(200, []);
        const prior = (await secondSession.get('/api/paralelos/' + otherSection + '/rubrica/historial').expect(200)).body;
        expect(prior).toEqual([savedRubric]);
        const separateSubjectRubric = (
          await agent
            .get(`/api/paralelos/${distinctSubjectSection}/rubrica`)
            .expect(200)
        ).body;
        expect(separateSubjectRubric.confirmada).toBe(false);

        expect(comparison.calls[0].rubric).toEqual([
          {
            nombre: 'Planteamiento exacto',
            descripcion: 'Formula correctamente el modelo matemático.',
          },
        ]);
        const spare = 'segunda-inscripcion@ucb.edu.bo';
        await agent
          .post(sectionRoute + '/nomina/importaciones')
          .attach(
            'archivo',
            Buffer.from('nombre,correo\nSegunda inscripción,' + spare + '\n'),
            { filename: 'alumno.csv', contentType: 'text/csv' },
          )
          .expect(200);
        const roster = (await agent.get(sectionRoute + '/nomina').expect(200))
          .body as { correo: string; id: string }[];
        const spareId = roster.find((r) => r.correo === spare)!.id;
        const collection = examRoute + '/cuadernillos';
        const receive = async (studentId = spareId) => {
          const received = await agent
            .post(collection)
            .set('Idempotency-Key', randomUUID())
            .field('inscripcionId', studentId)
            .field('hojasCompletas', 'true')
            .attach('paginas', testPage, {
              filename: 'hoja.png',
              contentType: 'image/png',
            })
            .expect(202);
          return String(received.headers['location']);
        };
        const spareRow = async () => {
          const rows = (await agent.get(collection).expect(200)).body as {
            inscripcionId: string;
            actualizadoEn: string;
            puedeEliminar: boolean;
          }[];
          return rows.find((r) => r.inscripcionId === spareId)!;
        };
        const failedPath = await receive();
        const queued = await spareRow();
        expect(queued.puedeEliminar).toBe(false);
        await agent
          .delete(failedPath)
          .query({ actualizadoEnBase: queued.actualizadoEn })
          .expect(409);
        const failedId = failedPath.split('/').at(-1)!;
        await sql
          .prepare(
            `UPDATE trabajo_cola SET estado='FALLIDO' WHERE referencia_entidad_id=?`,
          )
          .run(failedId);
        await sql
          .prepare(`UPDATE cuadernillo SET estado_proceso='FALLIDO' WHERE id=?`)
          .run(failedId);
        const failed = await spareRow();
        expect(failed.puedeEliminar).toBe(true);
        await agent
          .delete(failedPath)
          .query({ actualizadoEnBase: failed.actualizadoEn })
          .expect(204);
        // A valid page can have no legible expression. The teacher must still
        // receive a weighted item with an editable score, never an automatic zero.
        const savedReading = transcriber.pages.get(1)!;
        const previousComparisons = comparison.calls.length;
        for (const empty of [false, true]) {
          transcriber.pages.set(
            1,
            empty ? [] : [{ ejercicio: '1', latex: null, lectura: 'DUDOSA' }],
          );
          const manualPath = await receive();
          for (let i = 0; i < 3; i++) await worker.processNextJob();
          const manual = (await agent.get(manualPath).expect(200)).body;
          expect(manual.estado).toBe('LISTO');
          expect(manual.puedeCorregir).toBe(true);
          expect(manual.informeDisponible).toBe(true);
          expect(manual.transcripcion).toHaveLength(empty ? 0 : 1);
          expect(manual.puntajeEstimado).toBeNull();
          expect(manual.valoracionPorResultado.items).toMatchObject([
            { estado: 'PENDIENTE', puntos: null, puntajeMaximo: 2.91 },
          ]);
          expect(comparison.calls).toHaveLength(previousComparisons);
          await agent
            .delete(manualPath)
            .query({ actualizadoEnBase: manual.actualizadoEn })
            .expect(204);
        }
        transcriber.pages.set(1, savedReading);
        const provisional = await receive();
        for (let i = 0; i < 3; i++) await worker.processNextJob();
        const ready = await spareRow();
        expect(ready.puedeEliminar).toBe(true);
        expect(comparison.calls.at(-1)?.rubric).toEqual([
          {
            nombre: 'Planteamiento exacto v2',
            descripcion: 'Formula y justifica el modelo matemático.',
          },
        ]);
        const query = { actualizadoEnBase: ready.actualizadoEn };
        await agent.delete(provisional).expect(400);
        await foreignAgent.delete(provisional).query(query).expect(404);
        await agent
          .delete(provisional)
          .query({ actualizadoEnBase: '2020-01-01T00:00:00Z' })
          .expect(409);
        const provisionalId = provisional.split('/').at(-1)!;
        const files = await sql
          .prepare<
            [string],
            { image: string; transcript: string; pdf: string }
          >(
            `SELECT cp.objeto_imagen_id AS image, cp.transcripcion_objeto_id AS transcript, c.informe_objeto_id AS pdf
           FROM cuadernillo c JOIN cuadernillo_pagina cp ON cp.cuadernillo_id=c.id WHERE c.id=?`,
          )
          .get(provisionalId);
        expect(files?.pdf).toBeTruthy();
        await agent.delete(provisional).query(query).expect(204);
        await agent.get(provisional).expect(404);
        await agent.delete(sectionRoute + '/nomina/' + spareId).expect(204);
        const objectStates = async () =>
          sql
            .prepare<[string, string, string], { estado: string }>(
              'SELECT estado FROM objeto_privado WHERE id IN (?,?,?)',
            )
            .all(files!.image, files!.transcript, files!.pdf);
        expect(await objectStates()).toEqual(
          Array(3).fill({ estado: 'PENDIENTE' }),
        );
        objectStorage.failNextDelete = true;
        const cleaner = app.get(ReferenceWorkerService);
        await cleaner.reconcilePendingObjects(new Date(Date.now() + 10000), 0);
        await cleaner.reconcilePendingObjects(new Date(Date.now() + 600000), 0);
        expect(await objectStates()).toEqual(
          Array(3).fill({ estado: 'ELIMINADO' }),
        );
        await agent.get(path + '/informe').expect(200);

        // Two different scales on the same parallel must not share the weight preview.
        const createWeightedExam = async (title: string, maximum: number) => {
          const response = await agent
            .post(sectionRoute + '/examenes')
            .set('Idempotency-Key', randomUUID())
            .field('elementoId', item)
            .field('titulo', title)
            .field('puntajeMaximo', String(maximum))
            .attach('archivo', testPdf, {
              filename: 'enunciado.pdf',
              contentType: 'application/pdf',
            })
            .expect(202);
          return response.body.id as string;
        };
        const a1 = await createWeightedExam('A1', 21);
        const a2 = await createWeightedExam('A2', 100);
        expect(a1).not.toBe(a2);
        const previewA2 = await agent
          .get(sectionRoute + '/examenes/' + a2 + '/impacto-ponderacion')
          .expect(200);
        expect(previewA2.body.afectados).toEqual([
          expect.objectContaining({
            examenId: a2,
            titulo: 'A2',
            puntajeTotal: 100,
          }),
        ]);

        // Advance active term to 2-2026 and verify previous-term exams (1-2026) are excluded from rubric impact!
        const nextTerm = randomUUID();
        await sql
          .prepare(
            "INSERT INTO semestre (id, periodo, vigente) VALUES (?, '2-2026', FALSE)",
          )
          .run(nextTerm);
        expect(await setCurrentTerm(sql, '2-2026')).toEqual({
          vigente: { id: nextTerm, periodo: '2-2026' },
        });

        const impactInNextTerm = (
          await agent.get(sectionRoute + '/rubrica/impacto').expect(200)
        ).body;
        expect(impactInNextTerm.semestreVigente.periodo).toBe('2-2026');
        expect(impactInNextTerm.afectados).toHaveLength(0);
        expect(impactInNextTerm.excluidosCerrados).toHaveLength(0);

        const evaluated = (await agent.get(path).expect(200)).body;
        expect(evaluated).toMatchObject({
          estado: 'LISTO',
          puntajeEstimado: 2.91,
          puntajeMaximo: 2.91,
          informeDisponible: true,
        });
        const pdfResponse = await agent
          .get(path + '/informe')
          .expect(200)
          .expect('Content-Type', /application\/pdf/u)
          .expect('Content-Disposition', /informe-cuadernillo-.*-v1\.pdf/u);
        const pdfBytes = Buffer.from(pdfResponse.body);
        expect(pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
        if (typstBin) {
          expect(pdfBytes.length).toBeGreaterThan(1000);
        }
        SafeLogger.info({
          operation: 'e2e.report',
          event: 'pdf_downloaded_and_verified',
          provider: typstBin ? 'typst-cli-real' : 'controlled-report-compiler',
          statusCode: pdfResponse.status,
        });

        await foreignAgent.get(path + '/informe').expect(404);

        // Verify normalized relational grading rows in valoracion_ejercicio and paso_desarrollo + zero JSON objects in R2.
        const bookletId = path.split('/').at(-1)!;
        const scoredItems = await sql
          .prepare<
            [string],
            {
              ejercicio: string;
              estado_evaluacion: string;
              puntaje_propuesto: number;
            }
          >(
            `SELECT j.etiqueta_ejercicio AS ejercicio, v.estado_evaluacion, v.puntaje_propuesto
             FROM valoracion_ejercicio v
             INNER JOIN ejercicio j ON j.id = v.ejercicio_id
             WHERE v.cuadernillo_id = ?
             ORDER BY j.orden ASC`,
          )
          .all(bookletId);
        expect(scoredItems).toEqual([
          {
            ejercicio: '1',
            estado_evaluacion: 'CORRECTO',
            puntaje_propuesto: 2.91,
          },
        ]);

        const developmentSteps = await sql
          .prepare<
            [string],
            {
              etiqueta_ejercicio: string;
              estado_paso: string;
              marca_cierre: string | null;
            }
          >(
            `SELECT etiqueta_ejercicio, estado_paso, marca_cierre
             FROM paso_desarrollo
             WHERE cuadernillo_id = ?
             ORDER BY pagina_numero ASC, orden ASC`,
          )
          .all(bookletId);
        expect(developmentSteps).toEqual([
          {
            etiqueta_ejercicio: '1',
            estado_paso: 'VALIDO',
            marca_cierre: 'RESPUESTA',
          },
        ]);

        const jsonObjects = await sql
          .prepare<[], { id: string }>(
            "SELECT id FROM objeto_privado WHERE mime_type LIKE '%json%' OR clave_almacenamiento LIKE '%.json'",
          )
          .all();
        expect(jsonObjects).toEqual([]);

        // Verify SHA-256 ArtifactCache avoids redundant R2 downloads across repeated detail queries.
        const solutionObj = await sql
          .prepare<[string], { clave_almacenamiento: string }>(
            `SELECT op.clave_almacenamiento
             FROM ejercicio ej
             INNER JOIN objeto_privado op ON op.id = ej.solucion_objeto_id
             WHERE ej.examen_id = ?
             LIMIT 1`,
          )
          .get(exam);
        expect(solutionObj?.clave_almacenamiento).toMatch(/\.md$/u);
        await agent.get(examRoute).expect(200);
        await agent.get(examRoute).expect(200);
        await agent.get(path).expect(200);
        expect(
          objectStorage.readsFor(solutionObj!.clave_almacenamiento),
        ).toBeLessThanOrEqual(1);

        // Verify reference confirmation updates .md SOLUCION_EJERCICIO and advances referenciaVersion.
        const originalExam = (await agent.get(examRoute).expect(200)).body;
        const originalReferenceId = originalExam.referenciaVersion as string;
        const revisedSteps = [{ numero: 1, latex: 'x=3' }];
        const revisedCriterion = {
          resultadoEsperado: 'x=3',
          puntajeMaximo: 2.91,
        };
        const refused = await agent
          .post(examRoute + '/referencia/confirmaciones')
          .set('Idempotency-Key', randomUUID())
          .send({
            ejercicioId: originalExam.referencia[0].ejercicioId,
            referenciaVersionBase: originalReferenceId,
            pasos: revisedSteps,
            criterioResultado: revisedCriterion,
          })
          .expect(409);
        expect(refused.body.codigo).toBe('CONFLICTO_ACADEMICO');
        expect(
          (await agent.get(examRoute).expect(200)).body.referenciaVersion,
        ).toBe(originalReferenceId);
        const oldExam = await agent
          .post(sectionRoute + '/examenes')
          .set('Idempotency-Key', randomUUID())
          .field('elementoId', item)
          .field('titulo', 'Examen fuera de periodo')
          .field('puntajeMaximo', '10')
          .attach('archivo', testPdf, {
            filename: 'examen.pdf',
            contentType: 'application/pdf',
          })
          .expect(409);
        expect(oldExam.body.codigo).toBe('CONFLICTO_ACADEMICO');
        const oldBooklet = await agent
          .post(examRoute + '/cuadernillos')
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', enrollment)
          .field('hojasCompletas', 'false')
          .attach('paginas', testPage, {
            filename: 'hoja.png',
            contentType: 'image/png',
          })
          .expect(409);
        expect(oldBooklet.body.codigo).toBe('CONFLICTO_ACADEMICO');
        expect(
          (await agent.post(path + '/reintentos').expect(409)).body.codigo,
        ).toBe('CONFLICTO_ACADEMICO');
        expect(
          (await agent.post(examRoute + '/reintentos').expect(409)).body.codigo,
        ).toBe('CONFLICTO_ACADEMICO');

        const previousCalls = solver.calls.length;
        const blocked = await app.get(ReferenceWorkerService).processNextJob();
        expect(blocked).toMatchObject({ finalStatus: 'FALLIDA' });
        expect(solver.calls).toHaveLength(previousCalls);
        if (!blocked.processed) throw new Error('Missing queued reference');
        const blockedExam = await sql
          .prepare<[string], { paralelo_id: string }>(
            'SELECT paralelo_id FROM examen WHERE id = ?',
          )
          .get(blocked.examId);
        const blockedDetail = await agent
          .get(
            '/api/paralelos/' +
              blockedExam!.paralelo_id +
              '/examenes/' +
              blocked.examId,
          )
          .expect(200);
        expect(blockedDetail.body.incidencia).toMatchObject([
          { codigo: 'SEMESTRE_NO_VIGENTE' },
        ]);

        // T03/P12: Assessment modifications are rejected while the exam's term (1-2026) is inactive.
        await expect(
          sql
            .prepare(
              `UPDATE valoracion_ejercicio
               SET accion_docente = 'AJUSTADA',
                   puntaje_final = 2.45,
                   decidido_en = '2026-03-02T10:00:00.000Z'
               WHERE cuadernillo_id = ?`,
            )
            .run(bookletId),
        ).rejects.toMatchObject({ code: '23514' });

        await setCurrentTerm(sql, '1-2026');

        const editable = (await agent.get(path).expect(200)).body;
        expect(editable.puedeCorregir).toBe(true);
        const edit = {
          lectura: { pasoId: editable.transcripcion[0].pasoId, latex: 'x=3' },
          puntaje: {
            ejercicioId: editable.valoracionPorResultado.items[0].ejercicioId,
            puntos: 2.45,
          },
          actualizadoEnBase: editable.actualizadoEn,
        };
        const route = path + '/correcciones';
        expect(edit.lectura.pasoId).toBeTruthy();
        await foreignAgent.post(route).send(edit).expect(404);
        await agent
          .post(route)
          .send({
            ...edit,
            puntaje: { ...edit.puntaje, puntos: 3 },
          })
          .expect(400);
        await agent
          .post(route)
          .send({ ...edit, lectura: { ...edit.lectura, pasoId: randomUUID() } })
          .expect(404);
        await agent
          .post(route)
          .send({ ...edit, lectura: { ...edit.lectura, latex: ' ' } })
          .expect(400);
        await agent
          .post(route)
          .send({ ...edit, alcance: 'GRUPO' })
          .expect(400);
        await agent
          .post(route)
          .send({ ...edit, extra: true })
          .expect(400);
        await agent
          .post(route)
          .send({ actualizadoEnBase: edit.actualizadoEnBase })
          .expect(400);
        await agent
          .post(route)
          .send({ ...edit, puntaje: { ejercicioId: randomUUID(), puntos: 1 } })
          .expect(400);
        // A provisional result from an older release is read-only without a confirmed rubric.
        const teacherSubject = await sql
          .prepare<[string], { id: string; confirmed: string }>(
            `SELECT dm.id,dm.rubrica_confirmada_en AS confirmed FROM docente_materia dm
          JOIN paralelo p ON p.docente_materia_id=dm.id JOIN examen e ON e.paralelo_id=p.id WHERE e.id=?`,
          )
          .get(exam);
        await sql
          .prepare(
            'UPDATE docente_materia SET rubrica_confirmada_en=NULL WHERE id=?',
          )
          .run(teacherSubject!.id);
        expect((await agent.get(path).expect(200)).body.puedeCorregir).toBe(
          false,
        );
        await agent.post(route).send(edit).expect(409);
        await sql
          .prepare(
            'UPDATE docente_materia SET rubrica_confirmada_en=? WHERE id=?',
          )
          .run(teacherSubject!.confirmed, teacherSubject!.id);
        const modelCalls = () => [transcriber.calls.length, comparison.calls.length];
        const callsBeforeEdit = modelCalls();
        expect(
          (await agent.post(route).send(edit).expect(202)).body.estado,
        ).toBe('COMPARANDO');
        await agent.post(route).send(edit).expect(409);
        await agent.get(path + '/informe').expect(409);
        // A compiler failure and its retry must belong to this same saved decision and job.
        const decision = () => sql.prepare(
          'SELECT accion_docente, puntaje_final, decidido_en FROM valoracion_ejercicio WHERE cuadernillo_id=?',
        ).get(bookletId);
        expect(modelCalls()).toEqual(callsBeforeEdit);
        expect(await decision()).toMatchObject({ puntaje_final: 2.45, accion_docente: 'RESUELTA_MANUAL' });
        expect(await worker.processNextJob()).toMatchObject({ bookletId, finalStatus: 'CONSOLIDADO' });
        expect(modelCalls()).toEqual([callsBeforeEdit[0], callsBeforeEdit[1]! + 1]);
        expect(comparison.calls.at(-1)?.transcription[0]?.latex).toBe('x=3');
        const callsBefore = modelCalls();
        const savedDecision = await decision();
        expect(savedDecision).toMatchObject({ puntaje_final: 2.45, accion_docente: 'AJUSTADA' });
        await agent.get(path + '/informe').expect(409);
        expect(modelCalls()).toEqual(callsBefore);
        const compiler = vi.spyOn(reportCompiler, 'generate').mockRejectedValueOnce(new ReportCompilationError());
        const failedReport = await worker.processNextJob();
        compiler.mockRestore();
        expect(failedReport).toMatchObject({ processed: true, bookletId, finalStatus: 'FALLIDO' });
        if (!failedReport.processed) throw new Error('Missing PDF job');
        expect((await agent.get(path).expect(200)).body).toMatchObject({
          estado: 'FALLIDO', informeDisponible: false,
          incidencia: [expect.objectContaining({ codigo: 'COMPILACION_FALLIDA', reintentable: true })],
        });
        await agent.get(path + '/informe').expect(409);
        expect(await decision()).toEqual(savedDecision);
        expect(modelCalls()).toEqual(callsBefore);
        const blockedRevision = await agent.post(examRoute + '/referencia/confirmaciones')
          .set('Idempotency-Key', randomUUID()).send({
            ejercicioId: originalExam.referencia[0].ejercicioId,
            referenciaVersionBase: originalReferenceId,
            pasos: revisedSteps, criterioResultado: revisedCriterion,
          }).expect(409);
        expect(blockedRevision.body.codigo).toBe('REFERENCIA_NO_DISPONIBLE');
        expect(blockedRevision.body.message).toContain('reintenta el informe');
        expect((await agent.get(examRoute).expect(200)).body.referenciaVersion).toBe(originalReferenceId);
        await agent.post(path + '/reintentos').expect(202);
        await agent.get(path + '/informe').expect(409);
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
          jobId: failedReport.jobId,
          bookletId,
          finalStatus: 'CONSOLIDADO',
        });
        expect(await decision()).toEqual(savedDecision);
        expect(modelCalls()).toEqual(callsBefore);
        expect((await agent.get(path).expect(200)).body).toMatchObject({
          estado: 'LISTO', informeDisponible: true, puntajeEstimado: 2.45,
        });
        const recovered = await agent.get(path + '/informe').expect(200);
        if (typstBin && process.env.TEST_PDFTOTEXT_BIN) {
          const text = execFileSync(process.env.TEST_PDFTOTEXT_BIN, ['-', '-'], {
            input: Buffer.from(recovered.body), encoding: 'utf8',
          });
          expect(text).toMatch(/2[.,]45/u);
        }

        const corrected = (await agent.get(path).expect(200)).body;
        await agent
          .delete(path)
          .query({ actualizadoEnBase: corrected.actualizadoEn })
          .expect(409);
        await agent
          .post(collection)
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', enrollment)
          .field('hojasCompletas', 'true')
          .attach('paginas', Buffer.concat([testPage, testPage]), {
            filename: 'hoja.png',
            contentType: 'image/png',
          })
          .expect(409);
        await agent
          .post(collection)
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', enrollment)
          .field('hojasCompletas', 'true')
          .attach('paginas', testPage, {
            filename: 'hoja.png',
            contentType: 'image/png',
          })
          .expect(202);
        expect((await agent.get(path).expect(200)).body.puntajeEstimado).toBe(
          2.45,
        );
        expect(corrected.puntajeEstimado).toBe(2.45);
        expect(corrected.transcripcion[0]).toMatchObject({
          pasoId: edit.lectura.pasoId,
          latex: 'x=3',
          corregido: true,
        });
        expect(corrected.valoracionPorResultado.items[0]).toMatchObject({
          puntos: 2.45,
          revisadoPorDocente: true,
        });
        expect(
          await sql
            .prepare(
              'SELECT latex_leido,latex_corregido_docente FROM paso_desarrollo WHERE id=?',
            )
            .get(edit.lectura.pasoId),
        ).toEqual({ latex_leido: 'x=2', latex_corregido_docente: 'x=3' });

        // A replay uses the original object, even after development rows exist.
        const original = await loadOriginalBookletTranscription(
          sql, new ArtifactCache(objectStorage), bookletId, 'complete',
        );
        expect(original[0]).toMatchObject({ latex: 'x=2', marcaCierre: 'RESPUESTA' });
        const replay = (pageNumber: number) => loadOriginalBookletTranscription(
          sql, {
            getTextBySha256: async () => serializePageTranscriptionYaml({
              model: 'reader', pageNumber, steps: [
                { ejercicio: '1', lectura: 'LEGIBLE', latex: 'x=2', marcaCierre: 'INCONCLUSO' },
              ],
            }),
          }, bookletId, 'complete',
        );
        expect((await replay(1))[0].marcaCierre).toBe('INCONCLUSO');
        await expect(replay(2)).rejects.toThrow('incomplete');
        await expect(loadOriginalBookletTranscription(
          sql, new ArtifactCache(objectStorage), randomUUID(), 'complete',
        )).rejects.toThrow('incomplete');
        await agent.get(path + '/informe').expect(200);
        await agent.post(route).send(edit).expect(409);
        expect([transcriber.calls.length, comparison.calls.length]).toEqual(
          callsBefore,
        );
        expect(
          await sql
            .prepare(
              'SELECT accion_docente,puntaje_propuesto,puntaje_final FROM valoracion_ejercicio WHERE cuadernillo_id=?',
            )
            .get(bookletId),
        ).toEqual({
          accion_docente: 'AJUSTADA',
          puntaje_propuesto: 0,
          puntaje_final: 2.45,
        });

        expect(await sql.prepare(
          'SELECT puntaje_propuesto, resultado_leido_latex, rubrica_objeto_id IS NOT NULL AS tiene_rubrica FROM historial_valoracion_ejercicio WHERE cuadernillo_id=?',
        ).all(bookletId)).toEqual([{ puntaje_propuesto: 2.91, resultado_leido_latex: 'x=2', tiene_rubrica: true }]);

        // A missing score and an unreadable step are independent.
        await sql
          .prepare(
            `UPDATE valoracion_ejercicio SET estado_evaluacion='PENDIENTE',
          accion_docente=NULL,puntaje_propuesto=NULL,puntaje_final=NULL,decidido_en=NULL,
          evidencia_pagina=NULL,evidencia_paso=NULL,evidencia_ejercicio=NULL WHERE cuadernillo_id=?`,
          )
          .run(bookletId);
        const looseStep = randomUUID();
        await sql
          .prepare(
            `INSERT INTO paso_desarrollo
          (id,cuadernillo_id,ejercicio_id,etiqueta_ejercicio,pagina_numero,orden,latex_leido,estado_paso)
          VALUES (?,?,NULL,'b',1,2,NULL,'DUDA_LECTURA'), (?,?,NULL,'b',1,3,'x=4','NO_VERIFICABLE')`,
          )
          .run(looseStep, bookletId, randomUUID(), bookletId);
        const expression = {
          actualizadoEnBase: corrected.actualizadoEn,
          lectura: { pasoId: looseStep, latex: 'x=5' },
        };
        await agent
          .post(route)
          .send({ ...expression, puntaje: edit.puntaje })
          .expect(400);
        const manual = {
          actualizadoEnBase: corrected.actualizadoEn,
          puntaje: { ...edit.puntaje, puntos: 0 },
        };
        await agent.post(route).send(manual).expect(202);
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'CONSOLIDADO',
        });
        const zero = (await agent.get(path).expect(200)).body;
        expect(zero.puntajeEstimado).toBe(0);
        expect(zero.valoracionPorResultado.items[0]).toMatchObject({
          puntos: 0,
          revisadoPorDocente: true,
        });
        expect(zero.transcripcion[1]).toMatchObject({
          latex: null,
          lectura: 'DUDOSA',
          ejercicioId: null,
        });
        await agent
          .post(route)
          .send({ ...expression, actualizadoEnBase: zero.actualizadoEn })
          .expect(202);
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'CONSOLIDADO',
        });
        const onlyReading = (await agent.get(path).expect(200)).body;
        expect(onlyReading.puntajeEstimado).toBe(0);
        expect(onlyReading.transcripcion[1]).toMatchObject({
          ejercicio: 'b',
          ejercicioId: null,
          latex: 'x=5',
          corregido: true,
        });
        const scoreEdit = {
          actualizadoEnBase: onlyReading.actualizadoEn,
          puntaje: edit.puntaje,
        };
        const attempts = await Promise.all([
          agent.post(route).send(scoreEdit),
          agent.post(route).send(scoreEdit),
        ]);
        expect(
          attempts.map((result) => result.status).sort((a, b) => a - b),
        ).toEqual([202, 409]);
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
          bookletId,
          finalStatus: 'CONSOLIDADO',
        });
        const finalReading = (await agent.get(path).expect(200)).body;
        expect(finalReading.transcripcion).toMatchObject([
          {
            latex: 'x=3',
            ejercicio: '1',
            ejercicioId: edit.puntaje.ejercicioId,
          },
          { latex: 'x=5', ejercicio: 'b', ejercicioId: null },
          { latex: 'x=4', ejercicio: 'b', ejercicioId: null },
        ]);
        expect([transcriber.calls.length, comparison.calls.length]).toEqual(
          callsBefore,
        );
        expect(
          await sql
            .prepare(
              'SELECT accion_docente,puntaje_propuesto,puntaje_final FROM valoracion_ejercicio WHERE cuadernillo_id=?',
            )
            .get(bookletId),
        ).toEqual({
          accion_docente: 'RESUELTA_MANUAL',
          puntaje_propuesto: null,
          puntaje_final: 2.45,
        });
        const replacement = await agent.get(path + '/informe').expect(200);
        if (typstBin && process.env.TEST_PDFTOTEXT_BIN) {
          const rendered = execFileSync(
            process.env.TEST_PDFTOTEXT_BIN,
            ['-', '-'],
            { input: Buffer.from(replacement.body), encoding: 'utf8' },
          ).replace(/\s/gu, '');
          expect(rendered).toContain('Corregidopordocente');
          expect(rendered).toMatch(/2[.,]45/u);
          expect(rendered).toContain('=5');
          expect(rendered).not.toContain('Requiererevisión');
        }
        // Previewing a rubric change is read-only, including the teacher's decision.
        expect(transcriber.calls.length).toBeGreaterThan(0);
        for (const call of transcriber.calls) {
          expect(Object.keys(call).sort()).toEqual(['bytes', 'mimeType']);
        }
        await agent.get(sectionRoute + '/rubrica/impacto').expect(200);
        const afterPreview = (await agent.get(path).expect(200)).body;
        expect(afterPreview.valoracionPorResultado).toEqual(finalReading.valoracionPorResultado);
        expect(afterPreview.puntajeEstimado).toBe(finalReading.puntajeEstimado);

        // Suspend the worker after reading A. Commit B while its comparator
        // still holds A, then let the stale result arrive.
        await agent.post(sectionRoute + '/nomina/importaciones')
          .attach('archivo', Buffer.from('nombre,correo\nSegunda inscripción,' + spare + '\n'),
            { filename: 'alumno.csv', contentType: 'text/csv' }).expect(200);
        const currentRoster = (await agent.get(sectionRoute + '/nomina').expect(200)).body as typeof roster;
        const interruptedPath = await receive(currentRoster.find(r => r.correo === spare)!.id);
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        const readsBeforeChange = transcriber.calls.length;
        let entered!: () => void;
        let resume!: () => void;
        const comparing = new Promise<void>(resolve => { entered = resolve; });
        const resumedComparison = new Promise<void>(resolve => { resume = resolve; });
        comparison.nextHandler = async (input) => {
          entered();
          await resumedComparison;
          return new ControlledComparison().compare(input);
        };
        const interrupted = worker.processNextJob();
        await Promise.race([comparing, interrupted.then(() => { throw new Error('Missing comparison'); })]);
        const revisionKey = randomUUID();
        const revisedExam = (
          await agent
            .post(examRoute + '/referencia/confirmaciones')
            .set('Idempotency-Key', revisionKey)
            .send({
              ejercicioId: originalExam.referencia[0].ejercicioId,
              referenciaVersionBase: originalReferenceId,
              pasos: revisedSteps,
              criterioResultado: revisedCriterion,
            })
            .expect(201)
        ).body;
        expect(revisedExam.referenciaVersion).not.toBe(originalReferenceId);
        expect((await agent.get(examRoute).expect(200)).body).toMatchObject({
          referenciaVersion: revisedExam.referenciaVersion,
          referencia: [
            { pasos: revisedSteps, criterioResultado: revisedCriterion },
          ],
        });

        const deferred = (await agent.get(interruptedPath).expect(200)).body;
        expect(deferred.informeDisponible).toBe(false);
        expect(deferred.valoracionPorResultado).toBeNull();
        await agent.get(interruptedPath + '/informe').expect(409);
        // Release A only after B has prepared its own input for the same booklet.
        comparison.nextHandler = async (input) => {
          resume();
          expect(await interrupted).toMatchObject({ finalStatus: 'DESCARTADO' });
          return new ControlledComparison().compare(input);
        };
        try {
          expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        } finally {
          resume();
          comparison.nextHandler = null;
        }
        expect(comparison.calls.at(-1)?.referenceEntries[0].pasos).toEqual(revisedSteps);
        expect(transcriber.calls).toHaveLength(readsBeforeChange);
        const changeAgain = (base: string, key: string) => agent
          .post(examRoute + '/referencia/confirmaciones')
          .set('Idempotency-Key', key).send({
            ejercicioId: originalExam.referencia[0].ejercicioId,
            referenciaVersionBase: base, pasos: revisedSteps, criterioResultado: revisedCriterion,
          });
        expect((await changeAgain(originalReferenceId, revisionKey).expect(201)).body.referenciaVersion)
          .toBe(revisedExam.referenciaVersion);
        expect((await changeAgain(originalReferenceId, randomUUID()).expect(409)).body.codigo)
          .toBe('REFERENCIA_VERSION_OBSOLETA');
        const nextRevisionKey = randomUUID();
        const busy = await changeAgain(revisedExam.referenciaVersion, nextRevisionKey).expect(409);
        expect(busy.body.codigo).toBe('REFERENCIA_NO_DISPONIBLE');
        expect(busy.body.message).toContain('informe');
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        const resumed = (await agent.get(interruptedPath).expect(200)).body;
        expect(resumed).toMatchObject({
          estado: 'LISTO', puntajeEstimado: 0,
          referenciaComparada: { referenciaVersion: revisedExam.referenciaVersion },
          valoracionPorResultado: { referenciaVersion: revisedExam.referenciaVersion },
        });
        await agent.get(interruptedPath + '/informe').expect(200);
        await changeAgain(revisedExam.referenciaVersion, nextRevisionKey).expect(201);

        const adjustedDetail = (await agent.get(path).expect(200)).body;
        expect(adjustedDetail.valoracionPorResultado.items[0].puntos).toBe(
          2.45,
        );

        expect(adjustedDetail.puntajeEstimado).toBe(finalReading.puntajeEstimado);
        expect(adjustedDetail.valoracionPorResultado.subtotal).toEqual(finalReading.valoracionPorResultado.subtotal);
        expect(adjustedDetail.valoracionPorResultado.items[0].puntajeMaximo).toBeNull();
        expect(adjustedDetail.referenciaComparada).toBeNull();
        expect(adjustedDetail.valoracionPorResultado.referenciaVersion).toBe(originalReferenceId);
        expect(adjustedDetail.valoracionPorResultado.items[0].resultadoEsperado).toBeNull();
        expect(Buffer.from((await agent.get(path + '/informe').expect(200)).body))
          .toEqual(Buffer.from(replacement.body));

        // Missing historical points must stay pending, even on a full scale.
        await sql.prepare(
          `UPDATE valoracion_ejercicio SET puntaje_propuesto=NULL, estado_evaluacion='PENDIENTE'
           WHERE cuadernillo_id=?`,
        ).run(resumed.id);
        const unresolved = (await agent.get(interruptedPath).expect(200)).body;
        expect(unresolved.puntajeEstimado).toBeNull();
        expect(unresolved.valoracionPorResultado.subtotal).toBeNull();
        expect(unresolved.valoracionPorResultado.items[0].puntos).toBeNull();

        // Verify DB-enforced purpose trigger on objeto_privado and same-section trigger on examen_elemento.
        const pdfObj = await sql
          .prepare<[string], { informe_objeto_id: string }>(
            'SELECT informe_objeto_id FROM cuadernillo WHERE id = ?',
          )
          .get(bookletId);
        expect(pdfObj?.informe_objeto_id).toBeTruthy();

        await expect(
          sql
            .prepare(
              `INSERT INTO examen (id, paralelo_id, tipo, objeto_enunciado_id, titulo, estado_referencia, creado_en, actualizado_en)
               VALUES (?, ?, 'REGULAR', ?, 'Intento proposito invalido', 'EN_COLA', ?, ?)`,
            )
            .run(
              randomUUID(),
              section,
              pdfObj!.informe_objeto_id,
              '2026-01-01T00:00:00.000Z',
              '2026-01-01T00:00:00.000Z',
            ),
        ).rejects.toMatchObject({ code: '23514' });

        await expect(
          sql
            .prepare(
              'INSERT INTO examen_elemento (examen_id, elemento_id) VALUES (?, ?)',
            )
            .run(exam, otherItem),
        ).rejects.toMatchObject({ code: '23514' });

        // Restoring A publishes a third version without changing either previous version,
        // and recovers idempotently when the HTTP response is lost (F10 H4-R).
        const latestImpact = (await agent.get(sectionRoute + '/rubrica/impacto').expect(200)).body;
        const countRubricVersions = async () => {
          const { rows } = await setupPool.query<{ n: number }>(
            'SELECT COUNT(DISTINCT rubrica_objeto_id)::int AS n FROM criterio_rubrica WHERE docente_materia_id=$1',
            [savedRubric.docenteMateriaId],
          );
          return rows[0]!.n;
        };
        const captureGradeSnapshot = async () =>
          (
            await setupPool.query(
              'SELECT id, puntaje_propuesto, estado_proceso FROM cuadernillo ORDER BY id',
            )
          ).rows;
        const savedGradesBeforeRestore = await captureGradeSnapshot();
        const versionsBeforeRestore = await countRubricVersions();
        const restoreKey = randomUUID();
        const restorePayload = {
          rubricaHashBase: savedRubricV2Outcome.rubrica.rubricaHash,
          impactoHashBase: latestImpact.impactoHash,
          criterios: prior[0].criterios,
        };
        const replayRestore = () =>
          agent
            .put(sectionRoute + '/rubrica')
            .set('Idempotency-Key', restoreKey)
            .send(restorePayload);
        await expect(
          replayRestore()
            .buffer(true)
            .parse((res, done) => {
              res.on('data', () => {});
              res.on('end', () => done(new Error('lost response'), null));
            }),
        ).rejects.toThrow('lost response');
        const persistedAfterLoss = (
          await agent.get(sectionRoute + '/rubrica').expect(200)
        ).body;
        const versionsAfterPersist = await countRubricVersions();
        expect(versionsAfterPersist).toBe(versionsBeforeRestore + 1);
        expect((await agent.get(historyPath).expect(200)).body).toHaveLength(
          versionsBeforeRestore,
        );
        const recoveredRubric = (await replayRestore().expect(200)).body.rubrica;
        expect(recoveredRubric).toEqual(persistedAfterLoss);
        expect(await countRubricVersions()).toBe(versionsAfterPersist);
        expect(await captureGradeSnapshot()).toEqual(savedGradesBeforeRestore);
        const staleRubricDraft = await agent
          .put(sectionRoute + '/rubrica')
          .set('Idempotency-Key', randomUUID())
          .send({
            ...restorePayload,
            criterios: savedRubricV2Outcome.rubrica.criterios,
          })
          .expect(409);
        expect(staleRubricDraft.body.codigo).toBe('RUBRICA_VERSION_OBSOLETA');
        expect(await countRubricVersions()).toBe(versionsAfterPersist);
        expect(recoveredRubric.rubricaHash).not.toBe(savedRubric.rubricaHash);
        expect(recoveredRubric.criterios).toEqual(savedRubric.criterios.map((item: {id: string}) =>
          ({ ...item, id: expect.any(String) })));
        expect((await agent.get(historyPath).expect(200)).body).toEqual([savedRubricV2Outcome.rubrica, savedRubric]);
        expect((await secondSession.get('/api/paralelos/' + otherSection + '/rubrica').expect(200)).body)
          .toEqual(recoveredRubric);

        // Verify DOMAIN puntaje rejects >2 decimal values (I05), polymorphic trabajo_cola destination (O01), preservar_destino (O02), and draft exam CASCADE delete (ADV-C).
        await expect(
          sql
            .prepare(
              'UPDATE valoracion_ejercicio SET puntaje_final = 2.915 WHERE cuadernillo_id = ?',
            )
            .run(bookletId),
        ).rejects.toMatchObject({ code: '23514' });

        await expect(
          sql
            .prepare(
              "INSERT INTO trabajo_cola (id, tipo, referencia_entidad_id, estado) VALUES (?, 'RESOLVER_REFERENCIA', ?, 'EN_COLA')",
            )
            .run(randomUUID(), randomUUID()),
        ).rejects.toMatchObject({ code: '23503' });

        await expect(
          sql.prepare('DELETE FROM examen WHERE id = ?').run(exam),
        ).rejects.toMatchObject({ code: '23503' });

        const draftObjId = randomUUID();
        const draftExamId = randomUUID();
        await sql
          .prepare(
            `INSERT INTO objeto_privado (
               id, proposito, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, confirmado_en
             ) VALUES (?, 'ENUNCIADO_PDF', ?, 'application/pdf', 256, ?, 'CONFIRMADO', NOW())`,
          )
          .run(draftObjId, `enunciados/${draftObjId}.pdf`, 'a'.repeat(64));
        await sql
          .prepare(
            `INSERT INTO examen (
               id, paralelo_id, tipo, objeto_enunciado_id, titulo, puntaje_total, estado_referencia
             ) VALUES (?, ?, 'REGULAR', ?, 'Borrador eliminable', 10.00, 'POR_CONFIRMAR')`,
          )
          .run(draftExamId, section, draftObjId);
        await sql
          .prepare(
            'INSERT INTO examen_elemento (examen_id, elemento_id) VALUES (?, ?)',
          )
          .run(draftExamId, item);
        await sql
          .prepare(
            `INSERT INTO ejercicio (
               id, examen_id, elemento_id, grupo_rubrica_codigo, orden, clave_ejercicio, etiqueta_ejercicio, enunciado_latex, puntaje_maximo
             ) VALUES (?, ?, ?, 'GENERAL', 1, '1', '1', 'x+1', 10.00)`,
          )
          .run(randomUUID(), draftExamId, item);
        await sql.prepare('DELETE FROM examen WHERE id = ?').run(draftExamId);
        expect(
          await sql
            .prepare<[string], { id: string }>(
              'SELECT id FROM examen WHERE id = ?',
            )
            .get(draftExamId),
        ).toBeUndefined();

        // Finish earlier fixtures before testing the two image MIME types.
        const references = app.get(ReferenceWorkerService);
        for (let i = 0; i < 5; i++) {
          if (!(await references.processNextJob()).processed) break;
        }
        for (const [type, bytes] of [
          ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0xff, 0xd9])],
          ['image/png', testPage],
        ] as const) {
          const title = 'Referencia ' + type;
          const created = await agent.post(sectionRoute + '/examenes')
            .set('Idempotency-Key', randomUUID()).field('elementoId', item)
            .field('titulo', title).field('puntajeMaximo', '2.91')
            .attach('archivo', bytes, { filename: type === 'image/png' ? 'p.png' : 'p.jpg', contentType: type })
            .expect(202);
          const id = created.body.id;
          const location = sectionRoute + '/examenes/' + id;
          solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
          expect(await references.processNextJob()).toMatchObject({ examId: id, finalStatus: 'FALLIDA' });
          expect((await agent.get(location).expect(200)).body.estadoReferencia).toBe('FALLIDA');
          await agent.post(location + '/reintentos').expect(202);
          expect(await references.processNextJob()).toMatchObject({ examId: id, finalStatus: 'LISTA' });
          expect(solver.calls.at(-1)).toMatchObject({ bytes, mimeType: type });
          expect((await agent.get(location).expect(200)).body.estadoReferencia).toBe('LISTA');
          expect(await sql.prepare('SELECT id FROM examen WHERE paralelo_id=? AND titulo=?').all(section, title))
            .toEqual([{ id }]);
        }

        // F08 & F14: step regions, >600-char accented LaTeX motivos, and selective branch revalidation.
        const selectivePage = Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 77,
        ]);
        transcriber.pages.set(77, [
          {
            ejercicio: '1a',
            latex: 'x=z+1',
            lectura: 'LEGIBLE',
            region: { x: 80, y: 120, ancho: 640, alto: 95 },
          },
          {
            ejercicio: '1a',
            latex: null,
            lectura: 'DUDOSA',
            region: { x: 80, y: 260, ancho: 520, alto: 90 },
          },
          {
            ejercicio: '1b',
            latex: 'y=7',
            lectura: 'LEGIBLE',
            marcaCierre: 'RESPUESTA',
            region: { x: 80, y: 540, ancho: 480, alto: 95 },
          },
        ]);
        solver.enqueue({
          kind: 'COMPLETA',
          ejercicios: [
            {
              ejercicio: '1a',
              pasos: [{ numero: 1, latex: 'x=4' }],
              criterioResultado: { resultadoEsperado: 'x=4', puntajeMaximo: 5 },
            },
            {
              ejercicio: '1b',
              pasos: [{ numero: 1, latex: 'y=7' }],
              criterioResultado: { resultadoEsperado: 'y=7', puntajeMaximo: 5 },
            },
          ],
        });
        const selectiveExamId = (
          await agent
            .post(sectionRoute + '/examenes')
            .set('Idempotency-Key', randomUUID())
            .field('elementoId', item)
            .field('titulo', 'Parcial Ramas Independientes')
            .field('puntajeMaximo', '10')
            .attach('archivo', testPdf, {
              filename: 'ramas.pdf',
              contentType: 'application/pdf',
            })
            .expect(202)
        ).body.id as string;
        const selectiveExamRoute = sectionRoute + '/examenes/' + selectiveExamId;
        expect(await references.processNextJob()).toMatchObject({
          examId: selectiveExamId,
          finalStatus: 'LISTA',
        });
        const selectiveExamDetail = (
          await agent.get(selectiveExamRoute).expect(200)
        ).body;
        for (const refItem of selectiveExamDetail.referencia) {
          const currentRefVersion = (
            await agent.get(selectiveExamRoute).expect(200)
          ).body.referenciaVersion as string;
          await agent
            .post(selectiveExamRoute + '/referencia/confirmaciones')
            .set('Idempotency-Key', randomUUID())
            .send({
              ejercicioId: refItem.ejercicioId,
              referenciaVersionBase: currentRefVersion,
              pasos: refItem.pasos,
              criterioResultado: refItem.criterioResultado,
            })
            .expect(201);
        }

        const longControlReason =
          'Resolviste con exactitud la segunda rama del sistema aplicando operaciones elementales válidas y conservando la relación $y = 7$ con verificación explícita en las ecuaciones originales sin pérdida de signos ni fracciones intermedias. ' +
          'Este desarrollo demuestra consistencia algebraica, orden claro entre renglones y cumplimiento íntegro de los criterios confirmados para la asignatura de Álgebra Lineal durante la evaluación parcial. ' +
          'Mantén la práctica de comprobar cada incógnita obtenida antes de cerrar el recuadro de respuesta final en problemas con múltiples ramas independientes. ' +
          'Conclusión verificada en rama de control 1b.';
        expect(Array.from(longControlReason).length).toBeGreaterThan(600);

        const defaultCompare = new ControlledComparison();
        comparison.nextHandler = async (cmpInput) => {
          const base = await defaultCompare.compare(cmpInput);
          return {
            ...base,
            verdicts: base.verdicts.map((v) =>
              cmpInput.referenceEntries.find((e) => e.ejercicioId === v.ejercicioId)?.claveEjercicio === '1b'
                ? { ...v, motivo: longControlReason }
                : v,
            ),
          };
        };

        const selectiveBookletRes = await agent
          .post(selectiveExamRoute + '/cuadernillos')
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', enrollment)
          .field('hojasCompletas', 'true')
          .attach('paginas', selectivePage, {
            filename: 'ramas.png',
            contentType: 'image/png',
          })
          .expect(202);
        const selectiveBookletPath = String(selectiveBookletRes.headers['location']);
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        comparison.nextHandler = null;

        const initialSelective = (
          await agent.get(selectiveBookletPath).expect(200)
        ).body;
        expect(initialSelective.estado).toBe('LISTO');
        expect(initialSelective.puntajeEstimado).toBeNull();
        expect(initialSelective.incidencia).toMatchObject([
          { codigo: 'LECTURA_DUDOSA' },
        ]);
        expect(initialSelective.transcripcion[0].region).toEqual({
          x: 80,
          y: 120,
          ancho: 640,
          alto: 95,
        });
        const doubtful1aStep = initialSelective.transcripcion[1];
        const control1bStep = initialSelective.transcripcion[2];
        expect(doubtful1aStep).toMatchObject({
          ejercicio: '1a',
          lectura: 'DUDOSA',
          latex: null,
          region: { x: 80, y: 260, ancho: 520, alto: 90 },
        });
        const item1bBefore = initialSelective.valoracionPorResultado.items.find(
          (it: { ejercicio: string }) => it.ejercicio === '1b',
        );
        expect(item1bBefore.motivo).toBe(longControlReason);

        const compareCountBeforeEdit = comparison.calls.length;
        const transcribeCountBeforeEdit = transcriber.calls.length;
        const selectiveEditRes = await agent
          .post(selectiveBookletPath + '/correcciones')
          .send({
            actualizadoEnBase: initialSelective.actualizadoEn,
            lectura: { pasoId: doubtful1aStep.pasoId, latex: 'x=4' },
          })
          .expect(202);
        expect(selectiveEditRes.body.estado).toBe('COMPARANDO');
        const pipeline = app.get<BookletPipelineRepository>(BOOKLET_PIPELINE_REPOSITORY);
        // The pending item has no rubric yet, as in a migrated job before its first claim.
        const pendingInput = await pipeline.getInput(initialSelective.id);
        expect(pendingInput.selectiveTarget?.stepId).toBe(doubtful1aStep.pasoId);
        expect(await sql.prepare(
          'SELECT rubrica_objeto_id FROM valoracion_ejercicio WHERE cuadernillo_id=? AND ejercicio_id=?',
        ).get(initialSelective.id, pendingInput.selectiveTarget!.exerciseId))
          .toEqual({ rubrica_objeto_id: null });
        expect(pendingInput.rubric?.[0]?.nombre).toBe('Planteamiento exacto');
        await agent.get(selectiveBookletPath + '/informe').expect(409);

        // Defect 1 regression: reference confirmation must be rejected (409) while selective
        // revalidation is queued AND while it is in a retryable failed state.
        const examBeforeRefAttempt = (
          await agent.get(selectiveExamRoute).expect(200)
        ).body;
        const otherReferenceEntry = examBeforeRefAttempt.referencia[1];
        const attemptSwap1bReference = () =>
          agent
            .post(selectiveExamRoute + '/referencia/confirmaciones')
            .set('Idempotency-Key', randomUUID())
            .send({
              ejercicioId: otherReferenceEntry.ejercicioId,
              referenciaVersionBase: examBeforeRefAttempt.referenciaVersion,
              pasos: [{ numero: 1, latex: 'y=9' }],
              criterioResultado: {
                ...otherReferenceEntry.criterioResultado,
                resultadoEsperado: 'y=9',
              },
            });
        const blockedWhileQueued = await attemptSwap1bReference().expect(409);
        expect(blockedWhileQueued.body.codigo).toBe('REFERENCIA_NO_DISPONIBLE');
        expect(blockedWhileQueued.body.message).toContain('reintenta el informe');

        comparison.nextHandler = async () => {
          throw Object.assign(new Error('Service temporarily unavailable'), {
            status: 503,
          });
        };
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'FALLIDO',
        });
        comparison.nextHandler = null;
        const blockedWhileRetryableFailed =
          await attemptSwap1bReference().expect(409);
        expect(blockedWhileRetryableFailed.body.codigo).toBe(
          'REFERENCIA_NO_DISPONIBLE',
        );
        expect(
          (await agent.get(selectiveExamRoute).expect(200)).body.referenciaVersion,
        ).toBe(examBeforeRefAttempt.referenciaVersion);

        // A retry must keep the first attempt's rubric even if a teacher publishes another one.
        const firstAttemptRules = comparison.calls.at(-1)!.rubric;
        expect(firstAttemptRules?.[0]?.nombre).toBe('Planteamiento exacto');
        const replacementName = 'Regla de reemplazo';
        const currentImpact = (await agent.get(sectionRoute + '/rubrica/impacto').expect(200)).body;
        await agent.put(sectionRoute + '/rubrica')
          .set('Idempotency-Key', randomUUID())
          .send({
            rubricaHashBase: recoveredRubric.rubricaHash,
            impactoHashBase: currentImpact.impactoHash,
            criterios: [{
              grupoCodigo: 'GENERAL', orden: 1, nombre: replacementName,
              descripcion: 'Se exige otro método.', activo: true,
            }],
          }).expect(200);

        const retrySelectiveRes = await agent
          .post(selectiveBookletPath + '/reintentos')
          .expect(202);
        expect(retrySelectiveRes.body.estado).toBe('COMPARANDO');
        expect((await pipeline.getInput(initialSelective.id)).rubric).toEqual(pendingInput.rubric);

        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        expect(transcriber.calls).toHaveLength(transcribeCountBeforeEdit);
        expect(comparison.calls).toHaveLength(compareCountBeforeEdit + 2);
        expect(
          comparison.calls.at(-1)!.referenceEntries.map((e) => e.claveEjercicio),
        ).toEqual(['1a']);
        expect(
          comparison.calls.at(-1)!.transcription.map((s) => s.ejercicio),
        ).toEqual(['1a', '1a']);

        expect(comparison.calls.at(-1)!.rubric).toEqual(firstAttemptRules);
        expect(await sql.prepare(
          `SELECT count(*)::int AS matches FROM valoracion_ejercicio v
           JOIN cuadernillo c ON c.id = v.cuadernillo_id
           WHERE c.id = ? AND v.rubrica_objeto_id = c.rubrica_objeto_comparada_id`,
        ).get(initialSelective.id)).toEqual({ matches: 2 });

        const afterSelective = (
          await agent.get(selectiveBookletPath).expect(200)
        ).body;
        expect(afterSelective.estado).toBe('LISTO');
        expect(afterSelective.informeDisponible).toBe(true);
        expect(afterSelective.puntajeEstimado).toBe(10);
        expect(afterSelective.valoracionPorResultado.puntajeMaximo).toBe(10);
        expect(afterSelective.incidencia).toEqual([]);
        expect(afterSelective.transcripcion[1]).toMatchObject({
          pasoId: doubtful1aStep.pasoId,
          corregido: true,
          latexOriginal: null,
          latex: 'x=4',
          lectura: 'LEGIBLE',
          region: { x: 80, y: 260, ancho: 520, alto: 90 },
        });
        expect(afterSelective.transcripcion[2]).toEqual(control1bStep);
        expect(afterSelective.observaciones).toEqual([
          expect.objectContaining({
            ejercicio: '1a',
            pagina: 1,
            paso: 1,
            categoria: 'PROCEDIMIENTO_POR_REVISAR',
          }),
        ]);
        const item1bAfter = afterSelective.valoracionPorResultado.items.find(
          (it: { ejercicio: string }) => it.ejercicio === '1b',
        );
        expect(item1bAfter).toEqual(item1bBefore);

        const selectivePdf = await agent
          .get(selectiveBookletPath + '/informe')
          .expect(200);
        if (typstBin && process.env['TEST_PDFTOTEXT_BIN']) {
          const selectivePdfText = execFileSync(
            process.env['TEST_PDFTOTEXT_BIN'],
            ['-', '-'],
            {
              input: Buffer.from(selectivePdf.body),
              encoding: 'utf8',
            },
          );
          expect(selectivePdfText.replace(/\s+/gu, ' ')).toContain(
            'Conclusión verificada en rama de control 1b.',
          );
        }

        // Defect 2 regression: a reading-only edit (e.g. spacing adjustment) must preserve
        // any manual teacher grade decision on that exercise and in the total/PDF report.
        const item1aCurrent = afterSelective.valoracionPorResultado.items[0];
        const feedback = 'Explica la eliminación en la segunda fila.';
        for (const comentarioDocente of [42, null, 'a'.repeat(1001)]) {
          await agent.post(selectiveBookletPath + '/correcciones').send({
            actualizadoEnBase: afterSelective.actualizadoEn,
            puntaje: { ejercicioId: item1aCurrent.ejercicioId, puntos: 2.45, comentarioDocente },
          }).expect(400);
        }
        const callsBeforeGrade = comparison.calls.length;
        await agent
          .post(selectiveBookletPath + '/correcciones')
          .send({
            actualizadoEnBase: afterSelective.actualizadoEn,
            puntaje: {
              ejercicioId: item1aCurrent.ejercicioId, puntos: 2.45, comentarioDocente: '  ' + feedback + '  ',
            },
          })
          .expect(202);
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'CONSOLIDADO',
        });
        const manuallyGraded = (
          await agent.get(selectiveBookletPath).expect(200)
        ).body;
        expect(manuallyGraded.puntajeEstimado).toBe(7.45);
        expect(manuallyGraded.transcripcion).toEqual(afterSelective.transcripcion);
        expect(comparison.calls).toHaveLength(callsBeforeGrade);
        expect(manuallyGraded.valoracionPorResultado.items[0].comentarioDocente).toBe(feedback);
        expect(item1aCurrent.evidencia).toMatchObject({ pagina: 1, paso: 2 });
        expect(manuallyGraded.valoracionPorResultado.items[0].evidencia).toEqual(
          item1aCurrent.evidencia,
        );
        expect(manuallyGraded.valoracionPorResultado.items[1].comentarioDocente).toBeUndefined();
        expect(manuallyGraded.valoracionPorResultado.items[0]).toMatchObject({
          puntos: 2.45,
          revisadoPorDocente: true,
        });

        await agent
          .post(selectiveBookletPath + '/correcciones')
          .send({
            actualizadoEnBase: manuallyGraded.actualizadoEn,
            lectura: { pasoId: doubtful1aStep.pasoId, latex: 'x = 4' },
          })
          .expect(202);
        const queuedAfterSpacingEdit = (
          await agent.get(selectiveBookletPath).expect(200)
        ).body;
        expect(queuedAfterSpacingEdit.estado).toBe('COMPARANDO');
        expect((await pipeline.getInput(initialSelective.id)).rubric?.[0]?.nombre).toBe(replacementName);
        expect(queuedAfterSpacingEdit.puntajeEstimado).toBe(7.45);
        expect(
          queuedAfterSpacingEdit.valoracionPorResultado.items[0],
        ).toMatchObject({
          puntos: 2.45,
          revisadoPorDocente: true,
        });


        const history1a = () => sql.prepare(
          `SELECT puntaje_propuesto, puntaje_final, accion_docente, resultado_leido_latex
           FROM historial_valoracion_ejercicio WHERE cuadernillo_id=? AND ejercicio_id=?
           ORDER BY revision`,
        ).all(initialSelective.id, item1aCurrent.ejercicioId);
        const beforeRetry = await history1a();
        expect(beforeRetry).toEqual([
          expect.objectContaining({ puntaje_propuesto: null, puntaje_final: null }),
          { puntaje_propuesto: 5, puntaje_final: 2.45, accion_docente: 'AJUSTADA', resultado_leido_latex: 'x=4' },
        ]);
        comparison.nextHandler = async () => {
          throw new Error('Temporary comparison failure');
        };
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'FALLIDO' });
        comparison.nextHandler = null;
        // A new edit starts a new comparison and can adopt the replacement.
        expect(comparison.calls.at(-1)!.rubric?.[0]?.nombre).toBe(replacementName);
        const failedEdit = (await agent.get(selectiveBookletPath).expect(200)).body;
        expect(failedEdit.puntajeEstimado).toBe(7.45);
        expect(failedEdit.valoracionPorResultado.items[0]).toMatchObject({
          revisadoPorDocente: true, puntos: 2.45,
        });
        await agent.get(selectiveBookletPath + '/informe').expect(409);
        await attemptSwap1bReference().expect(409);
        await agent.post(selectiveBookletPath + '/reintentos').expect(202);
        expect(await history1a()).toEqual(beforeRetry);
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'CONSOLIDADO',
        });
        expect(await worker.processNextJob()).toMatchObject({
          finalStatus: 'CONSOLIDADO',
        });
        const afterSpacingEdit = (
          await agent.get(selectiveBookletPath).expect(200)
        ).body;
        expect(afterSpacingEdit.estado).toBe('LISTO');
        expect(afterSpacingEdit.informeDisponible).toBe(true);
        expect(afterSpacingEdit.puntajeEstimado).toBe(7.45);
        expect(afterSpacingEdit.transcripcion[1].latex).toBe('x = 4');
        expect(afterSpacingEdit.valoracionPorResultado.items[0]).toMatchObject({
          puntos: 2.45,
          revisadoPorDocente: true,
        });
        const persisted1aDecision = await sql
          .prepare<
            [string, string],
            {
              accion_docente: string | null;
              puntaje_propuesto: number | null;
              puntaje_final: number | null;
            }
          >(
            `SELECT accion_docente, puntaje_propuesto, puntaje_final
             FROM valoracion_ejercicio
             WHERE cuadernillo_id = ? AND ejercicio_id = ?`,
          )
          .get(afterSpacingEdit.id, item1aCurrent.ejercicioId);
        expect(persisted1aDecision).toEqual({
          accion_docente: 'AJUSTADA',
          puntaje_propuesto: 0,
          puntaje_final: 2.45,
        });
        const preservedPdf = await agent
          .get(selectiveBookletPath + '/informe')
          .expect(200);
        if (typstBin && process.env['TEST_PDFTOTEXT_BIN']) {
          const preservedPdfText = execFileSync(
            process.env['TEST_PDFTOTEXT_BIN'],
            ['-', '-'],
            {
              input: Buffer.from(preservedPdf.body),
              encoding: 'utf8',
            },
          );
          expect(preservedPdfText.replace(/\s+/gu, ' ')).toContain(feedback);
          expect(preservedPdfText).toMatch(/7[.,]45/u);
          expect(preservedPdfText).toMatch(/2[.,]45/u);
        }


        // A manual score does not cancel revalidation of a changed expression.
        expect(await history1a()).toEqual(beforeRetry);
        const mixedEdit = {
          actualizadoEnBase: afterSpacingEdit.actualizadoEn,
          lectura: { pasoId: doubtful1aStep.pasoId, latex: 'x=5' },
          puntaje: { ejercicioId: item1aCurrent.ejercicioId, puntos: 1.75 },
        };
        const editBoth = () => agent.post(selectiveBookletPath + '/correcciones').send(mixedEdit);
        const mixedCalls = comparison.calls.length;
        expect((await editBoth().expect(202)).body.estado).toBe('COMPARANDO');
        await editBoth().expect(409);
        await attemptSwap1bReference().expect(409);
        await agent.get(selectiveBookletPath + '/informe').expect(409);
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        expect(comparison.calls).toHaveLength(mixedCalls + 1);
        expect(comparison.calls.at(-1)?.referenceEntries.map((e) => e.claveEjercicio)).toEqual(['1a']);
        expect(comparison.calls.at(-1)?.transcription.at(-1)?.latex).toBe('x=5');
        expect(transcriber.calls).toHaveLength(transcribeCountBeforeEdit);
        const mixed = (await agent.get(selectiveBookletPath).expect(200)).body;
        expect(mixed.estado).toBe('LISTO');
        expect(mixed.puntajeEstimado).toBe(6.75);
        expect(mixed.valoracionPorResultado.items[0]).toMatchObject({
          puntos: 1.75, revisadoPorDocente: true,
        });
        expect(mixed.observaciones).toEqual(afterSelective.observaciones);
        expect(mixed.valoracionPorResultado.items[0].comentarioDocente).toBe(feedback);
        expect(mixed.transcripcion[0]).toEqual(afterSelective.transcripcion[0]);
        expect(mixed.transcripcion[1]).toMatchObject({
          latex: 'x=5', latexOriginal: null, region: doubtful1aStep.region,
        });
        expect(mixed.valoracionPorResultado.items[1]).toEqual(item1bBefore);
        expect(await history1a()).toEqual([
          ...beforeRetry,
          { puntaje_propuesto: 0, puntaje_final: 2.45, accion_docente: 'AJUSTADA', resultado_leido_latex: 'x = 4' },
        ]);
        const mixedReport = await agent.get(selectiveBookletPath + '/informe').expect(200);
        if (typstBin && process.env['TEST_PDFTOTEXT_BIN']) {
          const text = execFileSync(process.env['TEST_PDFTOTEXT_BIN'], ['-', '-'], {
            input: Buffer.from(mixedReport.body), encoding: 'utf8',
          }).replace(/\s+/gu, ' ');
          expect(text).toContain(afterSelective.observaciones[0].detalle);
          expect(text).toContain('Conclusión verificada en rama de control 1b.');
          expect(text).toMatch(/6[.,]75/u);
          expect(text).toMatch(/1[.,]75/u);
        }
        const beforeClear = comparison.calls.length;
        await agent
          .post(selectiveBookletPath + '/correcciones')
          .send({
            actualizadoEnBase: mixed.actualizadoEn,
            puntaje: {
              ejercicioId: item1aCurrent.ejercicioId,
              puntos: 1.75,
              comentarioDocente: '',
            },
          })
          .expect(202);
        const originalGetObjectBytes =
          objectStorage.getObjectBytes.bind(objectStorage);
        objectStorage.getObjectBytes = async (key: string) => {
          if (key.startsWith('rubricas/')) {
            throw new Error('Simulated rubric storage outage during PDF stage');
          }
          return originalGetObjectBytes(key);
        };
        try {
          expect(await worker.processNextJob()).toMatchObject({
            finalStatus: 'CONSOLIDADO',
          });
        } finally {
          objectStorage.getObjectBytes = originalGetObjectBytes;
        }
        const cleared = (await agent.get(selectiveBookletPath).expect(200)).body;
        expect(cleared.valoracionPorResultado.items[0].comentarioDocente).toBeUndefined();
        expect(cleared.transcripcion).toEqual(mixed.transcripcion);
        expect(comparison.calls).toHaveLength(beforeClear);

        // Keep the diagnosis of a pending sibling while revalidating a persisted
        // second-page link whose literal heading still says "Sin identificar".
        transcriber.pages.set(90, [
          { ejercicio: '1', latex: 'x+y=11', lectura: 'LEGIBLE' },
          { ejercicio: '1a', latex: '2+2=5', lectura: 'LEGIBLE' },
          { ejercicio: '1a', latex: null, lectura: 'DUDOSA' },
          { ejercicio: '1b', latex: 'y=7', lectura: 'LEGIBLE', marcaCierre: 'RESPUESTA' },
        ]);
        transcriber.pages.set(91, [
          { ejercicio: 'Sin identificar', latex: 'y=9', lectura: 'LEGIBLE' },
        ]);
        const markedPage = (marker: number) =>
          Buffer.concat([selectivePage.subarray(0, 8), Buffer.from([marker])]);
        const linkedBooklet = await agent
          .post(selectiveExamRoute + '/cuadernillos')
          .set('Idempotency-Key', randomUUID())
          .field('inscripcionId', currentRoster.find(r => r.correo === spare)!.id)
          .field('hojasCompletas', 'true')
          .attach('paginas', markedPage(90), 'primera.png')
          .attach('paginas', markedPage(91), 'segunda.png')
          .expect(202);
        const linkedPath = String(linkedBooklet.headers['location']);
        for (let stage = 0; stage < 3; stage++) {
          expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        }
        const linkedBefore = (await agent.get(linkedPath).expect(200)).body;
        const diagnosis = 'La igualdad aritmética no se cumple en el paso revisado.';
        const pendingObservation = {
          ejercicio: '1a', pagina: 1, paso: 1,
          categoria: 'PROCEDIMIENTO_POR_REVISAR', detalle: diagnosis,
        };
        expect(linkedBefore.valoracionPorResultado.items[0].estado).toBe('PENDIENTE');
        expect(linkedBefore.observaciones).toContainEqual(expect.objectContaining(pendingObservation));
        const sharedHeader = linkedBefore.transcripcion[0];
        expect(sharedHeader.ejercicio).toBe('1');
        expect(sharedHeader).not.toHaveProperty('ejercicioId');
        expect(await sql.prepare(
          'SELECT ejercicio_id, clave_familia_compartida FROM paso_desarrollo WHERE id=?',
        ).get(sharedHeader.pasoId)).toEqual({ ejercicio_id: null, clave_familia_compartida: '1' });
        expect(linkedBefore.transcripcion[4]).toMatchObject({
          pagina: 2, ejercicio: 'Sin identificar', ejercicioId: null,
        });
        const lastStepId = linkedBefore.transcripcion[4].pasoId;
        const owner = otherReferenceEntry.ejercicioId;
        // Reproduce a legacy foreign key without changing the original label.
        await sql.prepare(
          'UPDATE paso_desarrollo SET ejercicio_id=?, tipo_error_codigo=NULL, detalle_verificacion=NULL WHERE id=? AND ejercicio_id IS NULL',
        ).run(owner, lastStepId);
        await agent.post(linkedPath + '/correcciones').send({
          actualizadoEnBase: linkedBefore.actualizadoEn,
          lectura: { pasoId: lastStepId, latex: 'y=7' },
        }).expect(202);
        const evidence = { ejercicio: 'Sin identificar', pagina: 2, paso: 1 };
        comparison.nextHandler = async () => ({
          model: 'controlled',
          observations: [],
          verdicts: [{
            ejercicioId: owner, estado: 'CORRECTO', motivo: 'Resultado confirmado.',
            resultadoLeido: 'y=7', evidencia: evidence,
          }],
        });
        try {
          expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        } finally {
          comparison.nextHandler = null;
        }
        expect(comparison.calls.at(-1)!.transcription).toContainEqual(expect.objectContaining(evidence));
        expect(comparison.calls.at(-1)!.transcription).toContainEqual(expect.objectContaining({
          ejercicio: '1', ownershipKind: 'FAMILY_SHARED', latex: 'x+y=11',
        }));
        expect(await worker.processNextJob()).toMatchObject({ finalStatus: 'CONSOLIDADO' });
        const linkedAfter = (await agent.get(linkedPath).expect(200)).body;
        expect(linkedAfter.valoracionPorResultado.items[1]).toMatchObject({
          ejercicioId: owner, estado: 'CORRECTO', evidencia: evidence,
        });
        expect(linkedAfter.observaciones).toContainEqual(expect.objectContaining(pendingObservation));
        expect(await sql.prepare('SELECT ejercicio_id FROM paso_desarrollo WHERE id=?').get(lastStepId))
          .toEqual({ ejercicio_id: owner });
        const linkedPdf = await agent.get(linkedPath + '/informe').expect(200);
        if (typstBin && process.env['TEST_PDFTOTEXT_BIN']) {
          const text = execFileSync(process.env['TEST_PDFTOTEXT_BIN'], ['-', '-'], {
            input: Buffer.from(linkedPdf.body), encoding: 'utf8',
          }).replace(/\s+/gu, ' ');
          expect(text).toContain(diagnosis);
        }

        await attemptSwap1bReference().expect(201);
        const historic = (await agent.get(selectiveBookletPath).expect(200)).body;
        expect(historic.puntajeEstimado).toBe(6.75);
        expect(historic.valoracionPorResultado.items[1].resultadoEsperado).toBeNull();

        // Audit Finding 6: Editing an exercise whose legacy row copied step 1 into enunciado_latex
        // must not resurrect the old step 1 as an exercise statement.
        const currentExamDetail = (await agent.get(selectiveExamRoute).expect(200)).body;
        const targetLegacyEx = currentExamDetail.referencia[1];
        const legacySolutionKey = `soluciones/${randomUUID()}/legacy-v1.md`;
        const legacyV1Markdown = [
          `# Solución de referencia · ${targetLegacyEx.ejercicio}`,
          '',
          '- Clave: `1b`',
          '',
          '## Pasos',
          '',
          '### Paso 1',
          '~~~latex',
          'y = 2',
          '~~~',
          '',
        ].join('\n');
        const legacyV1Bytes = Buffer.from(legacyV1Markdown, 'utf8');
        const legacyV1Sha = createHash('sha256').update(legacyV1Bytes).digest('hex');
        await objectStorage.putObjectBytes({
          key: legacySolutionKey,
          bytes: legacyV1Bytes,
          contentType: 'text/markdown',
        });
        await sql
          .prepare(
            `UPDATE objeto_privado
             SET clave_almacenamiento = ?, sha256 = ?, tamano_bytes = ?
             WHERE id = (SELECT solucion_objeto_id FROM ejercicio WHERE id = ?)`,
          )
          .run(
            legacySolutionKey,
            legacyV1Sha,
            legacyV1Bytes.byteLength,
            targetLegacyEx.ejercicioId,
          );
        await sql
          .prepare(`UPDATE ejercicio SET enunciado_latex = 'y = 2' WHERE id = ?`)
          .run(targetLegacyEx.ejercicioId);

        const afterLegacyEdit = (
          await agent
            .post(selectiveExamRoute + '/referencia/confirmaciones')
            .set('Idempotency-Key', randomUUID())
            .send({
              ejercicioId: targetLegacyEx.ejercicioId,
              referenciaVersionBase: currentExamDetail.referenciaVersion,
              pasos: [{ numero: 1, latex: 'y = 3' }],
              criterioResultado: { resultadoEsperado: 'y = 3', puntajeMaximo: 5 },
            })
            .expect(201)
        ).body;
        const editedLegacyItem = afterLegacyEdit.referencia.find(
          (item: { ejercicioId: string }) => item.ejercicioId === targetLegacyEx.ejercicioId,
        );
        expect(editedLegacyItem.enunciado).toBeUndefined();
        expect(editedLegacyItem.pasos).toEqual([{ numero: 1, latex: 'y = 3' }]);
        for (const maximum of [0, 100]) {
          const registered = await agent.post(sectionRoute + '/examenes')
            .set('Idempotency-Key', randomUUID())
            .field('elementoId', item)
            .field('titulo', 'Escala ' + maximum)
            .field('puntajeMaximo', String(maximum))
            .attach('archivo', testPdf, { filename: 'enunciado.pdf', contentType: 'application/pdf' })
            .expect(202);
          expect(registered.body.puntajeMaximo).toBe(maximum === 0 ? null : maximum);
        }

        // Audit Finding 5: Saving rubric from an earlier-term section after advancing to 1-2027
        // must snapshot 1-2027 and zero stale 1-2026 competency elements in the R2 YAML.
        const nextTermId = randomUUID();
        await sql
          .prepare("UPDATE semestre SET vigente = FALSE WHERE vigente = TRUE")
          .run();
        await sql
          .prepare(
            "INSERT INTO semestre (id, periodo, vigente) VALUES (?, '1-2027', TRUE)",
          )
          .run(nextTermId);
        const impactInTerm2027 = (
          await agent.get(sectionRoute + '/rubrica/impacto').expect(200)
        ).body;
        expect(impactInTerm2027.semestreVigente.periodo).toBe('1-2027');
        const currentRubricBeforeNextTermSave = (
          await agent.get(sectionRoute + '/rubrica').expect(200)
        ).body;
        await agent
          .put(sectionRoute + '/rubrica')
          .set('Idempotency-Key', randomUUID())
          .send({
            rubricaHashBase: currentRubricBeforeNextTermSave.rubricaHash,
            impactoHashBase: impactInTerm2027.impactoHash,
            criterios: [
              {
                grupoCodigo: 'GENERAL',
                orden: 1,
                nombre: 'Rigor en 1-2027',
                descripcion: 'Criterio general vigente en el nuevo semestre.',
                activo: true,
              },
            ],
          })
          .expect(200);
        const latestRubricKeyRow = await sql
          .prepare<[string], { clave_almacenamiento: string }>(
            `SELECT op.clave_almacenamiento
             FROM docente_materia dm
             JOIN objeto_privado op ON op.id = dm.rubrica_objeto_id
             WHERE dm.docente_id = ?
             ORDER BY dm.actualizado_en DESC
             LIMIT 1`,
          )
          .get(teacher);
        const nextTermYaml = (
          await objectStorage.getObjectBytes(
            latestRubricKeyRow!.clave_almacenamiento,
          )
        ).toString('utf8');
        expect(nextTermYaml).toContain('termPeriod: "1-2027"');
        expect(nextTermYaml).toContain('competencyElements: []');

        await agent.post('/api/auth/logout').expect(204);
        await agent.get(path).expect(401);
        await request(app.getHttpServer()).get(examRoute + '/eventos')
          .set('Authorization', 'Bearer ' + bearerToken).timeout(3000).expect(401);
      } finally {
        await app?.close();
        await setupPool.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
      }
    }, 30_000);
  },
);
