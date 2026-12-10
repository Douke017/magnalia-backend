import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
import { CuadernillosWorkerService } from '../src/modules/cuadernillos/application/cuadernillos-worker.service.js';
import {
  COMPARADOR_CUADERNILLO,
  CUADERNILLO_INFORME_STORAGE,
  CUADERNILLO_PIPELINE_REPOSITORY,
  TRANSCRIPTOR_CUADERNILLO,
  type AlmacenInformeCuadernillo,
  type CuadernilloPipelineRepository,
} from '../src/modules/cuadernillos/application/ports/cuadernillo-pipeline.port.js';
import {
  CUADERNILLOS_REPOSITORY_PORT,
  type CuadernillosRepositoryPort,
} from '../src/modules/cuadernillos/application/ports/cuadernillos-repository.port.js';
import {
  CONFIRMAR_OBJETO_INFORME_CUADERNILLO,
  type ConfirmarObjetoInformeCuadernillo,
} from '../src/modules/cuadernillos/infrastructure/cuadernillo-pipeline.sqlite.repository.js';
import { REFERENCIA_SOLVER_PORT } from '../src/modules/examenes/application/ports/referencia-solver.port.js';
import { ReferenciaWorkerService } from '../src/modules/examenes/application/referencia-worker.service.js';
import { ExamenesSqliteRepository } from '../src/modules/examenes/infrastructure/examenes.sqlite.repository.js';
import { INFORME_PDF_GENERATOR_PORT } from '../src/modules/informes/application/ports/informe-pdf-generator.port.js';
import { OBJECT_STORAGE_PORT } from '../src/storage/object-storage.port.js';
import { ControlledComparacion } from './doubles/controlled-comparacion.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledInformeCompiler } from './doubles/controlled-informe-compiler.js';
import { ControlledReferenciaSolver } from './doubles/controlled-referencia-solver.js';
import { ControlledTranscripcion } from './doubles/controlled-transcripcion.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const paralelo = SEED_IDS.paralelos.calculoA;
const examenes = `/api/paralelos/${paralelo}/examenes`;
const template =
  '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}';
const candidato = JSON.parse(
  readFileSync(
    resolve(
      '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
    ),
    'utf8',
  ),
) as OpenApiDocumentSpec;
const pdf = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
);
const png = (marca: number) =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marca]);

function aviso() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

async function login(
  app: INestApplication,
  correo: string = SEED_EMAILS.docenteUno,
) {
  const agente = request.agent(app.getHttpServer());
  const ingreso = await agente.get('/api/auth/google').expect(302);
  const estado = new URL(String(ingreso.headers['location'])).searchParams.get(
    'state',
  );
  expect(estado).toBeTruthy();
  await agente
    .get('/api/auth/google/callback')
    .query({ code: `test:${correo}`, state: estado })
    .expect(302);
  return agente;
}

describe('4.1 · Transcripción, comparación y etapa PDF', () => {
  let app: INestApplication | undefined;
  let db: Database.Database;
  let tempRoot: string;
  let dbPath: string;
  let elemento: string;
  let inscripcion: string;
  let storage: InMemoryObjectStorage;
  let transcriptor: ControlledTranscripcion;
  let comparador: ControlledComparacion;
  let solver: ControlledReferenciaSolver;
  let compiler: ControlledInformeCompiler;
  let objetos: Map<string, string>;
  let confirmados: string[];
  let confirmarResultado: boolean;

  const guardarInformeTemporal: AlmacenInformeCuadernillo['guardarInformeTemporal'] =
    async (cuadernilloId) => {
      const id = randomUUID();
      objetos.set(id, cuadernilloId);
      return id;
    };
  const confirmarObjeto: ConfirmarObjetoInformeCuadernillo = (
    conexion,
    { objetoId, cuadernilloId },
  ) => {
    expect(conexion.inTransaction).toBe(true);
    expect(objetos.get(objetoId)).toBe(cuadernilloId);
    if (confirmarResultado) confirmados.push(objetoId);
    return confirmarResultado;
  };

  async function montar(): Promise<INestApplication> {
    const testing = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(IDENTITY_PROVIDER_PORT)
      .useClass(ControlledIdentityProvider)
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(REFERENCIA_SOLVER_PORT)
      .useValue(solver)
      .overrideProvider(TRANSCRIPTOR_CUADERNILLO)
      .useValue(transcriptor)
      .overrideProvider(COMPARADOR_CUADERNILLO)
      .useValue(comparador)
      .overrideProvider(INFORME_PDF_GENERATOR_PORT)
      .useValue(compiler)
      .overrideProvider(CUADERNILLO_INFORME_STORAGE)
      .useValue({ guardarInformeTemporal })
      .overrideProvider(CONFIRMAR_OBJETO_INFORME_CUADERNILLO)
      .useValue(confirmarObjeto)
      .compile();
    const nest = testing.createNestApplication({ logger: false });
    configureApplication(nest);
    await nest.init();
    db = nest.get(DatabaseService).getConnection();
    return nest;
  }

  function pasosIniciales() {
    transcriptor.paginas.set(1, [
      { ejercicio: '1', latex: '1+x = y', lectura: 'LEGIBLE' },
      { ejercicio: '1', latex: '2+3=6', lectura: 'LEGIBLE' },
    ]);
    transcriptor.paginas.set(2, [
      { ejercicio: '1', latex: 'x=z+1', lectura: 'LEGIBLE' },
      { ejercicio: '1', latex: null, lectura: 'DUDOSA' },
    ]);
  }

  async function recibir(
    maximo: number | null,
    migrar = true,
    paginas = [1, 2],
  ) {
    const agente = await login(app!);
    const alta = agente
      .post(examenes)
      .set('Idempotency-Key', randomUUID())
      .field('elementoId', elemento)
      .field('titulo', 'Examen sintético')
      .attach('archivo', pdf, {
        filename: 'enunciado.pdf',
        contentType: 'application/pdf',
      });
    if (maximo !== null) alta.field('puntajeMaximo', String(maximo));
    const examen = await alta.expect(202);
    const examenId = examen.body.id as string;
    const subida = agente
      .post(`${examenes}/${examenId}/cuadernillos`)
      .set('Idempotency-Key', randomUUID())
      .field('inscripcionId', inscripcion);
    for (const marca of paginas) {
      subida.attach('paginas', png(marca), {
        filename: `hoja-${marca}.png`,
        contentType: 'image/png',
      });
    }
    const cuadernillo = await subida.expect(202);
    if (migrar) {
      expect(runMigrations(db).applied).toEqual(['010', '011']);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    }
    return {
      agente,
      examenId,
      id: cuadernillo.body.id as string,
      ruta: String(cuadernillo.headers['location']),
    };
  }

  function worker() {
    return app!.get(CuadernillosWorkerService);
  }

  async function resolverReferencia() {
    solver.enqueue({
      kind: 'COMPLETA',
      ejercicios: [
        { ejercicio: 'Ejercicio 1', pasos: [{ numero: 1, latex: 'x+1 = y' }] },
      ],
    });
    expect(
      await app!.get(ReferenciaWorkerService).procesarSiguienteTrabajo(),
    ).toMatchObject({ estadoFinal: 'LISTA' });
  }

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'magnalia-pipeline-'));
    dbPath = join(tempRoot, 'pruebas.sqlite');
    elemento = randomUUID();
    inscripcion = randomUUID();
    const inicial = openSqliteDatabase(dbPath);
    try {
      runMigrations(
        inicial,
        REGISTERED_MIGRATIONS.filter(({ version }) => version <= '009'),
      );
      seedDemoData(inicial);
      const ahora = new Date().toISOString();
      inicial
        .prepare(
          `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
        VALUES (?, ?, 'Integrales', 'integrales', ?)`,
        )
        .run(elemento, paralelo, ahora);
      inicial
        .prepare(
          'INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en) VALUES (?, ?, ?, ?)',
        )
        .run(
          inscripcion,
          paralelo,
          SEED_IDS.personas.estudianteSinAcceso,
          ahora,
        );
    } finally {
      inicial.close();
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
    transcriptor = new ControlledTranscripcion();
    comparador = new ControlledComparacion();
    solver = new ControlledReferenciaSolver();
    compiler = new ControlledInformeCompiler();
    objetos = new Map();
    confirmados = [];
    confirmarResultado = true;
    app = await montar();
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

  it('conserva el checkpoint de página 1 al cerrar el proceso y rechaza una escritura con el lease anterior', async () => {
    const cuadernillo = await recibir(100);
    pasosIniciales();
    const paginaDos = aviso();
    const salidaAnterior = aviso();
    transcriptor.antesDeResponder = (marca) => {
      if (marca !== 2) return Promise.resolve();
      paginaDos.resolve();
      return salidaAnterior.promise;
    };
    const trabajos = app!.get<CuadernillosRepositoryPort>(
      CUADERNILLOS_REPOSITORY_PORT,
    );
    const reclamo = vi.spyOn(trabajos, 'reclamarSiguienteTrabajoCuadernillo');
    const procesoInterrumpido = worker()
      .procesarSiguienteTrabajo()
      .catch((error: unknown) => error);
    try {
      await paginaDos.promise;
      const anterior = reclamo.mock.results[0]?.value;
      if (!anterior) throw new Error('El worker no reclamó el cuadernillo.');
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
      app = await montar();
      transcriptor.antesDeResponder = undefined;
      db.prepare(
        "UPDATE trabajo_cola SET lease_expira_en = '2000-01-01' WHERE recurso_id = ?",
      ).run(cuadernillo.id);
      expect(await worker().procesarSiguienteTrabajo()).toMatchObject({
        estadoFinal: 'CONSOLIDADO',
      });
      const checkpoint = app.get<CuadernilloPipelineRepository>(
        CUADERNILLO_PIPELINE_REPOSITORY,
      );
      expect(
        checkpoint.guardarCheckpoint(
          anterior,
          2,
          { modelo: 'tardío', pasos: [] },
          new Date().toISOString(),
        ),
      ).toBe(false);
      expect(transcriptor.llamadas.map(({ bytes }) => bytes.at(-1))).toEqual([
        1, 2, 2,
      ]);
      expect(
        transcriptor.llamadas.every(
          (entrada) => Object.keys(entrada).sort().join() === 'bytes,mimeType',
        ),
      ).toBe(true);
      expect(
        checkpoint
          .obtenerTranscripcion(cuadernillo.id)
          .map(({ pagina, paso }) => [pagina, paso]),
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
          .get(cuadernillo.id),
      ).toEqual({ n: 1 });
      const agente = await login(app);
      await agente
        .get(cuadernillo.ruta)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            id: cuadernillo.id,
            version: 1,
            estado: 'ESPERA_REFERENCIA',
          });
        });
    } finally {
      salidaAnterior.resolve();
      await procesoInterrumpido;
    }
  });

  it('despierta al cerrar la referencia y reintenta PDF con las observaciones y la duda conservadas', async () => {
    const { agente, ruta, id } = await recibir(100);
    pasosIniciales();
    comparador.puntajePropuesto = 75;
    expect(await worker().procesarSiguienteTrabajo()).toMatchObject({
      estadoFinal: 'CONSOLIDADO',
    });
    await agente
      .get(ruta)
      .expect(200)
      .expect(({ body }) => expect(body.estado).toBe('ESPERA_REFERENCIA'));
    expect(await worker().procesarSiguienteTrabajo()).toEqual({
      procesado: false,
    });

    await resolverReferencia();
    await agente
      .get(ruta)
      .expect(200)
      .expect(({ body }) => expect(body.estado).toBe('COMPARANDO'));
    expect(await worker().procesarSiguienteTrabajo()).toMatchObject({
      estadoFinal: 'CONSOLIDADO',
    });

    const antes = (await agente.get(ruta).expect(200)).body;
    expect(antes.estado).toBe('GENERANDO_PDF');
    expect(antes.puntajeEstimado).toBeNull();
    expect(
      antes.observaciones.map(
        ({
          pagina,
          paso,
          categoria,
        }: {
          pagina: number;
          paso: number;
          categoria: string;
        }) => [pagina, paso, categoria],
      ),
    ).toEqual([
      [2, 4, 'DUDA_DE_LECTURA'],
      [1, 2, 'ERROR_SUSTENTADO'],
      [2, 3, 'PROCEDIMIENTO_POR_REVISAR'],
    ]);
    expect(antes.observaciones[0].detalle).toContain('en la página indicada');
    expect(antes.transcripcion[3]).toEqual({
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
    expect(await worker().procesarSiguienteTrabajo()).toMatchObject({
      estadoFinal: 'FALLIDO',
    });
    const fallo = (await agente.get(ruta).expect(200)).body;
    expect(fallo).toMatchObject({
      estado: 'FALLIDO',
      informeDisponible: false,
      incidencia: [{ codigo: 'COMPILACION_FALLIDA', reintentable: true }],
      transcripcion: antes.transcripcion,
      observaciones: antes.observaciones,
    });
    expect(objetos.size).toBe(0);
    const otro = await login(app!, SEED_EMAILS.docenteDos);
    await otro.post(ruta + '/reintentos').expect(404);

    for (let i = 0; i < 2; i++) {
      await agente
        .post(ruta + '/reintentos')
        .expect(202)
        .expect('Location', ruta)
        .expect(({ body }) => expect(body.estado).toBe('GENERANDO_PDF'));
    }
    expect(await worker().procesarSiguienteTrabajo()).toMatchObject({
      estadoFinal: 'CONSOLIDADO',
    });
    const listo = await agente.get(ruta).expect(200);
    expect(listo.body).toMatchObject({
      estado: 'LISTO',
      informeDisponible: true,
      puntajeEstimado: null,
      incidencia: [{ codigo: 'LECTURA_DUDOSA', reintentable: false }],
      transcripcion: antes.transcripcion,
      observaciones: antes.observaciones,
    });
    expect(
      validateResponseAgainstOpenApi({
        doc: candidato,
        method: 'get',
        routePath: template,
        statusCode: 200,
        body: listo.body,
      }),
    ).toEqual([]);
    expect(transcriptor.llamadas).toHaveLength(2);
    expect(comparador.llamadas).toHaveLength(1);
    expect(compiler.llamadas[0]).toEqual(compiler.llamadas[1]);
    expect(confirmados).toHaveLength(1);
    await otro.get(ruta).expect(404);
    await agente.post(ruta + '/reintentos').expect(409);
  });

  it('cierra la referencia incompleta con la incidencia acordada en una sola transacción', async () => {
    const { agente, ruta, examenId, id } = await recibir(100);
    pasosIniciales();
    await worker().procesarSiguienteTrabajo();
    const repo = new ExamenesSqliteRepository(app!.get(DatabaseService));
    const actual = repo.reclamarSiguienteTrabajoReferencia(
      new Date().toISOString(),
      30,
    )!;
    const datos = {
      trabajoId: actual.trabajoId,
      leaseToken: actual.leaseToken,
      examenId,
      mensaje: 'Enunciado sintético incompleto',
      ahoraIso: new Date().toISOString(),
    };
    db.exec(`CREATE TEMP TRIGGER salida_bloqueada BEFORE UPDATE OF estado ON cuadernillo
      WHEN NEW.estado = 'REQUIERE_REVISION' BEGIN SELECT RAISE(ABORT, 'Bloqueo sintético'); END;`);
    expect(() => repo.marcarTrabajoReferenciaIncompleta(datos)).toThrow(
      'Bloqueo sintético',
    );
    expect(
      db
        .prepare('SELECT estado_referencia FROM examen WHERE id = ?')
        .get(examenId),
    ).toEqual({ estado_referencia: 'PROCESANDO' });
    expect(
      db
        .prepare('SELECT estado FROM trabajo_cola WHERE recurso_id = ?')
        .get(id),
    ).toEqual({ estado: 'COMPLETADO' });
    db.exec('DROP TRIGGER salida_bloqueada');
    expect(repo.marcarTrabajoReferenciaIncompleta(datos)).toBe(true);
    await agente
      .get(ruta)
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
    expect(await worker().procesarSiguienteTrabajo()).toEqual({
      procesado: false,
    });
    expect(comparador.llamadas).toHaveLength(0);
    await agente.post(ruta + '/reintentos').expect(409);
  });

  async function fallarIntentoReferencia(
    { agente, examenId }: Awaited<ReturnType<typeof recibir>>,
    statusReintento: 202 | 409,
  ) {
    solver.enqueue({ kind: 'DEPENDENCIA_TEMPORAL' });
    expect(
      await app!.get(ReferenciaWorkerService).procesarSiguienteTrabajo(),
    ).toMatchObject({ estadoFinal: 'FALLIDA' });
    const intento = await agente
      .post(`${examenes}/${examenId}/reintentos`)
      .expect(statusReintento);
    if (statusReintento === 409) {
      expect(intento.body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
    }
  }

  async function comprobarRevisionPorReferenciaFallida(
    { agente, ruta, id }: Awaited<ReturnType<typeof recibir>>,
  ) {
    const detalle = await agente.get(ruta).expect(200);
    expect(detalle.body).toMatchObject({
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
    expect(detalle.body.transcripcion).toHaveLength(4);
    expect(db.prepare(
      'SELECT estado, ultimo_error_codigo, lease_token FROM trabajo_cola WHERE recurso_id = ?',
    ).get(id)).toEqual({
      estado: 'REQUIERE_REVISION',
      ultimo_error_codigo: 'REFERENCIA_INCOMPLETA',
      lease_token: null,
    });
    await agente.post(ruta + '/reintentos').expect(409).expect(({ body }) => {
      expect(body.codigo).toBe('REINTENTO_NO_DISPONIBLE');
    });
    expect(await worker().procesarSiguienteTrabajo()).toEqual({ procesado: false });
  }

  it('cierra el cuadernillo que esperaba al fallar el último intento de referencia', async () => {
    const cuadernillo = await recibir(100);
    pasosIniciales();
    await worker().procesarSiguienteTrabajo();
    await fallarIntentoReferencia(cuadernillo, 202);
    await cuadernillo.agente.get(cuadernillo.ruta).expect(200).expect(({ body }) => {
      expect(body.estado).toBe('ESPERA_REFERENCIA');
    });
    await fallarIntentoReferencia(cuadernillo, 202);
    await fallarIntentoReferencia(cuadernillo, 409);
    await comprobarRevisionPorReferenciaFallida(cuadernillo);
  });

  it('cierra el cuadernillo que esperaba al vencer el último lease de referencia', async () => {
    const cuadernillo = await recibir(100);
    pasosIniciales();
    await worker().procesarSiguienteTrabajo();
    await fallarIntentoReferencia(cuadernillo, 202);
    await fallarIntentoReferencia(cuadernillo, 202);

    const repo = new ExamenesSqliteRepository(app!.get(DatabaseService));
    const reclamadoEn = Date.now() + 1_000;
    const ultimo = repo.reclamarSiguienteTrabajoReferencia(
      new Date(reclamadoEn).toISOString(), 1,
    );
    expect(ultimo).toMatchObject({
      examenId: cuadernillo.examenId,
      intentos: 3,
      maxIntentos: 3,
    });
    expect(repo.reclamarSiguienteTrabajoReferencia(
      new Date(reclamadoEn + 1_000).toISOString(), 1,
    )).toBeNull();
    await cuadernillo.agente
      .post(`${examenes}/${cuadernillo.examenId}/reintentos`)
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('REINTENTO_NO_DISPONIBLE'));
    await comprobarRevisionPorReferenciaFallida(cuadernillo);
  });

  it('conserva la transcripción que termina después del fallo definitivo de referencia', async () => {
    const cuadernillo = await recibir(100);
    pasosIniciales();
    const paginaDos = aviso();
    const terminar = aviso();
    transcriptor.antesDeResponder = async (marca) => {
      if (marca === 2) {
        paginaDos.resolve();
        await terminar.promise;
      }
    };
    const proceso = worker().procesarSiguienteTrabajo();
    try {
      await paginaDos.promise;
      await fallarIntentoReferencia(cuadernillo, 202);
      await fallarIntentoReferencia(cuadernillo, 202);
      await fallarIntentoReferencia(cuadernillo, 409);
      await cuadernillo.agente.get(cuadernillo.ruta).expect(200).expect(({ body }) => {
        expect(body.estado).toBe('TRANSCRIBIENDO');
      });
    } finally {
      terminar.resolve();
      await proceso;
    }
    await comprobarRevisionPorReferenciaFallida(cuadernillo);
  });

  it('sube desde 009 con análisis heredado y mantiene estimación nula sin escala ni confirmación del objeto', async () => {
    const { agente, ruta, id, examenId } = await recibir(null, false, [1]);
    await resolverReferencia();
    const repo = app!.get<CuadernillosRepositoryPort>(
      CUADERNILLOS_REPOSITORY_PORT,
    );
    const lease = repo.reclamarSiguienteTrabajoCuadernillo(
      new Date().toISOString(),
      30,
    )!;
    expect(
      repo.consolidarTranscripcionCuadernillo({
        ...lease,
        examenId,
        ahoraIso: new Date().toISOString(),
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
    expect(runMigrations(db).applied).toEqual(['010', '011']);
    expect(runMigrations(db)).toEqual({
      applied: [],
      skipped: REGISTERED_MIGRATIONS.map(({ version }) => version),
    });
    expect(db.pragma('foreign_key_check')).toEqual([]);

    comparador.puntajePropuesto = 50;
    await agente
      .get(ruta)
      .expect(200)
      .expect(({ body }) => expect(body.estado).toBe('COMPARANDO'));
    await worker().procesarSiguienteTrabajo();
    confirmarResultado = false;
    expect(await worker().procesarSiguienteTrabajo()).toMatchObject({
      estadoFinal: 'DESCARTADO',
    });
    await agente
      .get(ruta)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          estado: 'GENERANDO_PDF',
          puntajeMaximo: null,
          puntajeEstimado: null,
          informeDisponible: false,
        }),
      );
    expect(transcriptor.llamadas).toHaveLength(0);
    expect(confirmados).toHaveLength(0);
  });
});
