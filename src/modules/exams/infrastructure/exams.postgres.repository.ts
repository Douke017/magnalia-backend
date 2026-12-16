import { randomUUID } from 'node:crypto';
import { resumeBookletsForReference } from '../../booklets/infrastructure/resume-booklets.js';
import { Injectable } from '@nestjs/common';
import type { SqlConnection } from '../../../database/sql-connection.js';
import { readReferenceEntries } from '../application/reference-identity.js';
import { parentExerciseKeys } from '../domain/reference-exercises.js';
import type {
  ProcessingIssueCode,
  ReferenceStatus,
} from '../../../common/constants/app.constants.js';
import type { StatementMimeType } from '../../../common/validation/file-magic.js';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import type {
  ConfirmExamWithJobInput,
  ConfirmReferenceInput,
  ConfirmReferenceResult,
  ExamEvent,
  ConfirmExamWithJobResult,
  ExamsRepositoryPort,
  ExamIdempotencyHit,
  ReconcilablePendingObject,
  RegisterPendingObjectInput,
  RequestRetryResult,
  ClaimedReferenceJob,
} from '../application/ports/exams-repository.port.js';
import {
  ExamDependencyUnavailableError,
  type ReferenceExercise,
  type StatementDownloadMetadata,
  type ExamDetail,
  type ExamSummary,
  type ProcessingIssue,
  EXAM_IDEMPOTENCY_OPERATION,
  EXAM_REFERENCE_JOB_TYPE,
} from '../application/types/exams.types.js';

interface ExamRow {
  id: string;
  elemento_id: string;
  titulo: string;
  puntaje_maximo: number | null;
  estado_referencia: ReferenceStatus;
  incidencia_codigo: ProcessingIssueCode | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: boolean;
  actualizado_en: string;
}

interface ExamDetailRow extends ExamRow {
  referencia_version: string | null;
  ejercicios_json: string | null;
  trabajo_intentos: number | null;
  trabajo_max_intentos: number | null;
}

interface JobCandidateRow {
  id: string;
  examen_id: string;
  estado: string;
  intentos: number;
  max_intentos: number;
}

function addSecondsIso(baseIso: string, seconds: number): string {
  return new Date(Date.parse(baseIso) + seconds * 1000).toISOString();
}

async function scheduleUnconfirmedObjectCleanupTx(
  db: SqlConnection,
  objectId: string,
  nowIso: string,
): Promise<void> {
  await db.prepare(
    `UPDATE objeto_privado
     SET estado = 'PENDIENTE',
         reconciliacion_en = ?
     WHERE id = ? AND estado != 'CONFIRMADO'`,
  ).run(nowIso, objectId);
}

function mapSummary(row: ExamRow): ExamSummary {
  return {
    id: row.id,
    elementoId: row.elemento_id,
    titulo: row.titulo,
    puntajeMaximo: row.puntaje_maximo,
    estadoReferencia: row.estado_referencia,
    actualizadoEn: row.actualizado_en,
  };
}

function mapDetail(row: ExamDetailRow): ExamDetail {
  const reference = row.estado_referencia === 'LISTA' && row.referencia_version && row.ejercicios_json
    ? readReferenceEntries(row.referencia_version, row.ejercicios_json)
    : [];

  const issue: ProcessingIssue[] = [];
  if (row.incidencia_codigo && row.incidencia_mensaje) {
    const withinLimit =
      row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
        ? row.trabajo_intentos < row.trabajo_max_intentos
        : row.incidencia_reintentable;
    const retryable =
      row.estado_referencia === 'FALLIDA' &&
      row.incidencia_reintentable &&
      withinLimit;
    issue.push({
      codigo: row.incidencia_codigo,
      mensaje: row.incidencia_mensaje,
      reintentable: retryable,
    });
  }

  return {
    ...mapSummary(row),
    referenciaVersion:
      row.estado_referencia === 'LISTA' ? row.referencia_version : null,
    referencia: reference,
    incidencia: issue,
  };
}

@Injectable()
export class ExamsPostgresRepository implements ExamsRepositoryPort {
  constructor(private readonly databaseService: DatabaseService) {}

  async isSectionOwner(teacherId: string, sectionId: string): Promise<boolean> {
    const db = this.databaseService.sql;
    const row = await db
      .prepare(
        'SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1',
      )
      .get(sectionId, teacherId);
    return row !== undefined;
  }

  async itemBelongsToSection(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const row = await db
      .prepare(
        `SELECT 1
         FROM elemento_competencia e
         INNER JOIN paralelo p ON p.id = e.paralelo_id
         WHERE e.id = ? AND e.paralelo_id = ? AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(itemId, sectionId, teacherId);
    return row !== undefined;
  }

  async listExamsBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<ExamSummary[] | null> {
    const db = this.databaseService.sql;
    const isOwner = await db
      .prepare(
        'SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1',
      )
      .get(sectionId, teacherId);
    if (!isOwner) {
      return null;
    }

    const rows = (await db
      .prepare(
        `SELECT
           ex.id,
           ee.elemento_id,
           ex.titulo,
           ex.puntaje_maximo,
           ex.estado_referencia,
           ex.incidencia_codigo,
           ex.incidencia_mensaje,
           ex.incidencia_reintentable,
           ex.actualizado_en
         FROM examen ex
         INNER JOIN (
           SELECT DISTINCT ON (examen_id) examen_id, elemento_id
           FROM examen_elemento
           ORDER BY examen_id, elemento_id
         ) ee ON ee.examen_id = ex.id
         WHERE ex.paralelo_id = ?
         ORDER BY ex.actualizado_en DESC, ex.id ASC`,
      )
      .all(sectionId)) as ExamRow[];

    return rows.map(mapSummary);
  }

  async isExamOwner(teacherId: string, sectionId: string, examId: string): Promise<boolean> {
    return Boolean(await this.databaseService.sql.prepare(`
      SELECT 1 FROM examen e JOIN paralelo p ON p.id = e.paralelo_id
      WHERE e.id = ? AND p.id = ? AND p.docente_id = ?
    `).get(examId, sectionId, teacherId));
  }

  async getExamEventCursor(examId: string): Promise<number> {
    const row = (await this.databaseService.sql.prepare(`
      SELECT COALESCE(MAX(id), 0) AS id FROM evento_examen WHERE examen_id = ?
    `).get(examId)) as { id: number };
    return row.id;
  }

  async listExamEvents(examId: string, after: number): Promise<readonly { id: number; event: ExamEvent }[]> {
    const rows = (await this.databaseService.sql.prepare(`
      SELECT id, cuadernillo_id, cambio FROM evento_examen WHERE examen_id = ? AND id > ?
      ORDER BY id LIMIT 100
    `).all(examId, after)) as Array<
      { id: number; cuadernillo_id: null; cambio: 'estado' | 'version' } |
      { id: number; cuadernillo_id: string; cambio: 'recepcion' | 'avance' | 'estado' | 'informe' }
    >;
    return rows.map((row) => ({
      id: row.id,
      event: row.cuadernillo_id === null
        ? { tipo: 'referencia', examenId: examId, cambio: row.cambio }
        : { tipo: 'cuadernillo', examenId: examId, cuadernilloId: row.cuadernillo_id, cambio: row.cambio },
    }));
  }

  async confirmReference(input: ConfirmReferenceInput): Promise<ConfirmReferenceResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<ConfirmReferenceResult> => {
        await db.prepare('SELECT id FROM examen WHERE id = ? FOR UPDATE').get(input.examId);
        const detail = await this.getExamDetail(input.teacherId, input.sectionId, input.examId);
        if (!detail) return { kind: 'missing' };
        const replay = (await db.prepare(`
          SELECT c.huella, r.id, r.ejercicios_json, r.creado_en FROM confirmacion_referencia c
          JOIN referencia_examen r ON r.id = c.referencia_id AND r.examen_id = c.examen_id
          WHERE c.examen_id = ? AND c.docente_id = ? AND c.clave = ?
        `).get(input.examId, input.teacherId, input.key)) as
          { huella: string; id: string; ejercicios_json: string; creado_en: string } | undefined;
        if (replay) {
          if (replay.huella !== input.fingerprint) return { kind: 'key_reused' };
          return { kind: 'confirmed', exam: {
            ...detail, actualizadoEn: replay.creado_en, referenciaVersion: replay.id,
            referencia: readReferenceEntries(replay.id, replay.ejercicios_json),
          } };
        }
        if (!detail.referenciaVersion) return { kind: 'unavailable' };
        if (detail.referenciaVersion !== input.baseVersionId) {
          return { kind: 'stale', versionId: detail.referenciaVersion };
        }
        const exercise = detail.referencia.find((entry) => entry.ejercicioId === input.exerciseId);
        if (!exercise) return { kind: 'missing' };
        if (input.criterion && parentExerciseKeys(detail.referencia).has(exercise.claveEjercicio)) {
          return { kind: 'grouping_exercise' };
        }

        const referenceId = randomUUID();
        const entries = detail.referencia.map((entry) =>
          entry.ejercicioId === input.exerciseId
            ? {
                ...entry, pasos: input.steps,
                criterioResultado: input.criterion === undefined
                  ? entry.criterioResultado : input.criterion,
              }
            : entry,
        );
        await db.prepare('UPDATE referencia_examen SET vigente = FALSE WHERE id = ?').run(input.baseVersionId);
        await db.prepare(`
          INSERT INTO referencia_examen (id, examen_id, objeto_enunciado_id, modelo, ejercicios_json, creado_en)
          SELECT ?, examen_id, objeto_enunciado_id, modelo, ?, ?
          FROM referencia_examen WHERE id = ?
        `).run(referenceId, JSON.stringify(entries), input.nowIso, input.baseVersionId);
        await db.prepare(`
          INSERT INTO confirmacion_referencia (examen_id, docente_id, clave, huella, referencia_id)
          VALUES (?, ?, ?, ?, ?)
        `).run(input.examId, input.teacherId, input.key, input.fingerprint, referenceId);
        await db.prepare('UPDATE examen SET actualizado_en = ? WHERE id = ?').run(input.nowIso, input.examId);
        return { kind: 'confirmed', exam: {
          ...detail, actualizadoEn: input.nowIso, referenciaVersion: referenceId, referencia: entries,
        } };
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) throw new ExamDependencyUnavailableError();
      throw error;
    }
  }

  async getExamDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<ExamDetail | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `SELECT
           ex.id,
           ee.elemento_id,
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
         INNER JOIN (
           SELECT DISTINCT ON (examen_id) examen_id, elemento_id
           FROM examen_elemento
           ORDER BY examen_id, elemento_id
         ) ee ON ee.examen_id = ex.id
         LEFT JOIN referencia_examen ref ON ref.examen_id = ex.id AND ref.vigente = TRUE
         LEFT JOIN trabajo_cola tc
           ON tc.examen_id = ex.id AND tc.tipo = ?
         WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(
        EXAM_REFERENCE_JOB_TYPE,
        examId,
        sectionId,
        teacherId,
      )) as ExamDetailRow | undefined;

    if (!row) {
      return null;
    }
    return mapDetail(row);
  }

  async getStatementMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StatementDownloadMetadata | null> {
    const db = this.databaseService.sql;
    const row = (await db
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
      .get(examId, sectionId, teacherId)) as
      | {
          examen_id: string;
          clave_almacenamiento: string;
          mime_type: StatementMimeType;
          tamano_bytes: number;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      examId: row.examen_id,
      storageKey: row.clave_almacenamiento,
      mimeType: row.mime_type,
      sizeBytes: row.tamano_bytes,
    };
  }

  async findIdempotencyExam(
    teacherId: string,
    idempotencyKey: string,
  ): Promise<ExamIdempotencyHit | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `SELECT
           ci.huella_solicitud,
           ex.id,
           ee.elemento_id,
           ex.titulo,
           ex.puntaje_maximo,
           ex.estado_referencia,
           ex.incidencia_codigo,
           ex.incidencia_mensaje,
           ex.incidencia_reintentable,
           ex.actualizado_en
         FROM clave_idempotencia ci
         INNER JOIN examen ex ON ex.id = ci.examen_id
         INNER JOIN (
           SELECT DISTINCT ON (examen_id) examen_id, elemento_id
           FROM examen_elemento
           ORDER BY examen_id, elemento_id
         ) ee ON ee.examen_id = ex.id
         WHERE ci.docente_id = ?
           AND ci.tipo_operacion = ?
           AND ci.clave = ?
         LIMIT 1`,
      )
      .get(teacherId, EXAM_IDEMPOTENCY_OPERATION, idempotencyKey)) as
      | (ExamRow & { huella_solicitud: string })
      | undefined;

    if (!row) {
      return null;
    }

    return {
      requestFingerprint: row.huella_solicitud,
      exam: mapSummary(row),
    };
  }

  async registerPendingObject(input: RegisterPendingObjectInput): Promise<void> {
    const db = this.databaseService.sql;
    try {
      await db.prepare(
        `INSERT INTO objeto_privado (
           id,
           proposito,
           clave_almacenamiento,
           mime_type,
           tamano_bytes,
           sha256,
           estado,
           creado_en,
           confirmado_en,
           reconciliacion_en
         ) VALUES (?, 'ENUNCIADO', ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL)`,
      ).run(
        input.id,
        input.storageKey,
        input.mimeType,
        input.sizeBytes,
        input.sha256,
        input.createdAt,
      );
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async scheduleUnconfirmedObjectCleanup(
    objectId: string,
    nowIso: string,
  ): Promise<void> {
    const db = this.databaseService.sql;
    try {
      await scheduleUnconfirmedObjectCleanupTx(db, objectId, nowIso);
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async markObjectDeleted(
    objectId: string,
    expectedReconciliationAt?: string,
  ): Promise<void> {
    const db = this.databaseService.sql;
    if (expectedReconciliationAt !== undefined) {
      await db.prepare(
        `UPDATE objeto_privado
         SET estado = 'ELIMINADO'
         WHERE id = ?
           AND estado = 'PENDIENTE'
           AND reconciliacion_en = ?`,
      ).run(objectId, expectedReconciliationAt);
      return;
    }
    await db.prepare(
      `UPDATE objeto_privado
       SET estado = 'ELIMINADO'
       WHERE id = ? AND estado = 'PENDIENTE'`,
    ).run(objectId);
  }

  async confirmExamWithJob(
    input: ConfirmExamWithJobInput,
  ): Promise<ConfirmExamWithJobResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<ConfirmExamWithJobResult> => {
        const existingOwner = await db
          .prepare(
            'SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1',
          )
          .get(input.sectionId, input.teacherId);
        if (!existingOwner) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          return { result: 'NO_ENCONTRADO' };
        }

        const existingKey = (await db
          .prepare(
            `SELECT
               ci.huella_solicitud,
               ex.id,
               ee.elemento_id,
               ex.titulo,
               ex.puntaje_maximo,
               ex.estado_referencia,
               ex.incidencia_codigo,
               ex.incidencia_mensaje,
               ex.incidencia_reintentable,
               ex.actualizado_en
             FROM clave_idempotencia ci
             INNER JOIN examen ex ON ex.id = ci.examen_id
             INNER JOIN (
               SELECT DISTINCT ON (examen_id) examen_id, elemento_id
               FROM examen_elemento
               ORDER BY examen_id, elemento_id
             ) ee ON ee.examen_id = ex.id
             WHERE ci.docente_id = ?
               AND ci.tipo_operacion = ?
               AND ci.clave = ?
             LIMIT 1`,
          )
          .get(
            input.teacherId,
            EXAM_IDEMPOTENCY_OPERATION,
            input.idempotencyKey,
          )) as (ExamRow & { huella_solicitud: string }) | undefined;

        if (existingKey) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          if (existingKey.huella_solicitud === input.requestFingerprint) {
            return {
              result: 'REPLAY',
              exam: mapSummary(existingKey),
            };
          }
          return { result: 'CLAVE_REUTILIZADA' };
        }

        const itemOk = await db
          .prepare(
            'SELECT 1 FROM elemento_competencia WHERE id = ? AND paralelo_id = ? LIMIT 1',
          )
          .get(input.itemId, input.sectionId);
        if (!itemOk) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          return { result: 'NO_ENCONTRADO' };
        }

        const updatedObject = await db
          .prepare(
            `UPDATE objeto_privado
             SET estado = 'CONFIRMADO', confirmado_en = ?
             WHERE id = ? AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL`,
          )
          .run(input.nowIso, input.statementObjectId);
        if (updatedObject.changes !== 1) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          return { result: 'OBJETO_EXPIRADO' };
        }

        await db.prepare(
          `INSERT INTO examen (
             id,
             paralelo_id,
             tipo,
             objeto_enunciado_id,
             titulo,
             puntaje_maximo,
             estado_referencia,
             incidencia_codigo,
             incidencia_mensaje,
             incidencia_reintentable,
             creado_en,
             actualizado_en
           ) VALUES (?, ?, 'REGULAR', ?, ?, ?, 'EN_COLA', NULL, NULL, FALSE, ?, ?)`,
        ).run(
          input.examId,
          input.sectionId,
          input.statementObjectId,
          input.title,
          input.maximumScore,
          input.nowIso,
          input.nowIso,
        );

        await db.prepare(
          `INSERT INTO examen_elemento (paralelo_id, examen_id, elemento_id)
           VALUES (?, ?, ?)`,
        ).run(input.sectionId, input.examId, input.itemId);

        await db.prepare(
          `INSERT INTO clave_idempotencia (
             docente_id,
             tipo_operacion,
             clave,
             huella_solicitud,
             examen_id,
             creado_en
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          input.teacherId,
          EXAM_IDEMPOTENCY_OPERATION,
          input.idempotencyKey,
          input.requestFingerprint,
          input.examId,
          input.nowIso,
        );

        await db.prepare(
          `INSERT INTO trabajo_cola (
             id,
             tipo,
             examen_id,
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
          input.jobId,
          EXAM_REFERENCE_JOB_TYPE,
          input.examId,
          input.maxAttempts,
          input.nowIso,
          input.nowIso,
          input.nowIso,
        );

        return {
          result: 'CREADO',
          exam: {
            id: input.examId,
            elementoId: input.itemId,
            titulo: input.title,
            puntajeMaximo: input.maximumScore,
            estadoReferencia: 'EN_COLA',
            actualizadoEn: input.nowIso,
          },
        };
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async requestRetryReference(
    teacherId: string,
    sectionId: string,
    examId: string,
    nowIso: string,
  ): Promise<RequestRetryResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<RequestRetryResult> => {
        const row = (await db
          .prepare(
            `SELECT
               ex.id,
               ee.elemento_id,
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
             INNER JOIN (
               SELECT DISTINCT ON (examen_id) examen_id, elemento_id
               FROM examen_elemento
               ORDER BY examen_id, elemento_id
             ) ee ON ee.examen_id = ex.id
             LEFT JOIN trabajo_cola tc
               ON tc.examen_id = ex.id AND tc.tipo = ?
             WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
             LIMIT 1`,
          )
          .get(
            EXAM_REFERENCE_JOB_TYPE,
            examId,
            sectionId,
            teacherId,
          )) as
          | (ExamRow & {
              trabajo_id: string | null;
              trabajo_intentos: number | null;
              trabajo_max_intentos: number | null;
            })
          | undefined;

        if (!row) {
          return { result: 'NO_ENCONTRADO' };
        }

        if (
          row.estado_referencia === 'EN_COLA' ||
          row.estado_referencia === 'PROCESANDO'
        ) {
          return {
            result: 'ACEPTADO',
            exam: mapSummary(row),
          };
        }

        const canRetry =
          row.estado_referencia === 'FALLIDA' &&
          row.incidencia_reintentable &&
          row.trabajo_id !== null &&
          row.trabajo_intentos !== null &&
          row.trabajo_max_intentos !== null &&
          row.trabajo_intentos < row.trabajo_max_intentos;

        if (!canRetry) {
          return { result: 'REINTENTO_NO_DISPONIBLE' };
        }

        await db.prepare(
          `UPDATE trabajo_cola
           SET estado = 'EN_COLA',
               lease_token = NULL,
               lease_expira_en = NULL,
               disponible_en = ?,
               actualizado_en = ?
           WHERE id = ? AND estado = 'FALLIDO'`,
        ).run(nowIso, nowIso, row.trabajo_id);

        await db.prepare(
          `UPDATE examen
           SET estado_referencia = 'EN_COLA',
               incidencia_codigo = NULL,
               incidencia_mensaje = NULL,
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ?`,
        ).run(nowIso, examId);

        return {
          result: 'ACEPTADO',
          exam: {
            id: row.id,
            elementoId: row.elemento_id,
            titulo: row.titulo,
            puntajeMaximo: row.puntaje_maximo,
            estadoReferencia: 'EN_COLA',
            actualizadoEn: nowIso,
          },
        };
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async claimNextReferenceJob(
    nowIso: string,
    leaseSeconds: number,
  ): Promise<ClaimedReferenceJob | null> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<ClaimedReferenceJob | null> => {
        for (;;) {
          const candidate = (await db
            .prepare(
              `SELECT id, examen_id, estado, intentos, max_intentos
               FROM trabajo_cola
               WHERE tipo = ?
                 AND (
                   (estado = 'EN_COLA' AND disponible_en <= ?)
                   OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
                 )
               ORDER BY disponible_en ASC, creado_en ASC
               FOR UPDATE SKIP LOCKED
               LIMIT 1`,
            )
            .get(EXAM_REFERENCE_JOB_TYPE, nowIso, nowIso)) as
            | JobCandidateRow
            | undefined;

          if (!candidate) {
            return null;
          }

          if (candidate.intentos >= candidate.max_intentos) {
            await db.prepare(
              `UPDATE trabajo_cola
               SET estado = 'FALLIDO',
                   lease_token = NULL,
                   lease_expira_en = NULL,
                   ultimo_error_codigo = 'DEPENDENCIA_TEMPORAL',
                   actualizado_en = ?
               WHERE id = ?`,
            ).run(nowIso, candidate.id);

            const updatedExam = await db.prepare(
              `UPDATE examen
               SET estado_referencia = 'FALLIDA',
                   incidencia_codigo = 'DEPENDENCIA_TEMPORAL',
                   incidencia_mensaje = 'Se agoto el limite de intentos para generar la solucion de referencia.',
                   incidencia_reintentable = FALSE,
                   actualizado_en = ?
               WHERE id = ? AND estado_referencia != 'LISTA'`,
            ).run(nowIso, candidate.examen_id);

            if (updatedExam.changes === 1) {
              await resumeBookletsForReference(
                db, candidate.examen_id, 'FALLIDA', nowIso,
              );
            }
            continue;
          }

          const leaseToken = randomUUID();
          const leaseExpiresAt = addSecondsIso(nowIso, leaseSeconds);

          const claimed = (await db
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
               RETURNING id, examen_id, intentos, max_intentos, lease_token`,
            )
            .get(
              leaseToken,
              leaseExpiresAt,
              nowIso,
              candidate.id,
              nowIso,
              nowIso,
            )) as
            | {
                id: string;
                examen_id: string;
                intentos: number;
                max_intentos: number;
                lease_token: string;
              }
            | undefined;

          if (!claimed) {
            continue;
          }

          await db.prepare(
            `UPDATE examen
             SET estado_referencia = 'PROCESANDO',
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = FALSE,
                 actualizado_en = ?
             WHERE id = ? AND estado_referencia != 'LISTA'`,
          ).run(nowIso, claimed.examen_id);

          const examData = (await db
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
            .get(claimed.examen_id)) as
            | {
                examen_id: string;
                objeto_enunciado_id: string;
                puntaje_maximo: number | null;
                clave_almacenamiento: string;
                mime_type: StatementMimeType;
                sha256: string;
              }
            | undefined;

          if (!examData) {
            return null;
          }

          return {
            jobId: claimed.id,
            examId: examData.examen_id,
            statementObjectId: examData.objeto_enunciado_id,
            storageKey: examData.clave_almacenamiento,
            mimeType: examData.mime_type,
            statementSha256: examData.sha256,
            maximumScore: examData.puntaje_maximo,
            attempts: claimed.intentos,
            maxAttempts: claimed.max_intentos,
            leaseToken: claimed.lease_token,
          };
        }
      },
    );
  }

  async renewJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const nextExpiry = addSecondsIso(nowIso, leaseSeconds);
    const result = await db
      .prepare(
        `UPDATE trabajo_cola
         SET lease_expira_en = ?, actualizado_en = ?
         WHERE id = ?
           AND estado = 'PROCESANDO'
           AND lease_token = ?
           AND lease_expira_en IS NOT NULL
           AND lease_expira_en > ?`,
      )
      .run(nextExpiry, nowIso, jobId, leaseToken, nowIso);
    return result.changes === 1;
  }

  async completeReferenceJob(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly referenceId: string;
    readonly statementObjectId: string;
    readonly statementSha256: string;
    readonly modelo: string;
    readonly ejercicios: readonly ReferenceExercise[];
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      const updatedJob = await db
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
        .run(input.nowIso, input.jobId, input.leaseToken, input.nowIso);

      if (updatedJob.changes !== 1) {
        return false;
      }

      const existingRef = await db
        .prepare('SELECT 1 FROM referencia_examen WHERE examen_id = ? LIMIT 1')
        .get(input.examId);
      if (existingRef) {
        return false;
      }

      await db.prepare(
        `INSERT INTO referencia_examen (
           id,
           examen_id,
           objeto_enunciado_id,
           modelo,
           ejercicios_json,
           creado_en
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        input.referenceId,
        input.examId,
        input.statementObjectId,
        input.modelo,
        JSON.stringify(input.ejercicios),
        input.nowIso,
      );

      await db.prepare(
        `UPDATE examen
         SET estado_referencia = 'LISTA',
             incidencia_codigo = NULL,
             incidencia_mensaje = NULL,
             incidencia_reintentable = FALSE,
             actualizado_en = ?
         WHERE id = ?`,
      ).run(input.nowIso, input.examId);

      await resumeBookletsForReference(db, input.examId, 'LISTA', input.nowIso);

      return true;
    });
  }

  async markReferenceJobIncomplete(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly mensaje: string;
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      const updatedJob = await db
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
        .run(input.nowIso, input.jobId, input.leaseToken, input.nowIso);

      if (updatedJob.changes !== 1) {
        return false;
      }

      const updatedExam = await db.prepare(
        `UPDATE examen
         SET estado_referencia = 'REQUIERE_REVISION',
             incidencia_codigo = 'REFERENCIA_INCOMPLETA',
             incidencia_mensaje = ?,
             incidencia_reintentable = FALSE,
             actualizado_en = ?
         WHERE id = ? AND estado_referencia != 'LISTA'`,
      ).run(input.mensaje, input.nowIso, input.examId);

      if (updatedExam.changes === 1) {
        await resumeBookletsForReference(db, input.examId, 'REQUIERE_REVISION', input.nowIso);
      }

      return true;
    });
  }

  async markReferenceJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      const updatedJob = await db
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
          input.nowIso,
          input.jobId,
          input.leaseToken,
          input.nowIso,
        );

      if (updatedJob.changes !== 1) {
        return false;
      }

      const retryable = input.attempts < input.maxAttempts;
      const updatedExam = await db.prepare(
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
        retryable,
        input.nowIso,
        input.examId,
      );

      if (updatedExam.changes === 1 && !retryable) {
        await resumeBookletsForReference(
          db, input.examId, 'FALLIDA', input.nowIso,
        );
      }

      return true;
    });
  }

  async claimPendingObjectsForCleanup(
    cutoffIso: string,
    nowIso: string,
    limit: number,
  ): Promise<ReconcilablePendingObject[]> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<ReconcilablePendingObject[]> => {
      const candidates = (await db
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
             AND NOT EXISTS (
               SELECT 1 FROM informe_cuadernillo inf WHERE inf.objeto_id = op.id
             )
           ORDER BY op.creado_en ASC
           LIMIT ?`,
        )
        .all(nowIso, cutoffIso, cutoffIso, limit)) as Array<{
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

      const claimed: ReconcilablePendingObject[] = [];
      for (const row of candidates) {
        const res = await claimStmt.run(nowIso, row.id);
        if (res.changes === 1) {
          claimed.push({
            id: row.id,
            storageKey: row.clave_almacenamiento,
            alreadyClaimed: row.reconciliacion_en !== null,
            reconciliationAt: nowIso,
          });
        }
      }

      return claimed;
    });
  }
}
