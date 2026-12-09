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
import { migration011InformesCuadernillo } from '../src/database/migrations/011_informes_cuadernillo.js';
import { runMigrations } from '../src/database/migrator.js';
import { SEED_EMAILS, SEED_IDS, seedDemoData } from '../src/database/seed.js';
import { IDENTITY_PROVIDER_PORT } from '../src/modules/auth/application/ports/identity-provider.port.js';
import { ReferenciaWorkerService } from '../src/modules/examenes/application/referencia-worker.service.js';
import { ExamenesSqliteRepository } from '../src/modules/examenes/infrastructure/examenes.sqlite.repository.js';
import { InformeStorageService } from '../src/modules/informes/application/informe-storage.service.js';
import {
  CompilacionInformeError,
  type GenerarInformePdfInput,
  INFORME_PDF_GENERATOR_PORT,
  type InformePdfGeneratorPort,
} from '../src/modules/informes/application/ports/informe-pdf-generator.port.js';
import { InformesModule } from '../src/modules/informes/informes.module.js';
import { confirmarInformeCuadernillo } from '../src/modules/informes/infrastructure/informes.sqlite.repository.js';
import { createOpenApiDocument } from '../src/openapi/openapi-document.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectStorageUnavailableError,
} from '../src/storage/object-storage.port.js';
import { StorageModule } from '../src/storage/storage.module.js';
import { ControlledIdentityProvider } from './doubles/controlled-identity-provider.js';
import { ControlledInformeCompiler } from './doubles/controlled-informe-compiler.js';
import { ControlledReferenciaSolver } from './doubles/controlled-referencia-solver.js';
import { InMemoryObjectStorage } from './doubles/in-memory-object-storage.js';
import {
  type OpenApiDocumentSpec,
  validateResponseAgainstOpenApi,
} from './helpers/openapi-validator.js';

const paraleloId = SEED_IDS.paralelos.calculoA;
const openApiPath =
  '/api/paralelos/{id}/examenes/{examenId}/cuadernillos/{cuadernilloId}/informe';
const candidato = JSON.parse(
  readFileSync(
    resolve(
      '../openspec/changes/corregir-cuadernillos-fase-1/contratos/openapi.candidato.json',
    ),
    'utf8',
  ),
) as OpenApiDocumentSpec;

function verificarRespuesta(response: Response, binaria = false): void {
  expect(
    validateResponseAgainstOpenApi({
      doc: candidato,
      routePath: openApiPath,
      method: 'get',
      statusCode: response.status,
      body: response.body,
      headers: response.headers,
      expectBody: binaria ? 'binary' : 'json',
      contentType: response.type,
    }),
  ).toEqual([]);
}

async function iniciarSesion(
  app: INestApplication,
  correo: string,
): Promise<ReturnType<typeof request.agent>> {
  const agent = request.agent(app.getHttpServer());
  const inicio = await agent.get('/api/auth/google').expect(302);
  const estado = new URL(String(inicio.headers['location'])).searchParams.get(
    'state',
  );
  expect(estado).toBeTruthy();
  await agent
    .get('/api/auth/google/callback')
    .query({ code: `test:${correo}`, state: estado })
    .expect(302);
  return agent;
}

describe('4.2 · Informe privado de cuadernillo', () => {
  let app: INestApplication | undefined;
  let db: Database.Database;
  let tempRoot: string;
  let storage: InMemoryObjectStorage;
  let compiler: ControlledInformeCompiler;
  let examenId: string;
  let cuadernilloId: string;
  let propietario: ReturnType<typeof request.agent>;
  let ajeno: ReturnType<typeof request.agent>;

  function ruta(examen = examenId, cuadernillo = cuadernilloId): string {
    return `/api/paralelos/${paraleloId}/examenes/${examen}/cuadernillos/${cuadernillo}/informe`;
  }

  function prepararDatos(connection: Database.Database): void {
    seedDemoData(connection);
    const ahora = new Date().toISOString();
    const elementoId = randomUUID();
    const inscripcionId = randomUUID();
    const enunciadoId = randomUUID();

    connection
      .prepare(
        `
      INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
      VALUES (?, ?, 'Integrales', 'integrales', ?)
    `,
      )
      .run(elementoId, paraleloId, ahora);
    connection
      .prepare(
        `
      INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en) VALUES (?, ?, ?, ?)
    `,
      )
      .run(
        inscripcionId,
        paraleloId,
        SEED_IDS.personas.estudianteSinAcceso,
        ahora,
      );
    connection
      .prepare(
        `
      INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en)
      VALUES (?, ?, 'application/pdf', 10, ?, 'CONFIRMADO', ?)
    `,
      )
      .run(enunciadoId, 'enunciado-sintetico.pdf', 'a'.repeat(64), ahora);
    connection
      .prepare(
        `
      INSERT INTO examen (
        id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo,
        estado_referencia, creado_en, actualizado_en
      ) VALUES (?, ?, ?, ?, 'Parcial', 100, 'LISTA', ?, ?)
    `,
      )
      .run(examenId, paraleloId, elementoId, enunciadoId, ahora, ahora);
    connection
      .prepare(
        `
      INSERT INTO cuadernillo (
        id, examen_id, inscripcion_id, version, huella_paginas, estado, creado_en, actualizado_en
      ) VALUES (?, ?, ?, 1, ?, 'GENERANDO_PDF', ?, ?)
    `,
      )
      .run(
        cuadernilloId,
        examenId,
        inscripcionId,
        'b'.repeat(64),
        ahora,
        ahora,
      );
  }

  function generarEntrada(): GenerarInformePdfInput {
    return {
      cuadernilloId,
      version: 1,
      paralelo: {
        materiaCodigo: 'MAT-101',
        materiaNombre: 'Matemáticas',
        semestrePeriodo: '2026-2',
        designacion: 'Paralelo 1',
      },
      examen: { titulo: 'Parcial', puntajeMaximo: 100 },
      estudiante: { nombre: 'Alumno de prueba', correo: 'alumno@ejemplo.edu' },
      referencia: [],
      transcripcion: [],
      observaciones: [],
      puntajeEstimado: null,
      incidencia: [],
    };
  }

  function confirmar(objetoId: string): boolean {
    return confirmarInformeCuadernillo(db, {
      cuadernilloId,
      objetoId,
      ahoraIso: new Date().toISOString(),
    });
  }

  async function guardar(
    objeto: Awaited<ReturnType<InformePdfGeneratorPort['generar']>>,
  ): Promise<string> {
    return app!
      .get(InformeStorageService)
      .guardarInformeTemporal(cuadernilloId, objeto);
  }

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'magnalia-informe-e2e-'));
    const databasePath = join(tempRoot, 'pruebas.sqlite');
    examenId = randomUUID();
    cuadernilloId = randomUUID();
    const preparacion = openSqliteDatabase(databasePath);
    try {
      runMigrations(preparacion);
      prepararDatos(preparacion);
      expect(
        runMigrations(preparacion, [migration011InformesCuadernillo]).applied,
      ).toEqual(['011']);
      expect(
        runMigrations(preparacion, [migration011InformesCuadernillo]).skipped,
      ).toEqual(['011']);
      expect(preparacion.pragma('foreign_key_check')).toEqual([]);
    } finally {
      preparacion.close();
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
    compiler = new ControlledInformeCompiler();
    const module = await Test.createTestingModule({
      imports: [AppConfigModule, DatabaseModule, StorageModule, InformesModule],
    })
      .overrideProvider(IDENTITY_PROVIDER_PORT)
      .useClass(ControlledIdentityProvider)
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(INFORME_PDF_GENERATOR_PORT)
      .useValue(compiler)
      .compile();

    app = module.createNestApplication({ logger: false });
    configureApplication(app);
    await app.init();
    db = app.get(DatabaseService).getConnection();
    propietario = await iniciarSesion(app, SEED_EMAILS.docenteUno);
    ajeno = await iniciarSesion(app, SEED_EMAILS.docenteDos);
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

  it('monta la operación del congelado 0.2.1 desde el controlador aislado', () => {
    const publicado = createOpenApiDocument(app!);
    const get = publicado.paths[openApiPath]?.get;
    expect(get).toBeDefined();
    expect(get).toEqual(candidato.paths?.[openApiPath]?.['get']);
    expect(publicado.components?.schemas?.['ErrorFase1']).toEqual(
      candidato.components?.schemas?.['ErrorFase1'],
    );
  });

  it('comprueba sesión, UUID y toda la ascendencia antes de dar el estado del informe', async () => {
    await request(app!.getHttpServer())
      .get(ruta())
      .expect(401)
      .expect(({ body }) => {
        expect(body).toMatchObject({ codigo: 'SESION_REQUERIDA' });
      });
    await propietario
      .get(ruta('formato-invalido'))
      .expect(400)
      .expect(({ body }) => {
        expect(body).toMatchObject({ codigo: 'SOLICITUD_INVALIDA' });
      });
    const rechazoAjeno = await ajeno.get(ruta()).expect(404);
    const rechazoAusente = await propietario
      .get(ruta(randomUUID()))
      .expect(404);
    const otroParalelo = await propietario
      .get(ruta().replace(paraleloId, SEED_IDS.paralelos.calculoB))
      .expect(404);
    expect(rechazoAjeno.body).toMatchObject({
      codigo: 'RECURSO_NO_ENCONTRADO',
    });
    expect(rechazoAjeno.body).toEqual(rechazoAusente.body);
    expect(rechazoAjeno.body).toEqual(otroParalelo.body);
    const pendiente = await propietario.get(ruta()).expect(409);
    expect(pendiente.body).toMatchObject({ codigo: 'INFORME_PENDIENTE' });
    verificarRespuesta(pendiente);
  });

  it.each([1, 2])('confirma y descarga los bytes con las cabeceras de la versión %i', async (version) => {
    db.prepare('UPDATE cuadernillo SET version = ? WHERE id = ?').run(
      version,
      cuadernilloId,
    );
    const salida = await app!
      .get<InformePdfGeneratorPort>(INFORME_PDF_GENERATOR_PORT)
      .generar({ ...generarEntrada(), version });
    const objetoId = await guardar(salida);
    expect(storage.size()).toBe(1);
    await propietario.get(ruta()).expect(409);

    runImmediateTransaction(db, () => {
      expect(confirmar(objetoId)).toBe(true);
      db.prepare(
        "UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1 WHERE id = ?",
      ).run(cuadernilloId);
    });
    expect(
      db
        .prepare(
          'SELECT estado, sha256, tamano_bytes FROM objeto_privado WHERE id = ?',
        )
        .get(objetoId),
    ).toEqual({
      estado: 'CONFIRMADO',
      sha256: salida.sha256,
      tamano_bytes: salida.tamanoBytes,
    });

    const respuesta = await propietario
      .get(ruta())
      .expect(200)
      .expect('Content-Type', 'application/pdf')
      .expect(
        'Content-Disposition',
        `attachment; filename="informe-cuadernillo-${cuadernilloId}-v${version}.pdf"`,
      )
      .expect('Cache-Control', 'no-store')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Content-Length', String(salida.tamanoBytes));
    expect(respuesta.body).toEqual(salida.pdfBytes);
    verificarRespuesta(respuesta, true);
    await ajeno.get(ruta()).expect(404);

    storage.failNextGet = true;
    const error = await propietario.get(ruta()).expect(503);
    expect(error.body).toMatchObject({ codigo: 'DEPENDENCIA_NO_DISPONIBLE' });
    verificarRespuesta(error);
  });

  it('reconcilia reservas de una transacción revertida y de un intento que perdió el lease', async () => {
    const salida = await compiler.generar(generarEntrada());
    const primero = await guardar(salida);
    const segundo = await guardar(salida);
    // El worker descarta este resultado al perder el lease antes de consolidar.
    const descartado = await guardar(salida);

    expect(() =>
      runImmediateTransaction(db, () => {
        expect(confirmar(primero)).toBe(true);
        throw new Error('falla simulada antes del cierre de la cola');
      }),
    ).toThrow('falla simulada');
    expect(
      db.prepare('SELECT estado FROM objeto_privado WHERE id = ?').get(primero),
    ).toEqual({ estado: 'PENDIENTE' });
    expect(
      db.prepare('SELECT objeto_id FROM informe_cuadernillo').all(),
    ).toEqual([]);
    await propietario.get(ruta()).expect(409);

    runImmediateTransaction(db, () => {
      expect(confirmar(segundo)).toBe(true);
      expect(confirmar(primero)).toBe(false);
      db.prepare(
        "UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1 WHERE id = ?",
      ).run(cuadernilloId);
    });
    expect(
      db.prepare('SELECT objeto_id FROM informe_cuadernillo').all(),
    ).toEqual([{ objeto_id: segundo }]);

    const config = app!.get<AppConfig>(APP_CONFIG_KEY);
    const reconciliador = new ReferenciaWorkerService(
      new ExamenesSqliteRepository(app!.get(DatabaseService)),
      storage,
      new ControlledReferenciaSolver(),
      config,
    );
    expect(await reconciliador.reconciliarObjetosPendientes()).toBe(0);
    expect(storage.size()).toBe(3);
    const intervalo = (config.pendingObjectReconcileAgeSeconds + 1) * 1000;
    const alVencer = Date.now() + intervalo;
    expect(
      await reconciliador.reconciliarObjetosPendientes(new Date(alVencer)),
    ).toBe(2);
    expect(storage.size()).toBe(1);
    expect(
      await reconciliador.reconciliarObjetosPendientes(
        new Date(alVencer + intervalo),
      ),
    ).toBe(2);
    expect(
      db
        .prepare(
          "SELECT id FROM objeto_privado WHERE estado = 'ELIMINADO' ORDER BY id",
        )
        .all(),
    ).toEqual([primero, descartado].sort().map((id) => ({ id })));
    await propietario.get(ruta()).expect(200);
  });

  it('conserva la reserva ante un PUT ambiguo y rechaza la confirmación tras su vencimiento', async () => {
    const salida = await compiler.generar(generarEntrada());
    storage.onAfterPut = () => {
      throw new ObjectStorageUnavailableError();
    };
    await expect(guardar(salida)).rejects.toThrow(
      ObjectStorageUnavailableError,
    );
    const objeto = db
      .prepare<[], { id: string; estado: string }>(
        "SELECT id, estado FROM objeto_privado WHERE clave_almacenamiento LIKE 'informes/%'",
      )
      .get();
    expect(objeto?.estado).toBe('PENDIENTE');
    expect(storage.size()).toBe(1);
    db.prepare(
      "UPDATE objeto_privado SET reserva_expira_en = '2000-01-01' WHERE id = ?",
    ).run(objeto?.id);
    expect(runImmediateTransaction(db, () => confirmar(objeto!.id))).toBe(
      false,
    );
    await propietario.get(ruta()).expect(409);
  });

  it('propaga el fallo de compilación sin crear objetos ni marcar el cuadernillo disponible', async () => {
    compiler.failNext = true;
    const port = app!.get<InformePdfGeneratorPort>(INFORME_PDF_GENERATOR_PORT);
    await expect(port.generar(generarEntrada())).rejects.toThrow(
      CompilacionInformeError,
    );
    expect(storage.size()).toBe(0);
    expect(
      db.prepare('SELECT objeto_id FROM informe_cuadernillo').all(),
    ).toEqual([]);
    await propietario.get(ruta()).expect(409);
  });
});
