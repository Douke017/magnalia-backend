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
import { ControlledReportCompiler } from './doubles/controlled-report-compiler.js';
import { ControlledReferenceSolver } from './doubles/controlled-reference-solver.js';
import { ControlledTranscription } from './doubles/controlled-transcription.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import { buildXlsxBuffer } from './helpers/xlsx-fixture.js';

const postgresUrl = process.env['TEST_POSTGRES_URL'];
const typstBin = process.env['TEST_TYPST_BIN'];
const testPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const testPage = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe.runIf(Boolean(postgresUrl))('PostgreSQL 16 end-to-end academic workflow', () => {
  it('enforces teacher access, CORS/Bearer auth, academic limits, booklet pipeline, PDF download, and term updates', async () => {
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
      transcriber.pages.set(1, [{ ejercicio: '1', latex: 'x=2', lectura: 'LEGIBLE' }]);
      solver.enqueue({
        kind: 'COMPLETA',
        ejercicios: [
          {
            ejercicio: '1',
            pasos: [{ numero: 1, latex: 'x=2' }],
            criterioResultado: { resultadoEsperado: 'x=2', puntajeMaximo: 2 },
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
      const testing = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(APP_CONFIG_KEY).useValue(config)
        .overrideProvider(IDENTITY_PROVIDER_PORT).useClass(ControlledIdentityProvider)
        .overrideProvider(OBJECT_STORAGE_PORT).useClass(InMemoryObjectStorage)
        .overrideProvider(REFERENCE_SOLVER_PORT).useValue(solver)
        .overrideProvider(BOOKLET_TRANSCRIBER).useValue(transcriber)
        .overrideProvider(BOOKLET_COMPARATOR).useClass(ControlledComparison)
        .overrideProvider(REPORT_PDF_GENERATOR_PORT).useValue(reportCompiler)
        .compile();
      app = testing.createNestApplication({ logger: false });
      configureApplication(app);
      await app.init();

      const sql = app.get(DatabaseService).sql;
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
        .prepare("INSERT INTO semestre (id, periodo, vigente) VALUES (?, '1-2026', TRUE)")
        .run(term);

      const agent = request.agent(app.getHttpServer());
      const start = await agent.get('/api/auth/google').expect(302);
      const state = new URL(String(start.headers['location'])).searchParams.get('state');
      const callback = await agent
        .get('/api/auth/google/callback')
        .query({ code: `test:${email}`, state })
        .expect(302);
      const redirectLocation = String(callback.headers['location']);
      expect(redirectLocation).toMatch(/^https:\/\/frontend\.example\.com\/paralelos#sesion=/);
      const bearerToken = decodeURIComponent(redirectLocation.split('#sesion=')[1]!);

      // Verify Bearer authentication without cookies.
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

      // Verify ownership isolation (foreign teacher receives 404).
      const foreignAgent = request.agent(app.getHttpServer());
      const foreignStart = await foreignAgent.get('/api/auth/google').expect(302);
      const foreignState = new URL(String(foreignStart.headers['location'])).searchParams.get('state');
      await foreignAgent
        .get('/api/auth/google/callback')
        .query({ code: `test:${foreignEmail}`, state: foreignState })
        .expect(302);
      await foreignAgent.get(sectionRoute).expect(404);

      // Verify 4-element competency limit per section.
      const item = (
        await agent.post(sectionRoute + '/elementos').send({ nombre: 'Límites' }).expect(201)
      ).body.id as string;
      await agent.post(sectionRoute + '/elementos').send({ nombre: 'Derivadas' }).expect(201);
      await agent.post(sectionRoute + '/elementos').send({ nombre: 'Integrales' }).expect(201);
      await agent.post(sectionRoute + '/elementos').send({ nombre: 'Series' }).expect(201);
      await agent.post(sectionRoute + '/elementos').send({ nombre: 'Extra' }).expect(409);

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
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        .expect(200);
      const enrollment = (await agent.get(sectionRoute + '/nomina').expect(200)).body[0].id as string;

      const student = request.agent(app.getHttpServer());
      const studentStart = await student.get('/api/auth/google').expect(302);
      const studentState = new URL(String(studentStart.headers['location'])).searchParams.get('state');
      await student
        .get('/api/auth/google/callback')
        .query({ code: `test:${studentEmail}`, state: studentState })
        .expect(403);
      await student.get(sectionRoute + '/nomina').expect(401);

      const exam = (
        await agent
          .post(sectionRoute + '/examenes')
          .set('Idempotency-Key', randomUUID())
          .field('elementoId', item)
          .field('titulo', 'Examen PostgreSQL')
          .field('puntajeMaximo', '2')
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

      // Verify schema cleanup: zero obsolete ephemeral tables and zero persona.ci column.
      const obsoleteTables = await sql
        .prepare<[string], { table_name: string }>(
          `SELECT table_name
           FROM information_schema.tables
           WHERE table_schema = ?
             AND table_name IN ('oauth_estado', 'evento_examen', 'confirmacion_referencia')`,
        )
        .all(schema);
      expect(obsoleteTables).toEqual([]);

      const obsoleteCiColumn = await sql
        .prepare<[string], { column_name: string }>(
          `SELECT column_name
           FROM information_schema.columns
           WHERE table_schema = ?
             AND table_name = 'persona'
             AND column_name = 'ci'`,
        )
        .all(schema);
      expect(obsoleteCiColumn).toEqual([]);

      // Verify deleting a competency element that already has exams is blocked (HTTP 409 and DB RESTRICT 23503).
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
      const sseRes = await fetch(`http://127.0.0.1:${port}${examRoute}/eventos`, {
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${bearerToken}`,
        },
        signal: sseAbort.signal,
      });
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
        .attach('paginas', testPage, { filename: 'hoja.png', contentType: 'image/png' })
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
      expect(await worker.processNextJob()).toMatchObject({ processed: true });
      expect((await agent.get(path).expect(200)).body.estado).toBe('ESPERA_REFERENCIA');
      expect(await app.get(ReferenceWorkerService).processNextJob()).toMatchObject({
        finalStatus: 'LISTA',
      });
      expect(await worker.processNextJob()).toMatchObject({ processed: true });
      expect(await worker.processNextJob()).toMatchObject({ processed: true });

      const nextTerm = randomUUID();
      await sql
        .prepare("INSERT INTO semestre (id, periodo, vigente) VALUES (?, '2-2026', FALSE)")
        .run(nextTerm);
      expect(await setCurrentTerm(sql, '2-2026')).toEqual({
        vigente: { id: nextTerm, periodo: '2-2026' },
      });

      const evaluated = (await agent.get(path).expect(200)).body;
      expect(evaluated).toMatchObject({
        estado: 'LISTO',
        puntajeEstimado: 2,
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

      // Verify ownership isolation directly on the PDF endpoint (foreign teacher receives 404).
      await foreignAgent.get(path + '/informe').expect(404);

      // Verify normalized relational grading rows exist in PostgreSQL (3FN).
      const bookletId = path.split('/').at(-1)!;
      const scoredItems = await sql
        .prepare<[string], { ejercicio: string; estado: string; puntos: number }>(
          'SELECT ejercicio, estado, puntos FROM cuadernillo_valoracion_item WHERE cuadernillo_id = ? ORDER BY orden',
        )
        .all(bookletId);
      expect(scoredItems).toEqual([{ ejercicio: '1', estado: 'CORRECTO', puntos: 2 }]);

      const comparedReference = sql.prepare<[string], { referencia_comparada_id: string }>(
        'SELECT referencia_comparada_id FROM cuadernillo WHERE id = ?',
      );
      const originalExam = (await agent.get(examRoute).expect(200)).body;
      const originalReferenceId = originalExam.referenciaVersion as string;
      expect(originalReferenceId).toEqual(expect.any(String));
      expect(await comparedReference.get(bookletId)).toEqual({
        referencia_comparada_id: originalReferenceId,
      });
      expect(evaluated).toMatchObject({
        referenciaComparada: { referenciaVersion: originalReferenceId, cuadernilloVersion: 1 },
        valoracionPorResultado: { referenciaVersion: originalReferenceId, cuadernilloVersion: 1 },
      });

      const revisedSteps = [{ numero: 1, latex: 'x=3' }];
      const revisedCriterion = { resultadoEsperado: 'x=3', puntajeMaximo: 2 };
      const revisedExam = (
        await agent.post(examRoute + '/referencia/confirmaciones')
          .set('Idempotency-Key', randomUUID())
          .send({
            ejercicioId: originalExam.referencia[0].ejercicioId,
            referenciaVersionBase: originalReferenceId,
            pasos: revisedSteps,
            criterioResultado: revisedCriterion,
          })
          .expect(201)
      ).body;
      const revisedReferenceId = revisedExam.referenciaVersion as string;
      expect(revisedReferenceId).toEqual(expect.any(String));
      expect(revisedReferenceId).not.toBe(originalReferenceId);
      expect((await agent.get(examRoute).expect(200)).body).toMatchObject({
        referenciaVersion: revisedReferenceId,
        referencia: [{ pasos: revisedSteps, criterioResultado: revisedCriterion }],
      });
      const currentReference = await sql.prepare<[string], { id: string }>(
        'SELECT id FROM referencia_examen WHERE examen_id = ? AND vigente',
      ).get(exam);
      expect(currentReference).toEqual({ id: revisedReferenceId });
      expect(await comparedReference.get(bookletId)).toEqual({
        referencia_comparada_id: originalReferenceId,
      });
      const historical = (await agent.get(path).expect(200)).body;
      expect(historical.referenciaComparada).toEqual(evaluated.referenciaComparada);
      expect(historical.valoracionPorResultado).toEqual(evaluated.valoracionPorResultado);
      expect(historical.observaciones).toEqual(evaluated.observaciones);
      expect(historical.puntajeEstimado).toBe(2);
      const historicalPdf = await agent.get(path + '/informe').expect(200);
      expect(Buffer.from(historicalPdf.body)).toEqual(pdfBytes);

      // Verify DB-enforced integrity: XOR on objeto_privado, same-section FK on examen_elemento, and reference immutability.
      const pdfObj = await sql
        .prepare<[string], { objeto_id: string }>(
          'SELECT objeto_id FROM informe_cuadernillo WHERE cuadernillo_id = ?',
        )
        .get(bookletId);
      expect(pdfObj?.objeto_id).toBeTruthy();

      await expect(
        sql
          .prepare(
            `INSERT INTO examen (id, paralelo_id, tipo, objeto_enunciado_id, titulo, estado_referencia, creado_en, actualizado_en)
             VALUES (?, ?, 'REGULAR', ?, 'Intento XOR invalido', 'EN_COLA', ?, ?)`,
          )
          .run(randomUUID(), section, pdfObj!.objeto_id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
      ).rejects.toMatchObject({ code: '23503' });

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

      await expect(
        sql
          .prepare(
            'INSERT INTO examen_elemento (paralelo_id, examen_id, elemento_id) VALUES (?, ?, ?)',
          )
          .run(section, exam, otherItem),
      ).rejects.toMatchObject({ code: '23503' });

      await expect(
        sql.prepare('DELETE FROM referencia_examen WHERE examen_id = ?').run(exam),
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        sql.prepare("UPDATE referencia_examen SET modelo = 'mutado' WHERE examen_id = ?").run(exam),
      ).rejects.toMatchObject({ code: '23514' });

      await agent.post('/api/auth/logout').expect(204);
      await agent.get(path).expect(401);
    } finally {
      await app?.close();
      await setupPool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 20_000);
});
