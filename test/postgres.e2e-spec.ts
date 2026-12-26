import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApplication } from '../src/bootstrap.js';
import { SafeLogger } from '../src/common/logging/safe-logger.js';
import { APP_CONFIG_KEY, validateAppEnv } from '../src/config/app.config.js';
import { setCurrentTerm } from '../src/database/current-term.js';
import { DatabaseService } from '../src/database/database.service.js';
import { migratePostgres } from '../src/database/postgres-migrator.js';
import { openPostgresPool } from '../src/database/sql-connection.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { BookletsWorkerService } from '../src/modules/booklets/application/booklets-worker.service.js';
import {
  BOOKLET_COMPARATOR,
  BOOKLET_TRANSCRIBER,
} from '../src/modules/booklets/application/ports/booklet-pipeline.port.js';
import { REFERENCE_SOLVER_PORT } from '../src/modules/exams/application/ports/reference-solver.port.js';
import { ReferenceWorkerService } from '../src/modules/exams/application/reference-worker.service.js';
import { REPORT_PDF_GENERATOR_PORT } from '../src/modules/reports/application/ports/report-pdf-generator.port.js';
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
  'PostgreSQL 16 end-to-end 25-table zero-JSON academic workflow',
  () => {
    it('enforces 3NF 25-table zero-JSON schema, R2 YAML/Markdown cache, subject rubric P1-09 matrix, NUMERIC(6,2) 2.91 precision, booklet pipeline, and Typst PDF download', async () => {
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
        const testing = await Test.createTestingModule({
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
        app = testing.createNestApplication({ logger: false });
        configureApplication(app);
        await app.init();

        const sql = app.get(DatabaseService).sql;

        // 1. Structural assertions: 25 base tables + 1 view + 0 JSON/JSONB/BYTEA columns.
        const baseTableCount = await sql
          .prepare<[string], { total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM information_schema.tables
             WHERE table_schema = ?
               AND table_type = 'BASE TABLE'
               AND table_name <> 'migraciones_aplicadas'`,
          )
          .get(schema);
        expect(baseTableCount?.total).toBe(25);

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
          .prepare<[string], { table_name: string; column_name: string; data_type: string }>(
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
        await foreignAgent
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

        // Verify SSE strictly rejects session tokens passed in query string (D5 security fix).
        await request(app.getHttpServer())
          .get(examRoute + '/eventos')
          .query({ sesion: bearerToken })
          .expect(401);

        await agent.delete(`${sectionRoute}/elementos/${item}`).expect(409);
        await expect(
          sql.prepare('DELETE FROM elemento_competencia WHERE id = ?').run(item),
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

        const worker = app.get(BookletsWorkerService);
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
        });
        expect((await agent.get(path).expect(200)).body.estado).toBe(
          'ESPERA_REFERENCIA',
        );
        expect(
          await app.get(ReferenceWorkerService).processNextJob(),
        ).toMatchObject({
          finalStatus: 'LISTA',
        });
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
        });
        expect(await worker.processNextJob()).toMatchObject({
          processed: true,
        });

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

        // Close Parcial Cerrado P2 (0 unconfirmed booklets) and verify impact preview excludes CERRADO exams.
        await sql
          .prepare(
            "UPDATE examen SET estado_ciclo = 'CERRADO', cerrado_por = ?, cerrado_en = ? WHERE id = ?",
          )
          .run(teacher, '2026-03-01T00:00:00.000Z', closedExamInParallel2);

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
          await agent
            .get(`/api/paralelos/${otherSection}/nomina`)
            .expect(200)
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
        const savedRubricOutcome = (
          await agent
            .put(sectionRoute + '/rubrica')
            .set('Idempotency-Key', randomUUID())
            .send({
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
            })
            .expect(200)
        ).body;
        const savedRubric = savedRubricOutcome.rubrica;
        expect(savedRubric.confirmada).toBe(true);
        expect(savedRubric.rubricaHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(savedRubric.criterios).toHaveLength(2);
        expect(savedRubricOutcome.impacto.afectados).toHaveLength(2);

        const sharedInParallel2 = (
          await agent
            .get(`/api/paralelos/${otherSection}/rubrica`)
            .expect(200)
        ).body;
        expect(sharedInParallel2.rubricaHash).toBe(savedRubric.rubricaHash);
        expect(sharedInParallel2.criterios).toEqual(savedRubric.criterios);

        const separateSubjectRubric = (
          await agent
            .get(`/api/paralelos/${distinctSubjectSection}/rubrica`)
            .expect(200)
        ).body;
        expect(separateSubjectRubric.confirmada).toBe(false);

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
            { ejercicio: string; estado_evaluacion: string; puntaje_propuesto: number }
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
            { etiqueta_ejercicio: string; estado_paso: string; marca_cierre: string | null }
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
        const revisedExam = (
          await agent
            .post(examRoute + '/referencia/confirmaciones')
            .set('Idempotency-Key', randomUUID())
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

        // Verify teacher AJUSTADA decision preserves puntaje_propuesto (2.91) and records exact 2-decimal puntaje_final (2.45).
        await sql
          .prepare(
            `UPDATE valoracion_ejercicio
             SET accion_docente = 'AJUSTADA',
                 puntaje_final = 2.45,
                 decidido_en = '2026-03-02T10:00:00.000Z'
             WHERE cuadernillo_id = ?`,
          )
          .run(bookletId);
        const adjustedDetail = (await agent.get(path).expect(200)).body;
        expect(adjustedDetail.valoracionPorResultado.items[0].puntos).toBe(
          2.45,
        );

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

        await agent.post('/api/auth/logout').expect(204);
        await agent.get(path).expect(401);
      } finally {
        await app?.close();
        await setupPool.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
      }
    }, 30_000);
  },
);
