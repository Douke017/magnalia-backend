import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type Database from 'better-sqlite3';
import type {
  CodigoIncidenciaProceso,
  EstadoCuadernillo,
  EstadoReferencia,
} from '../../../common/constants/app.constants.js';
import type { PaginaMimeType } from '../../../common/validation/file-magic.js';
import {
  DatabaseService,
  isSqliteBusyError,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import type {
  ConfirmarCuadernilloConTrabajoInput,
  ConfirmarCuadernilloConTrabajoResult,
  CuadernillosRepositoryPort,
  IdempotenciaCuadernilloHit,
  PaginaTrabajoCuadernillo,
  RegistrarObjetoPaginaInput,
  SolicitarReintentoCuadernilloResult,
  TrabajoCuadernilloReclamado,
  VincularDeduplicadoResult,
} from '../application/ports/cuadernillos-repository.port.js';
import {
  type CuadernilloDetalle,
  type CuadernilloResumen,
  DependenciaCuadernilloNoDisponibleError,
  type IncidenciaCuadernillo,
  type ObservacionFase1,
  type PaginaDescargaMetadata,
  type PaginaRecibida,
  type PasoTranscrito,
  TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO,
  TIPO_TRABAJO_PROCESAR_CUADERNILLO,
} from '../application/types/cuadernillos.types.js';
import { MENSAJE_REFERENCIA_FALLIDA_DEFINITIVA } from './despertar-cuadernillos.js';

interface CuadernilloRow {
  id: string;
  inscripcion_id: string;
  version: number;
  estado: EstadoCuadernillo;
  actualizado_en: string;
}

interface CuadernilloDetalleRow extends CuadernilloRow {
  puntaje_estimado: number | null;
  puntaje_maximo: number | null;
  transcripcion_json: string;
  observaciones_json: string;
  incidencia_codigo: CodigoIncidenciaProceso | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: number;
  informe_disponible: number;
  trabajo_intentos: number | null;
  trabajo_max_intentos: number | null;
}

interface TrabajoCandidatoRow {
  etapa?: TrabajoCuadernilloReclamado['etapa'];
  id: string;
  recurso_id: string;
  intentos: number;
  max_intentos: number;
}

const ESTADOS_EN_CURSO: ReadonlySet<EstadoCuadernillo> = new Set([
  'EN_COLA',
  'TRANSCRIBIENDO',
  'COMPARANDO',
  'GENERANDO_PDF',
]);

function addSecondsIso(baseIso: string, seconds: number): string {
  return new Date(Date.parse(baseIso) + seconds * 1000).toISOString();
}

function programarLimpiezaObjetosNoConfirmadosTx(
  db: Database.Database,
  objetoIds: readonly string[],
  ahoraIso: string,
): void {
  if (objetoIds.length === 0) {
    return;
  }
  const stmt = db.prepare(
    `UPDATE objeto_privado
     SET estado = 'PENDIENTE',
         reconciliacion_en = ?
     WHERE id = ? AND estado != 'CONFIRMADO'`,
  );
  for (const objetoId of objetoIds) {
    stmt.run(ahoraIso, objetoId);
  }
}

function mapResumen(row: CuadernilloRow): CuadernilloResumen {
  return {
    id: row.id,
    inscripcionId: row.inscripcion_id,
    version: row.version,
    estado: row.estado,
    actualizadoEn: row.actualizado_en,
  };
}

function mapDetalle(
  row: CuadernilloDetalleRow,
  paginas: readonly PaginaRecibida[],
): CuadernilloDetalle {
  const transcripcion = JSON.parse(
    row.transcripcion_json,
  ) as PasoTranscrito[];
  const observaciones = JSON.parse(
    row.observaciones_json,
  ) as ObservacionFase1[];

  const incidencia: IncidenciaCuadernillo[] = [];
  if (row.incidencia_codigo && row.incidencia_mensaje) {
    const withinLimit =
      row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
        ? row.trabajo_intentos < row.trabajo_max_intentos
        : row.incidencia_reintentable === 1;
    const reintentable =
      (row.estado === 'FALLIDO' || row.estado === 'REQUIERE_REVISION') &&
      row.incidencia_reintentable === 1 &&
      withinLimit;
    incidencia.push({
      codigo: row.incidencia_codigo,
      mensaje: row.incidencia_mensaje,
      reintentable,
    });
  }

  return {
    ...mapResumen(row),
    paginas,
    transcripcion,
    observaciones,
    puntajeEstimado: row.puntaje_estimado,
    puntajeMaximo: row.puntaje_maximo,
    incidencia,
    informeDisponible: row.estado === 'LISTO' && row.informe_disponible === 1,
  };
}

@Injectable()
export class CuadernillosSqliteRepository
  implements CuadernillosRepositoryPort
{
  constructor(private readonly databaseService: DatabaseService) {}

  esExamenDeDocente(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): boolean {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT 1
         FROM examen ex
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(examenId, paraleloId, docenteId);
    return row !== undefined;
  }

  inscripcionPerteneceAParalelo(
    docenteId: string,
    paraleloId: string,
    inscripcionId: string,
  ): boolean {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT 1
         FROM inscripcion ins
         INNER JOIN paralelo p ON p.id = ins.paralelo_id
         WHERE ins.id = ? AND ins.paralelo_id = ? AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(inscripcionId, paraleloId, docenteId);
    return row !== undefined;
  }

  listarCuadernillosPorExamen(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): CuadernilloResumen[] | null {
    const db = this.databaseService.getConnection();
    if (!this.esExamenDeDocente(docenteId, paraleloId, examenId)) {
      return null;
    }

    const rows = db
      .prepare(
        `SELECT
           c.id,
           c.inscripcion_id,
           c.version,
           c.estado,
           c.actualizado_en
         FROM cuadernillo c
         INNER JOIN examen ex ON ex.id = c.examen_id
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         WHERE c.examen_id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
         ORDER BY c.actualizado_en DESC, c.version DESC, c.id ASC`,
      )
      .all(examenId, paraleloId, docenteId) as CuadernilloRow[];

    return rows.map(mapResumen);
  }

  obtenerDetalleCuadernillo(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
  ): CuadernilloDetalle | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT
           c.id,
           c.inscripcion_id,
           c.version,
           c.estado,
           c.actualizado_en,
           c.puntaje_estimado,
           ex.puntaje_maximo,
           c.transcripcion_json,
           c.observaciones_json,
           c.incidencia_codigo,
           c.incidencia_mensaje,
           c.incidencia_reintentable,
           c.informe_disponible,
           tc.intentos AS trabajo_intentos,
           tc.max_intentos AS trabajo_max_intentos
         FROM cuadernillo c
         INNER JOIN examen ex ON ex.id = c.examen_id
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         LEFT JOIN trabajo_cola tc
           ON tc.recurso_id = c.id AND tc.tipo = ?
         WHERE c.id = ?
           AND c.examen_id = ?
           AND ex.paralelo_id = ?
           AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(
        TIPO_TRABAJO_PROCESAR_CUADERNILLO,
        cuadernilloId,
        examenId,
        paraleloId,
        docenteId,
      ) as CuadernilloDetalleRow | undefined;

    if (!row) {
      return null;
    }

    const paginasRows = db
      .prepare(
        `SELECT cp.numero, op.mime_type
         FROM cuadernillo_pagina cp
         INNER JOIN objeto_privado op ON op.id = cp.objeto_id
         WHERE cp.cuadernillo_id = ?
         ORDER BY cp.numero ASC`,
      )
      .all(cuadernilloId) as Array<{
      numero: number;
      mime_type: PaginaMimeType;
    }>;

    const paginas: PaginaRecibida[] = paginasRows.map((p) => ({
      numero: p.numero,
      tipo: p.mime_type,
    }));

    return mapDetalle(row, paginas);
  }

  obtenerMetadataPagina(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
    numero: number,
  ): PaginaDescargaMetadata | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT
           op.clave_almacenamiento,
           op.mime_type,
           op.tamano_bytes
         FROM cuadernillo_pagina cp
         INNER JOIN cuadernillo c ON c.id = cp.cuadernillo_id
         INNER JOIN examen ex ON ex.id = c.examen_id
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         INNER JOIN objeto_privado op ON op.id = cp.objeto_id
         WHERE c.id = ?
           AND c.examen_id = ?
           AND ex.paralelo_id = ?
           AND p.docente_id = ?
           AND cp.numero = ?
           AND op.estado = 'CONFIRMADO'
         LIMIT 1`,
      )
      .get(cuadernilloId, examenId, paraleloId, docenteId, numero) as
      | {
          clave_almacenamiento: string;
          mime_type: PaginaMimeType;
          tamano_bytes: number;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      claveAlmacenamiento: row.clave_almacenamiento,
      mimeType: row.mime_type,
      tamanoBytes: row.tamano_bytes,
    };
  }

  buscarIdempotenciaCuadernillo(
    docenteId: string,
    idempotencyKey: string,
  ): IdempotenciaCuadernilloHit | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT
           ci.huella_solicitud,
           c.id,
           c.inscripcion_id,
           c.version,
           c.estado,
           c.actualizado_en
         FROM clave_idempotencia ci
         INNER JOIN cuadernillo c ON c.id = ci.recurso_id
         WHERE ci.docente_id = ?
           AND ci.tipo_operacion = ?
           AND ci.clave = ?
         LIMIT 1`,
      )
      .get(docenteId, TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO, idempotencyKey) as
      | (CuadernilloRow & { huella_solicitud: string })
      | undefined;

    if (!row) {
      return null;
    }

    return {
      huellaSolicitud: row.huella_solicitud,
      cuadernillo: mapResumen(row),
    };
  }

  vincularIdempotenciaADeduplicado(input: {
    readonly docenteId: string;
    readonly paraleloId: string;
    readonly examenId: string;
    readonly inscripcionId: string;
    readonly idempotencyKey: string;
    readonly huellaSolicitud: string;
    readonly huellaPaginas: string;
    readonly ahoraIso: string;
  }): VincularDeduplicadoResult {
    const db = this.databaseService.getConnection();
    try {
      return runImmediateTransaction(db, (): VincularDeduplicadoResult => {
        const examOk = db
          .prepare(
            `SELECT 1
             FROM examen ex
             INNER JOIN paralelo p ON p.id = ex.paralelo_id
             WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
             LIMIT 1`,
          )
          .get(input.examenId, input.paraleloId, input.docenteId);
        if (!examOk) {
          return { resultado: 'NO_ENCONTRADO' };
        }

        const existingKey = db
          .prepare(
            `SELECT
               ci.huella_solicitud,
               c.id,
               c.inscripcion_id,
               c.version,
               c.estado,
               c.actualizado_en
             FROM clave_idempotencia ci
             INNER JOIN cuadernillo c ON c.id = ci.recurso_id
             WHERE ci.docente_id = ?
               AND ci.tipo_operacion = ?
               AND ci.clave = ?
             LIMIT 1`,
          )
          .get(
            input.docenteId,
            TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO,
            input.idempotencyKey,
          ) as (CuadernilloRow & { huella_solicitud: string }) | undefined;

        if (existingKey) {
          if (existingKey.huella_solicitud === input.huellaSolicitud) {
            return {
              resultado: 'REPLAY',
              cuadernillo: mapResumen(existingKey),
            };
          }
          return { resultado: 'CLAVE_REUTILIZADA' };
        }

        const inscripcionOk = db
          .prepare(
            'SELECT 1 FROM inscripcion WHERE id = ? AND paralelo_id = ? LIMIT 1',
          )
          .get(input.inscripcionId, input.paraleloId);
        if (!inscripcionOk) {
          return { resultado: 'NO_ENCONTRADO' };
        }

        const duplicate = db
          .prepare(
            `SELECT id, inscripcion_id, version, estado, actualizado_en
             FROM cuadernillo
             WHERE examen_id = ? AND inscripcion_id = ? AND huella_paginas = ?
             LIMIT 1`,
          )
          .get(
            input.examenId,
            input.inscripcionId,
            input.huellaPaginas,
          ) as CuadernilloRow | undefined;

        if (!duplicate) {
          return { resultado: 'SIN_COINCIDENCIA' };
        }

        db.prepare(
          `INSERT INTO clave_idempotencia (
             docente_id,
             tipo_operacion,
             clave,
             huella_solicitud,
             recurso_id,
             creado_en
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          input.docenteId,
          TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO,
          input.idempotencyKey,
          input.huellaSolicitud,
          duplicate.id,
          input.ahoraIso,
        );

        return {
          resultado: 'DEDUPLICADO',
          cuadernillo: mapResumen(duplicate),
        };
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  registrarObjetosPendientes(
    objetos: readonly RegistrarObjetoPaginaInput[],
  ): void {
    const db = this.databaseService.getConnection();
    try {
      runImmediateTransaction(db, () => {
        const stmt = db.prepare(
          `INSERT INTO objeto_privado (
             id,
             clave_almacenamiento,
             mime_type,
             tamano_bytes,
             sha256,
             estado,
             creado_en,
             confirmado_en,
             reconciliacion_en,
             reserva_expira_en
           ) VALUES (?, ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL, ?)`,
        );
        for (const item of objetos) {
          stmt.run(
            item.id,
            item.claveAlmacenamiento,
            item.mimeType,
            item.tamanoBytes,
            item.sha256,
            item.creadoEn,
            item.reservaExpiraEn,
          );
        }
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  programarLimpiezaObjetosNoConfirmados(
    objetoIds: readonly string[],
    ahoraIso: string,
  ): void {
    const db = this.databaseService.getConnection();
    try {
      runImmediateTransaction(db, () => {
        programarLimpiezaObjetosNoConfirmadosTx(db, objetoIds, ahoraIso);
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  confirmarCuadernilloConTrabajo(
    input: ConfirmarCuadernilloConTrabajoInput,
  ): ConfirmarCuadernilloConTrabajoResult {
    const db = this.databaseService.getConnection();
    const objetoIds = input.paginas.map((p) => p.objetoId);

    try {
      return runImmediateTransaction(
        db,
        (): ConfirmarCuadernilloConTrabajoResult => {
          const examOk = db
            .prepare(
              `SELECT 1
               FROM examen ex
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
               LIMIT 1`,
            )
            .get(input.examenId, input.paraleloId, input.docenteId);
          if (!examOk) {
            programarLimpiezaObjetosNoConfirmadosTx(
              db,
              objetoIds,
              input.ahoraIso,
            );
            return { resultado: 'NO_ENCONTRADO' };
          }

          const existingKey = db
            .prepare(
              `SELECT
                 ci.huella_solicitud,
                 c.id,
                 c.inscripcion_id,
                 c.version,
                 c.estado,
                 c.actualizado_en
               FROM clave_idempotencia ci
               INNER JOIN cuadernillo c ON c.id = ci.recurso_id
               WHERE ci.docente_id = ?
                 AND ci.tipo_operacion = ?
                 AND ci.clave = ?
               LIMIT 1`,
            )
            .get(
              input.docenteId,
              TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO,
              input.idempotencyKey,
            ) as (CuadernilloRow & { huella_solicitud: string }) | undefined;

          if (existingKey) {
            programarLimpiezaObjetosNoConfirmadosTx(
              db,
              objetoIds,
              input.ahoraIso,
            );
            if (existingKey.huella_solicitud === input.huellaSolicitud) {
              return {
                resultado: 'REPLAY',
                cuadernillo: mapResumen(existingKey),
              };
            }
            return { resultado: 'CLAVE_REUTILIZADA' };
          }

          const inscripcionOk = db
            .prepare(
              'SELECT 1 FROM inscripcion WHERE id = ? AND paralelo_id = ? LIMIT 1',
            )
            .get(input.inscripcionId, input.paraleloId);
          if (!inscripcionOk) {
            programarLimpiezaObjetosNoConfirmadosTx(
              db,
              objetoIds,
              input.ahoraIso,
            );
            return { resultado: 'NO_ENCONTRADO' };
          }

          const duplicate = db
            .prepare(
              `SELECT id, inscripcion_id, version, estado, actualizado_en
               FROM cuadernillo
               WHERE examen_id = ? AND inscripcion_id = ? AND huella_paginas = ?
               LIMIT 1`,
            )
            .get(
              input.examenId,
              input.inscripcionId,
              input.huellaPaginas,
            ) as CuadernilloRow | undefined;

          if (duplicate) {
            db.prepare(
              `INSERT INTO clave_idempotencia (
                 docente_id,
                 tipo_operacion,
                 clave,
                 huella_solicitud,
                 recurso_id,
                 creado_en
               ) VALUES (?, ?, ?, ?, ?, ?)`,
            ).run(
              input.docenteId,
              TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO,
              input.idempotencyKey,
              input.huellaSolicitud,
              duplicate.id,
              input.ahoraIso,
            );
            programarLimpiezaObjetosNoConfirmadosTx(
              db,
              objetoIds,
              input.ahoraIso,
            );
            return {
              resultado: 'DEDUPLICADO',
              cuadernillo: mapResumen(duplicate),
            };
          }

          const placeholders = objetoIds.map(() => '?').join(', ');
          const eligibleRow = db
            .prepare(
              `SELECT COUNT(*) AS total
               FROM objeto_privado
               WHERE id IN (${placeholders})
                 AND estado = 'PENDIENTE'
                 AND reconciliacion_en IS NULL
                 AND (reserva_expira_en IS NULL OR reserva_expira_en > ?)`,
            )
            .get(...objetoIds, input.ahoraIso) as { total: number };

          if (eligibleRow.total !== objetoIds.length) {
            programarLimpiezaObjetosNoConfirmadosTx(
              db,
              objetoIds,
              input.ahoraIso,
            );
            return { resultado: 'OBJETO_EXPIRADO' };
          }

          const confirmObjStmt = db.prepare(
            `UPDATE objeto_privado
             SET estado = 'CONFIRMADO', confirmado_en = ?
             WHERE id = ?
               AND estado = 'PENDIENTE'
               AND reconciliacion_en IS NULL
               AND (reserva_expira_en IS NULL OR reserva_expira_en > ?)`,
          );
          for (const objetoId of objetoIds) {
            const res = confirmObjStmt.run(
              input.ahoraIso,
              objetoId,
              input.ahoraIso,
            );
            if (res.changes !== 1) {
              throw new Error(
                'Invariante violada: objeto no confirmable dentro de transaccion inmediata.',
              );
            }
          }

          const versionRow = db
            .prepare(
              `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
               FROM cuadernillo
               WHERE examen_id = ? AND inscripcion_id = ?`,
            )
            .get(input.examenId, input.inscripcionId) as {
            next_version: number;
          };
          const version = versionRow.next_version;

          db.prepare(
            `INSERT INTO cuadernillo (
               id,
               examen_id,
               inscripcion_id,
               version,
               huella_paginas,
               estado,
               puntaje_estimado,
               transcripcion_json,
               observaciones_json,
               incidencia_codigo,
               incidencia_mensaje,
               incidencia_reintentable,
               informe_disponible,
               creado_en,
               actualizado_en
             ) VALUES (?, ?, ?, ?, ?, 'EN_COLA', NULL, '[]', '[]', NULL, NULL, 0, 0, ?, ?)`,
          ).run(
            input.cuadernilloId,
            input.examenId,
            input.inscripcionId,
            version,
            input.huellaPaginas,
            input.ahoraIso,
            input.ahoraIso,
          );

          const insertPaginaStmt = db.prepare(
            `INSERT INTO cuadernillo_pagina (
               id,
               cuadernillo_id,
               numero,
               objeto_id,
               creado_en
             ) VALUES (?, ?, ?, ?, ?)`,
          );
          for (const pagina of input.paginas) {
            insertPaginaStmt.run(
              pagina.id,
              input.cuadernilloId,
              pagina.numero,
              pagina.objetoId,
              input.ahoraIso,
            );
          }

          db.prepare(
            `INSERT INTO clave_idempotencia (
               docente_id,
               tipo_operacion,
               clave,
               huella_solicitud,
               recurso_id,
               creado_en
             ) VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(
            input.docenteId,
            TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO,
            input.idempotencyKey,
            input.huellaSolicitud,
            input.cuadernilloId,
            input.ahoraIso,
          );

          db.prepare(
            `INSERT INTO trabajo_cola (
               id,
               tipo,
               recurso_id,
               estado,
               intentos,
               max_intentos,
               lease_token,
               lease_expira_en,
               disponible_en,
               ultimo_error_codigo,
               creado_en,
               actualizado_en
             ) VALUES (?, ?, ?, 'EN_COLA', 0, ?, NULL, NULL, ?, NULL, ?, ?)`,
          ).run(
            input.trabajoId,
            TIPO_TRABAJO_PROCESAR_CUADERNILLO,
            input.cuadernilloId,
            input.maxIntentos,
            input.ahoraIso,
            input.ahoraIso,
            input.ahoraIso,
          );

          return {
            resultado: 'CREADO',
            cuadernillo: {
              id: input.cuadernilloId,
              inscripcionId: input.inscripcionId,
              version,
              estado: 'EN_COLA',
              actualizadoEn: input.ahoraIso,
            },
          };
        },
      );
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  solicitarReintentoCuadernillo(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
    ahoraIso: string,
  ): SolicitarReintentoCuadernilloResult {
    const db = this.databaseService.getConnection();
    try {
      return runImmediateTransaction(
        db,
        (): SolicitarReintentoCuadernilloResult => {
          const row = db
            .prepare(
              `SELECT
                 c.id,
                 c.inscripcion_id,
                 c.version,
                 c.estado,
                 c.actualizado_en,
                 c.incidencia_reintentable,
                 tc.id AS trabajo_id,
                 tc.intentos AS trabajo_intentos,
                 tc.max_intentos AS trabajo_max_intentos,
                 tc.ultimo_error_codigo AS trabajo_ultimo_error
               FROM cuadernillo c
               INNER JOIN examen ex ON ex.id = c.examen_id
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               LEFT JOIN trabajo_cola tc
                 ON tc.recurso_id = c.id AND tc.tipo = ?
               WHERE c.id = ?
                 AND c.examen_id = ?
                 AND ex.paralelo_id = ?
                 AND p.docente_id = ?
               LIMIT 1`,
            )
            .get(
              TIPO_TRABAJO_PROCESAR_CUADERNILLO,
              cuadernilloId,
              examenId,
              paraleloId,
              docenteId,
            ) as
            | (CuadernilloRow & {
                incidencia_reintentable: number;
                trabajo_id: string | null;
                trabajo_intentos: number | null;
                trabajo_max_intentos: number | null;
                trabajo_ultimo_error: CodigoIncidenciaProceso | null;
              })
            | undefined;

          if (!row) {
            return { resultado: 'NO_ENCONTRADO' };
          }

          if (ESTADOS_EN_CURSO.has(row.estado)) {
            return {
              resultado: 'ACEPTADO',
              cuadernillo: mapResumen(row),
            };
          }

          const canRetry =
            (row.estado === 'FALLIDO' || row.estado === 'REQUIERE_REVISION') &&
            row.incidencia_reintentable === 1 &&
            row.trabajo_id !== null &&
            row.trabajo_intentos !== null &&
            row.trabajo_max_intentos !== null &&
            row.trabajo_intentos < row.trabajo_max_intentos;

          if (!canRetry) {
            return { resultado: 'REINTENTO_NO_DISPONIBLE' };
          }

          db.prepare(
            `UPDATE trabajo_cola
             SET estado = 'EN_COLA',
                 lease_token = NULL,
                 lease_expira_en = NULL,
                 disponible_en = ?,
                 actualizado_en = ?
             WHERE id = ? AND estado IN ('FALLIDO', 'REQUIERE_REVISION')`,
          ).run(ahoraIso, ahoraIso, row.trabajo_id);

          const estado = row.trabajo_ultimo_error === 'COMPILACION_FALLIDA' ? 'GENERANDO_PDF' : 'EN_COLA';
          db.prepare(
            `UPDATE cuadernillo
             SET estado = ?,
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = 0,
                 actualizado_en = ?
             WHERE id = ?`,
          ).run(estado, ahoraIso, cuadernilloId);

          return {
            resultado: 'ACEPTADO',
            cuadernillo: {
              id: row.id,
              inscripcionId: row.inscripcion_id,
              version: row.version,
              estado,
              actualizadoEn: ahoraIso,
            },
          };
        },
      );
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  reclamarSiguienteTrabajoCuadernillo(
    ahoraIso: string,
    leaseSeconds: number,
    continuarPipeline = false,
  ): TrabajoCuadernilloReclamado | null {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): TrabajoCuadernilloReclamado | null => {
      const exhaustedJobs = db
        .prepare(
          `SELECT id, recurso_id
           FROM trabajo_cola
           WHERE tipo = ?
             AND estado = 'PROCESANDO'
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en <= ?
             AND intentos >= max_intentos`,
        )
        .all(TIPO_TRABAJO_PROCESAR_CUADERNILLO, ahoraIso) as Array<{
        id: string;
        recurso_id: string;
      }>;

      if (exhaustedJobs.length > 0) {
        const failExhaustedJobStmt = db.prepare(
          `UPDATE trabajo_cola
           SET estado = 'FALLIDO',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = 'DEPENDENCIA_TEMPORAL',
               actualizado_en = ?
           WHERE id = ?
             AND tipo = ?
             AND estado = 'PROCESANDO'
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en <= ?
             AND intentos >= max_intentos`,
        );
        const failExhaustedBookletStmt = db.prepare(
          `UPDATE cuadernillo
           SET estado = 'FALLIDO',
               incidencia_codigo = 'DEPENDENCIA_TEMPORAL',
               incidencia_mensaje = 'Se agoto el limite de intentos tras vencer la reserva de procesamiento.',
               incidencia_reintentable = 0,
               actualizado_en = ?
           WHERE id = ? AND estado != 'LISTO'`,
        );

        for (const exhausted of exhaustedJobs) {
          const closed = failExhaustedJobStmt.run(
            ahoraIso,
            exhausted.id,
            TIPO_TRABAJO_PROCESAR_CUADERNILLO,
            ahoraIso,
          );
          if (closed.changes === 1) {
            failExhaustedBookletStmt.run(ahoraIso, exhausted.recurso_id);
          }
        }
      }

      const candidate = db
        .prepare(
          `SELECT id, recurso_id, intentos, max_intentos
             ${continuarPipeline ? ", COALESCE(etapa_cuadernillo, 'TRANSCRIBIENDO') AS etapa" : ''}
           FROM trabajo_cola
           WHERE tipo = ?
             AND intentos < max_intentos
             AND (
               (estado = 'EN_COLA' AND disponible_en <= ?)
               OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
             )
           ORDER BY creado_en ASC
           LIMIT 1`,
        )
        .get(TIPO_TRABAJO_PROCESAR_CUADERNILLO, ahoraIso, ahoraIso) as
        | TrabajoCandidatoRow
        | undefined;

      if (!candidate) {
        return null;
      }

      const leaseToken = randomUUID();
      const leaseExpiraEn = addSecondsIso(ahoraIso, leaseSeconds);
      const nextIntentos = candidate.intentos + 1;

      const updated = db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'PROCESANDO',
               ${continuarPipeline ? "etapa_cuadernillo = COALESCE(etapa_cuadernillo, 'TRANSCRIBIENDO')," : ''}
               intentos = ?,
               lease_token = ?,
               lease_expira_en = ?,
               actualizado_en = ?
           WHERE id = ?
             AND intentos < max_intentos
             AND (
               (estado = 'EN_COLA' AND disponible_en <= ?)
               OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
             )`,
        )
        .run(
          nextIntentos,
          leaseToken,
          leaseExpiraEn,
          ahoraIso,
          candidate.id,
          ahoraIso,
          ahoraIso,
        );

      if (updated.changes !== 1) {
        return null;
      }

      const etapa = candidate.etapa ?? 'TRANSCRIBIENDO';
      db.prepare(
        `UPDATE cuadernillo
         SET estado = ?,
             incidencia_codigo = NULL,
             incidencia_mensaje = NULL,
             incidencia_reintentable = 0,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(etapa, ahoraIso, candidate.recurso_id);

      const cuadernilloRow = db
        .prepare(
          `SELECT id, examen_id, version
           FROM cuadernillo
           WHERE id = ?
           LIMIT 1`,
        )
        .get(candidate.recurso_id) as
        | { id: string; examen_id: string; version: number }
        | undefined;

      if (!cuadernilloRow) {
        return null;
      }

      const paginasRows = db
        .prepare(
          `SELECT
             cp.numero,
             op.mime_type,
             op.clave_almacenamiento
           FROM cuadernillo_pagina cp
           INNER JOIN objeto_privado op ON op.id = cp.objeto_id
           WHERE cp.cuadernillo_id = ?
           ORDER BY cp.numero ASC`,
        )
        .all(cuadernilloRow.id) as Array<{
        numero: number;
        mime_type: PaginaMimeType;
        clave_almacenamiento: string;
      }>;

      const paginas: PaginaTrabajoCuadernillo[] = paginasRows.map((p) => ({
        numero: p.numero,
        mimeType: p.mime_type,
        claveAlmacenamiento: p.clave_almacenamiento,
      }));

      return {
        trabajoId: candidate.id,
        cuadernilloId: cuadernilloRow.id,
        examenId: cuadernilloRow.examen_id,
        version: cuadernilloRow.version,
        intentos: nextIntentos,
        maxIntentos: candidate.max_intentos,
        leaseToken,
        etapa,
        paginas,
      };
    });
  }

  renovarLeaseTrabajoCuadernillo(
    trabajoId: string,
    leaseToken: string,
    leaseSeconds: number,
    ahoraIso: string,
  ): boolean {
    const db = this.databaseService.getConnection();
    const leaseExpiraEn = addSecondsIso(ahoraIso, leaseSeconds);
    const result = db
      .prepare(
        `UPDATE trabajo_cola
         SET lease_expira_en = ?, actualizado_en = ?
         WHERE id = ?
           AND tipo = ?
           AND estado = 'PROCESANDO'
           AND lease_token = ?
           AND lease_expira_en IS NOT NULL
           AND lease_expira_en > ?`,
      )
      .run(
        leaseExpiraEn,
        ahoraIso,
        trabajoId,
        TIPO_TRABAJO_PROCESAR_CUADERNILLO,
        leaseToken,
        ahoraIso,
      );
    return result.changes === 1;
  }

  consolidarTranscripcionCuadernillo(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly cuadernilloId: string;
    readonly examenId: string;
    readonly transcripcion: readonly PasoTranscrito[];
    readonly continuarPipeline?: boolean;
    readonly ahoraIso: string;
  }): boolean {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): boolean => {
      const examenRow = db
        .prepare(
          'SELECT estado_referencia, incidencia_reintentable FROM examen WHERE id = ? LIMIT 1',
        )
        .get(input.examenId) as
        | { estado_referencia: EstadoReferencia; incidencia_reintentable: number }
        | undefined;

      const estadoReferencia = examenRow?.estado_referencia ?? 'EN_COLA';
      const falloDefinitivo =
        examenRow?.estado_referencia === 'FALLIDA' &&
        examenRow.incidencia_reintentable === 0;

      let nextEstado: EstadoCuadernillo = 'ESPERA_REFERENCIA';
      let incidenciaCodigo: CodigoIncidenciaProceso | null = null;
      let incidenciaMensaje: string | null = null;

      if (estadoReferencia === 'LISTA') {
        nextEstado = 'COMPARANDO';
      } else if (estadoReferencia === 'REQUIERE_REVISION' || falloDefinitivo) {
        nextEstado = 'REQUIERE_REVISION';
        incidenciaCodigo = 'REFERENCIA_INCOMPLETA';
        incidenciaMensaje = falloDefinitivo
          ? MENSAJE_REFERENCIA_FALLIDA_DEFINITIVA
          : 'La solucion de referencia del examen requiere revision docente.';
      }

      const estadoTrabajo = input.continuarPipeline && nextEstado === 'COMPARANDO' ? 'EN_COLA' :
        input.continuarPipeline && nextEstado === 'REQUIERE_REVISION' ? 'REQUIERE_REVISION' : 'COMPLETADO';
      const updatedJob = db.prepare(`
        UPDATE trabajo_cola SET estado = ?, lease_token = NULL, lease_expira_en = NULL,
          ultimo_error_codigo = ?, disponible_en = ?, actualizado_en = ?
          ${input.continuarPipeline ? ", etapa_cuadernillo = 'COMPARANDO', intentos = 0" : ''}
        WHERE id = ? AND recurso_id = ? AND tipo = ? AND estado = 'PROCESANDO'
          AND lease_token = ? AND lease_expira_en > ?
      `).run(estadoTrabajo, incidenciaCodigo, input.ahoraIso, input.ahoraIso,
        input.trabajoId, input.cuadernilloId, TIPO_TRABAJO_PROCESAR_CUADERNILLO, input.leaseToken, input.ahoraIso);
      if (updatedJob.changes !== 1) return false;

      db.prepare(
        `UPDATE cuadernillo
         SET estado = ?,
             transcripcion_json = ?,
             incidencia_codigo = ?,
             incidencia_mensaje = ?,
             incidencia_reintentable = 0,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(
        nextEstado,
        JSON.stringify(input.transcripcion),
        incidenciaCodigo,
        incidenciaMensaje,
        input.ahoraIso,
        input.cuadernilloId,
      );

      return true;
    });
  }

  marcarTrabajoCuadernilloRequiereRevision(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly cuadernilloId: string;
    readonly codigo: CodigoIncidenciaProceso;
    readonly mensaje: string;
    readonly reintentable: boolean;
    readonly transcripcion?: readonly PasoTranscrito[];
    readonly observaciones?: readonly ObservacionFase1[];
    readonly ahoraIso: string;
  }): boolean {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): boolean => {
      const updatedJob = db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'REQUIERE_REVISION',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = ?,
               actualizado_en = ?
           WHERE id = ?
             AND tipo = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(
          input.codigo,
          input.ahoraIso,
          input.trabajoId,
          TIPO_TRABAJO_PROCESAR_CUADERNILLO,
          input.leaseToken,
          input.ahoraIso,
        );

      if (updatedJob.changes !== 1) {
        return false;
      }

      db.prepare(
        `UPDATE cuadernillo
         SET estado = 'REQUIERE_REVISION',
             transcripcion_json = COALESCE(?, transcripcion_json),
             observaciones_json = COALESCE(?, observaciones_json),
             incidencia_codigo = ?,
             incidencia_mensaje = ?,
             incidencia_reintentable = ?,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(
        input.transcripcion !== undefined
          ? JSON.stringify(input.transcripcion)
          : null,
        input.observaciones !== undefined
          ? JSON.stringify(input.observaciones)
          : null,
        input.codigo,
        input.mensaje,
        input.reintentable ? 1 : 0,
        input.ahoraIso,
        input.cuadernilloId,
      );

      return true;
    });
  }

  marcarTrabajoCuadernilloFallido(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly cuadernilloId: string;
    readonly codigo: CodigoIncidenciaProceso;
    readonly mensaje: string;
    readonly intentos: number;
    readonly maxIntentos: number;
    readonly ahoraIso: string;
  }): boolean {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): boolean => {
      const updatedJob = db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'FALLIDO',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = ?,
               actualizado_en = ?
           WHERE id = ?
             AND tipo = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(
          input.codigo,
          input.ahoraIso,
          input.trabajoId,
          TIPO_TRABAJO_PROCESAR_CUADERNILLO,
          input.leaseToken,
          input.ahoraIso,
        );

      if (updatedJob.changes !== 1) {
        return false;
      }

      const reintentable = input.intentos < input.maxIntentos ? 1 : 0;
      db.prepare(
        `UPDATE cuadernillo
         SET estado = 'FALLIDO',
             incidencia_codigo = ?,
             incidencia_mensaje = ?,
             incidencia_reintentable = ?,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(
        input.codigo,
        input.mensaje,
        reintentable,
        input.ahoraIso,
        input.cuadernilloId,
      );

      return true;
    });
  }
}
