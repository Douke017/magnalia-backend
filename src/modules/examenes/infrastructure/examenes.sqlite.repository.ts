import { randomUUID } from 'node:crypto';
import { despertarCuadernillosPorReferencia } from '../../cuadernillos/infrastructure/despertar-cuadernillos.js';
import { Injectable } from '@nestjs/common';
import type Database from 'better-sqlite3';
import type {
  CodigoIncidenciaProceso,
  EstadoReferencia,
} from '../../../common/constants/app.constants.js';
import type { EnunciadoMimeType } from '../../../common/validation/file-magic.js';
import {
  DatabaseService,
  isSqliteBusyError,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import type {
  ConfirmarExamenConTrabajoInput,
  ConfirmarExamenConTrabajoResult,
  ExamenesRepositoryPort,
  IdempotenciaExamenHit,
  ObjetoPendienteReconciliable,
  RegistrarObjetoPendienteInput,
  SolicitarReintentoResult,
  TrabajoReferenciaReclamado,
} from '../application/ports/examenes-repository.port.js';
import {
  DependenciaExamenNoDisponibleError,
  type EjercicioReferencia,
  type EnunciadoDescargaMetadata,
  type ExamenDetalle,
  type ExamenResumen,
  type IncidenciaProceso,
  TIPO_OPERACION_IDEMPOTENCIA_EXAMEN,
  TIPO_TRABAJO_REFERENCIA_EXAMEN,
} from '../application/types/examenes.types.js';

interface ExamenRow {
  id: string;
  elemento_id: string;
  titulo: string;
  puntaje_maximo: number | null;
  estado_referencia: EstadoReferencia;
  incidencia_codigo: CodigoIncidenciaProceso | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: number;
  actualizado_en: string;
}

interface ExamenDetalleRow extends ExamenRow {
  referencia_version: string | null;
  ejercicios_json: string | null;
  trabajo_intentos: number | null;
  trabajo_max_intentos: number | null;
}

interface TrabajoCandidatoRow {
  id: string;
  recurso_id: string;
  estado: string;
  intentos: number;
  max_intentos: number;
}

function addSecondsIso(baseIso: string, seconds: number): string {
  return new Date(Date.parse(baseIso) + seconds * 1000).toISOString();
}

function programarLimpiezaObjetoNoConfirmadoTx(
  db: Database.Database,
  objetoId: string,
  ahoraIso: string,
): void {
  db.prepare(
    `UPDATE objeto_privado
     SET estado = 'PENDIENTE',
         reconciliacion_en = ?
     WHERE id = ? AND estado != 'CONFIRMADO'`,
  ).run(ahoraIso, objetoId);
}

function mapResumen(row: ExamenRow): ExamenResumen {
  return {
    id: row.id,
    elementoId: row.elemento_id,
    titulo: row.titulo,
    puntajeMaximo: row.puntaje_maximo,
    estadoReferencia: row.estado_referencia,
    actualizadoEn: row.actualizado_en,
  };
}

function mapDetalle(row: ExamenDetalleRow): ExamenDetalle {
  let referencia: EjercicioReferencia[] = [];
  if (row.estado_referencia === 'LISTA' && row.ejercicios_json) {
    referencia = JSON.parse(row.ejercicios_json) as EjercicioReferencia[];
  }

  const incidencia: IncidenciaProceso[] = [];
  if (row.incidencia_codigo && row.incidencia_mensaje) {
    const withinLimit =
      row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
        ? row.trabajo_intentos < row.trabajo_max_intentos
        : row.incidencia_reintentable === 1;
    const reintentable =
      row.estado_referencia === 'FALLIDA' &&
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
    referenciaVersion:
      row.estado_referencia === 'LISTA' ? row.referencia_version : null,
    referencia,
    incidencia,
  };
}

@Injectable()
export class ExamenesSqliteRepository implements ExamenesRepositoryPort {
  constructor(private readonly databaseService: DatabaseService) {}

  esTitularDeParalelo(docenteId: string, paraleloId: string): boolean {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        'SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1',
      )
      .get(paraleloId, docenteId);
    return row !== undefined;
  }

  elementoPerteneceAParalelo(
    docenteId: string,
    paraleloId: string,
    elementoId: string,
  ): boolean {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT 1
         FROM elemento_competencia e
         INNER JOIN paralelo p ON p.id = e.paralelo_id
         WHERE e.id = ? AND e.paralelo_id = ? AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(elementoId, paraleloId, docenteId);
    return row !== undefined;
  }

  listarExamenesPorParalelo(
    docenteId: string,
    paraleloId: string,
  ): ExamenResumen[] | null {
    const db = this.databaseService.getConnection();
    const isOwner = db
      .prepare(
        'SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1',
      )
      .get(paraleloId, docenteId);
    if (!isOwner) {
      return null;
    }

    const rows = db
      .prepare(
        `SELECT
           id,
           elemento_id,
           titulo,
           puntaje_maximo,
           estado_referencia,
           incidencia_codigo,
           incidencia_mensaje,
           incidencia_reintentable,
           actualizado_en
         FROM examen
         WHERE paralelo_id = ?
         ORDER BY actualizado_en DESC, id ASC`,
      )
      .all(paraleloId) as ExamenRow[];

    return rows.map(mapResumen);
  }

  obtenerDetalleExamen(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): ExamenDetalle | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT
           ex.id,
           ex.elemento_id,
           ex.titulo,
           ex.puntaje_maximo,
           ex.estado_referencia,
           ex.incidencia_codigo,
           ex.incidencia_mensaje,
           ex.incidencia_reintentable,
           ex.actualizado_en,
           ref.id AS referencia_version,
           ref.ejercicios_json,
           tc.intentos AS trabajo_intentos,
           tc.max_intentos AS trabajo_max_intentos
         FROM examen ex
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         LEFT JOIN referencia_examen ref ON ref.examen_id = ex.id
         LEFT JOIN trabajo_cola tc
           ON tc.recurso_id = ex.id AND tc.tipo = ?
         WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(
        TIPO_TRABAJO_REFERENCIA_EXAMEN,
        examenId,
        paraleloId,
        docenteId,
      ) as ExamenDetalleRow | undefined;

    if (!row) {
      return null;
    }
    return mapDetalle(row);
  }

  obtenerMetadataEnunciado(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): EnunciadoDescargaMetadata | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT
           ex.id AS examen_id,
           op.clave_almacenamiento,
           op.mime_type,
           op.tamano_bytes
         FROM examen ex
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         INNER JOIN objeto_privado op ON op.id = ex.objeto_enunciado_id
         WHERE ex.id = ?
           AND ex.paralelo_id = ?
           AND p.docente_id = ?
           AND op.estado = 'CONFIRMADO'
         LIMIT 1`,
      )
      .get(examenId, paraleloId, docenteId) as
      | {
          examen_id: string;
          clave_almacenamiento: string;
          mime_type: EnunciadoMimeType;
          tamano_bytes: number;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      examenId: row.examen_id,
      claveAlmacenamiento: row.clave_almacenamiento,
      mimeType: row.mime_type,
      tamanoBytes: row.tamano_bytes,
    };
  }

  buscarIdempotenciaExamen(
    docenteId: string,
    idempotencyKey: string,
  ): IdempotenciaExamenHit | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `SELECT
           ci.huella_solicitud,
           ex.id,
           ex.elemento_id,
           ex.titulo,
           ex.puntaje_maximo,
           ex.estado_referencia,
           ex.incidencia_codigo,
           ex.incidencia_mensaje,
           ex.incidencia_reintentable,
           ex.actualizado_en
         FROM clave_idempotencia ci
         INNER JOIN examen ex ON ex.id = ci.recurso_id
         WHERE ci.docente_id = ?
           AND ci.tipo_operacion = ?
           AND ci.clave = ?
         LIMIT 1`,
      )
      .get(docenteId, TIPO_OPERACION_IDEMPOTENCIA_EXAMEN, idempotencyKey) as
      | (ExamenRow & { huella_solicitud: string })
      | undefined;

    if (!row) {
      return null;
    }

    return {
      huellaSolicitud: row.huella_solicitud,
      examen: mapResumen(row),
    };
  }

  registrarObjetoPendiente(input: RegistrarObjetoPendienteInput): void {
    const db = this.databaseService.getConnection();
    try {
      db.prepare(
        `INSERT INTO objeto_privado (
           id,
           clave_almacenamiento,
           mime_type,
           tamano_bytes,
           sha256,
           estado,
           creado_en,
           confirmado_en,
           reconciliacion_en
         ) VALUES (?, ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL)`,
      ).run(
        input.id,
        input.claveAlmacenamiento,
        input.mimeType,
        input.tamanoBytes,
        input.sha256,
        input.creadoEn,
      );
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaExamenNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  programarLimpiezaObjetoNoConfirmado(
    objetoId: string,
    ahoraIso: string,
  ): void {
    const db = this.databaseService.getConnection();
    try {
      programarLimpiezaObjetoNoConfirmadoTx(db, objetoId, ahoraIso);
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaExamenNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  marcarObjetoEliminado(
    objetoId: string,
    expectedReconciliacionEn?: string,
  ): void {
    const db = this.databaseService.getConnection();
    if (expectedReconciliacionEn !== undefined) {
      db.prepare(
        `UPDATE objeto_privado
         SET estado = 'ELIMINADO'
         WHERE id = ?
           AND estado = 'PENDIENTE'
           AND reconciliacion_en = ?`,
      ).run(objetoId, expectedReconciliacionEn);
      return;
    }
    db.prepare(
      `UPDATE objeto_privado
       SET estado = 'ELIMINADO'
       WHERE id = ? AND estado = 'PENDIENTE'`,
    ).run(objetoId);
  }

  confirmarExamenConTrabajo(
    input: ConfirmarExamenConTrabajoInput,
  ): ConfirmarExamenConTrabajoResult {
    const db = this.databaseService.getConnection();
    try {
      return runImmediateTransaction(db, (): ConfirmarExamenConTrabajoResult => {
        const existingOwner = db
          .prepare(
            'SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1',
          )
          .get(input.paraleloId, input.docenteId);
        if (!existingOwner) {
          programarLimpiezaObjetoNoConfirmadoTx(
            db,
            input.objetoEnunciadoId,
            input.ahoraIso,
          );
          return { resultado: 'NO_ENCONTRADO' };
        }

        const existingKey = db
          .prepare(
            `SELECT
               ci.huella_solicitud,
               ex.id,
               ex.elemento_id,
               ex.titulo,
               ex.puntaje_maximo,
               ex.estado_referencia,
               ex.incidencia_codigo,
               ex.incidencia_mensaje,
               ex.incidencia_reintentable,
               ex.actualizado_en
             FROM clave_idempotencia ci
             INNER JOIN examen ex ON ex.id = ci.recurso_id
             WHERE ci.docente_id = ?
               AND ci.tipo_operacion = ?
               AND ci.clave = ?
             LIMIT 1`,
          )
          .get(
            input.docenteId,
            TIPO_OPERACION_IDEMPOTENCIA_EXAMEN,
            input.idempotencyKey,
          ) as (ExamenRow & { huella_solicitud: string }) | undefined;

        if (existingKey) {
          programarLimpiezaObjetoNoConfirmadoTx(
            db,
            input.objetoEnunciadoId,
            input.ahoraIso,
          );
          if (existingKey.huella_solicitud === input.huellaSolicitud) {
            return {
              resultado: 'REPLAY',
              examen: mapResumen(existingKey),
            };
          }
          return { resultado: 'CLAVE_REUTILIZADA' };
        }

        const elementoOk = db
          .prepare(
            'SELECT 1 FROM elemento_competencia WHERE id = ? AND paralelo_id = ? LIMIT 1',
          )
          .get(input.elementoId, input.paraleloId);
        if (!elementoOk) {
          programarLimpiezaObjetoNoConfirmadoTx(
            db,
            input.objetoEnunciadoId,
            input.ahoraIso,
          );
          return { resultado: 'NO_ENCONTRADO' };
        }

        const updatedObject = db
          .prepare(
            `UPDATE objeto_privado
             SET estado = 'CONFIRMADO', confirmado_en = ?
             WHERE id = ? AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL`,
          )
          .run(input.ahoraIso, input.objetoEnunciadoId);
        if (updatedObject.changes !== 1) {
          programarLimpiezaObjetoNoConfirmadoTx(
            db,
            input.objetoEnunciadoId,
            input.ahoraIso,
          );
          return { resultado: 'OBJETO_EXPIRADO' };
        }

        db.prepare(
          `INSERT INTO examen (
             id,
             paralelo_id,
             elemento_id,
             objeto_enunciado_id,
             titulo,
             puntaje_maximo,
             estado_referencia,
             incidencia_codigo,
             incidencia_mensaje,
             incidencia_reintentable,
             creado_en,
             actualizado_en
           ) VALUES (?, ?, ?, ?, ?, ?, 'EN_COLA', NULL, NULL, 0, ?, ?)`,
        ).run(
          input.examenId,
          input.paraleloId,
          input.elementoId,
          input.objetoEnunciadoId,
          input.titulo,
          input.puntajeMaximo,
          input.ahoraIso,
          input.ahoraIso,
        );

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
          TIPO_OPERACION_IDEMPOTENCIA_EXAMEN,
          input.idempotencyKey,
          input.huellaSolicitud,
          input.examenId,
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
          TIPO_TRABAJO_REFERENCIA_EXAMEN,
          input.examenId,
          input.maxIntentos,
          input.ahoraIso,
          input.ahoraIso,
          input.ahoraIso,
        );

        return {
          resultado: 'CREADO',
          examen: {
            id: input.examenId,
            elementoId: input.elementoId,
            titulo: input.titulo,
            puntajeMaximo: input.puntajeMaximo,
            estadoReferencia: 'EN_COLA',
            actualizadoEn: input.ahoraIso,
          },
        };
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaExamenNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  solicitarReintentoReferencia(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    ahoraIso: string,
  ): SolicitarReintentoResult {
    const db = this.databaseService.getConnection();
    try {
      return runImmediateTransaction(db, (): SolicitarReintentoResult => {
        const row = db
          .prepare(
            `SELECT
               ex.id,
               ex.elemento_id,
               ex.titulo,
               ex.puntaje_maximo,
               ex.estado_referencia,
               ex.incidencia_codigo,
               ex.incidencia_mensaje,
               ex.incidencia_reintentable,
               ex.actualizado_en,
               tc.id AS trabajo_id,
               tc.intentos AS trabajo_intentos,
               tc.max_intentos AS trabajo_max_intentos
             FROM examen ex
             INNER JOIN paralelo p ON p.id = ex.paralelo_id
             LEFT JOIN trabajo_cola tc
               ON tc.recurso_id = ex.id AND tc.tipo = ?
             WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
             LIMIT 1`,
          )
          .get(
            TIPO_TRABAJO_REFERENCIA_EXAMEN,
            examenId,
            paraleloId,
            docenteId,
          ) as
          | (ExamenRow & {
              trabajo_id: string | null;
              trabajo_intentos: number | null;
              trabajo_max_intentos: number | null;
            })
          | undefined;

        if (!row) {
          return { resultado: 'NO_ENCONTRADO' };
        }

        if (
          row.estado_referencia === 'EN_COLA' ||
          row.estado_referencia === 'PROCESANDO'
        ) {
          return {
            resultado: 'ACEPTADO',
            examen: mapResumen(row),
          };
        }

        const canRetry =
          row.estado_referencia === 'FALLIDA' &&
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
           WHERE id = ? AND estado = 'FALLIDO'`,
        ).run(ahoraIso, ahoraIso, row.trabajo_id);

        db.prepare(
          `UPDATE examen
           SET estado_referencia = 'EN_COLA',
               incidencia_codigo = NULL,
               incidencia_mensaje = NULL,
               incidencia_reintentable = 0,
               actualizado_en = ?
           WHERE id = ?`,
        ).run(ahoraIso, examenId);

        return {
          resultado: 'ACEPTADO',
          examen: {
            id: row.id,
            elementoId: row.elemento_id,
            titulo: row.titulo,
            puntajeMaximo: row.puntaje_maximo,
            estadoReferencia: 'EN_COLA',
            actualizadoEn: ahoraIso,
          },
        };
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new DependenciaExamenNoDisponibleError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  reclamarSiguienteTrabajoReferencia(
    ahoraIso: string,
    leaseSeconds: number,
  ): TrabajoReferenciaReclamado | null {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(
      db,
      (): TrabajoReferenciaReclamado | null => {
        for (;;) {
          const candidate = db
            .prepare(
              `SELECT id, recurso_id, estado, intentos, max_intentos
               FROM trabajo_cola
               WHERE tipo = ?
                 AND (
                   (estado = 'EN_COLA' AND disponible_en <= ?)
                   OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
                 )
               ORDER BY disponible_en ASC, creado_en ASC
               LIMIT 1`,
            )
            .get(TIPO_TRABAJO_REFERENCIA_EXAMEN, ahoraIso, ahoraIso) as
            | TrabajoCandidatoRow
            | undefined;

          if (!candidate) {
            return null;
          }

          if (candidate.intentos >= candidate.max_intentos) {
            db.prepare(
              `UPDATE trabajo_cola
               SET estado = 'FALLIDO',
                   lease_token = NULL,
                   lease_expira_en = NULL,
                   ultimo_error_codigo = 'DEPENDENCIA_TEMPORAL',
                   actualizado_en = ?
               WHERE id = ?`,
            ).run(ahoraIso, candidate.id);

            const updatedExam = db.prepare(
              `UPDATE examen
               SET estado_referencia = 'FALLIDA',
                   incidencia_codigo = 'DEPENDENCIA_TEMPORAL',
                   incidencia_mensaje = 'Se agoto el limite de intentos para generar la solucion de referencia.',
                   incidencia_reintentable = 0,
                   actualizado_en = ?
               WHERE id = ? AND estado_referencia != 'LISTA'`,
            ).run(ahoraIso, candidate.recurso_id);

            if (updatedExam.changes === 1) {
              despertarCuadernillosPorReferencia(
                db, candidate.recurso_id, 'FALLIDA', ahoraIso,
              );
            }
            continue;
          }

          const leaseToken = randomUUID();
          const leaseExpiraEn = addSecondsIso(ahoraIso, leaseSeconds);

          const claimed = db
            .prepare(
              `UPDATE trabajo_cola
               SET estado = 'PROCESANDO',
                   intentos = intentos + 1,
                   lease_token = ?,
                   lease_expira_en = ?,
                   actualizado_en = ?
               WHERE id = ?
                 AND (
                   (estado = 'EN_COLA' AND disponible_en <= ?)
                   OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
                 )
               RETURNING id, recurso_id, intentos, max_intentos, lease_token`,
            )
            .get(
              leaseToken,
              leaseExpiraEn,
              ahoraIso,
              candidate.id,
              ahoraIso,
              ahoraIso,
            ) as
            | {
                id: string;
                recurso_id: string;
                intentos: number;
                max_intentos: number;
                lease_token: string;
              }
            | undefined;

          if (!claimed) {
            continue;
          }

          db.prepare(
            `UPDATE examen
             SET estado_referencia = 'PROCESANDO',
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = 0,
                 actualizado_en = ?
             WHERE id = ? AND estado_referencia != 'LISTA'`,
          ).run(ahoraIso, claimed.recurso_id);

          const examData = db
            .prepare(
              `SELECT
                 ex.id AS examen_id,
                 ex.objeto_enunciado_id,
                 ex.puntaje_maximo,
                 op.clave_almacenamiento,
                 op.mime_type,
                 op.sha256
               FROM examen ex
               INNER JOIN objeto_privado op ON op.id = ex.objeto_enunciado_id
               WHERE ex.id = ?
               LIMIT 1`,
            )
            .get(claimed.recurso_id) as
            | {
                examen_id: string;
                objeto_enunciado_id: string;
                puntaje_maximo: number | null;
                clave_almacenamiento: string;
                mime_type: EnunciadoMimeType;
                sha256: string;
              }
            | undefined;

          if (!examData) {
            return null;
          }

          return {
            trabajoId: claimed.id,
            examenId: examData.examen_id,
            objetoEnunciadoId: examData.objeto_enunciado_id,
            claveAlmacenamiento: examData.clave_almacenamiento,
            mimeType: examData.mime_type,
            enunciadoSha256: examData.sha256,
            puntajeMaximo: examData.puntaje_maximo,
            intentos: claimed.intentos,
            maxIntentos: claimed.max_intentos,
            leaseToken: claimed.lease_token,
          };
        }
      },
    );
  }

  renovarLeaseTrabajo(
    trabajoId: string,
    leaseToken: string,
    leaseSeconds: number,
    ahoraIso: string,
  ): boolean {
    const db = this.databaseService.getConnection();
    const nextExpiry = addSecondsIso(ahoraIso, leaseSeconds);
    const result = db
      .prepare(
        `UPDATE trabajo_cola
         SET lease_expira_en = ?, actualizado_en = ?
         WHERE id = ?
           AND estado = 'PROCESANDO'
           AND lease_token = ?
           AND lease_expira_en IS NOT NULL
           AND lease_expira_en > ?`,
      )
      .run(nextExpiry, ahoraIso, trabajoId, leaseToken, ahoraIso);
    return result.changes === 1;
  }

  completarTrabajoReferenciaLista(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly examenId: string;
    readonly referenciaId: string;
    readonly objetoEnunciadoId: string;
    readonly enunciadoSha256: string;
    readonly modelo: string;
    readonly ejercicios: readonly EjercicioReferencia[];
    readonly ahoraIso: string;
  }): boolean {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): boolean => {
      const updatedJob = db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'COMPLETADO',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = NULL,
               actualizado_en = ?
           WHERE id = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(input.ahoraIso, input.trabajoId, input.leaseToken, input.ahoraIso);

      if (updatedJob.changes !== 1) {
        return false;
      }

      const existingRef = db
        .prepare('SELECT 1 FROM referencia_examen WHERE examen_id = ? LIMIT 1')
        .get(input.examenId);
      if (existingRef) {
        return false;
      }

      db.prepare(
        `INSERT INTO referencia_examen (
           id,
           examen_id,
           objeto_enunciado_id,
           enunciado_sha256,
           modelo,
           ejercicios_json,
           creado_en
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.referenciaId,
        input.examenId,
        input.objetoEnunciadoId,
        input.enunciadoSha256,
        input.modelo,
        JSON.stringify(input.ejercicios),
        input.ahoraIso,
      );

      db.prepare(
        `UPDATE examen
         SET estado_referencia = 'LISTA',
             incidencia_codigo = NULL,
             incidencia_mensaje = NULL,
             incidencia_reintentable = 0,
             actualizado_en = ?
         WHERE id = ?`,
      ).run(input.ahoraIso, input.examenId);

      despertarCuadernillosPorReferencia(db, input.examenId, 'LISTA', input.ahoraIso);

      return true;
    });
  }

  marcarTrabajoReferenciaIncompleta(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly examenId: string;
    readonly mensaje: string;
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
               ultimo_error_codigo = 'REFERENCIA_INCOMPLETA',
               actualizado_en = ?
           WHERE id = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(input.ahoraIso, input.trabajoId, input.leaseToken, input.ahoraIso);

      if (updatedJob.changes !== 1) {
        return false;
      }

      const updatedExam = db.prepare(
        `UPDATE examen
         SET estado_referencia = 'REQUIERE_REVISION',
             incidencia_codigo = 'REFERENCIA_INCOMPLETA',
             incidencia_mensaje = ?,
             incidencia_reintentable = 0,
             actualizado_en = ?
         WHERE id = ? AND estado_referencia != 'LISTA'`,
      ).run(input.mensaje, input.ahoraIso, input.examenId);

      if (updatedExam.changes === 1) {
        despertarCuadernillosPorReferencia(db, input.examenId, 'REQUIERE_REVISION', input.ahoraIso);
      }

      return true;
    });
  }

  marcarTrabajoReferenciaFallida(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly examenId: string;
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
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(
          input.codigo,
          input.ahoraIso,
          input.trabajoId,
          input.leaseToken,
          input.ahoraIso,
        );

      if (updatedJob.changes !== 1) {
        return false;
      }

      const reintentable = input.intentos < input.maxIntentos ? 1 : 0;
      const updatedExam = db.prepare(
        `UPDATE examen
         SET estado_referencia = 'FALLIDA',
             incidencia_codigo = ?,
             incidencia_mensaje = ?,
             incidencia_reintentable = ?,
             actualizado_en = ?
         WHERE id = ? AND estado_referencia != 'LISTA'`,
      ).run(
        input.codigo,
        input.mensaje,
        reintentable,
        input.ahoraIso,
        input.examenId,
      );

      if (updatedExam.changes === 1 && reintentable === 0) {
        despertarCuadernillosPorReferencia(
          db, input.examenId, 'FALLIDA', input.ahoraIso,
        );
      }

      return true;
    });
  }

  reclamarObjetosPendientesParaLimpieza(
    cutoffIso: string,
    ahoraIso: string,
    limit: number,
  ): ObjetoPendienteReconciliable[] {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): ObjetoPendienteReconciliable[] => {
      const candidates = db
        .prepare(
          `SELECT op.id, op.clave_almacenamiento, op.reconciliacion_en
           FROM objeto_privado op
           WHERE op.estado = 'PENDIENTE'
             AND (
               (
                 op.reconciliacion_en IS NULL
                 AND (
                   (op.reserva_expira_en IS NOT NULL AND op.reserva_expira_en <= ?)
                   OR (op.reserva_expira_en IS NULL AND op.creado_en <= ?)
                 )
               )
               OR (op.reconciliacion_en IS NOT NULL AND op.reconciliacion_en <= ?)
             )
             AND NOT EXISTS (
               SELECT 1 FROM examen ex WHERE ex.objeto_enunciado_id = op.id
             )
             AND NOT EXISTS (
               SELECT 1 FROM cuadernillo_pagina cp WHERE cp.objeto_id = op.id
             )
           ORDER BY op.creado_en ASC
           LIMIT ?`,
        )
        .all(ahoraIso, cutoffIso, cutoffIso, limit) as Array<{
        id: string;
        clave_almacenamiento: string;
        reconciliacion_en: string | null;
      }>;

      if (candidates.length === 0) {
        return [];
      }

      const claimStmt = db.prepare(
        `UPDATE objeto_privado
         SET reconciliacion_en = ?
         WHERE id = ? AND estado = 'PENDIENTE'`,
      );

      const claimed: ObjetoPendienteReconciliable[] = [];
      for (const row of candidates) {
        const res = claimStmt.run(ahoraIso, row.id);
        if (res.changes === 1) {
          claimed.push({
            id: row.id,
            claveAlmacenamiento: row.clave_almacenamiento,
            yaReclamado: row.reconciliacion_en !== null,
            reconciliacionEn: ahoraIso,
          });
        }
      }

      return claimed;
    });
  }
}
