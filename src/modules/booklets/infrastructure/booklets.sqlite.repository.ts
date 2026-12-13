import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type Database from 'better-sqlite3';
import type {
  ProcessingIssueCode,
  BookletStatus,
  ReferenceStatus,
} from '../../../common/constants/app.constants.js';
import type { PageMimeType } from '../../../common/validation/file-magic.js';
import {
  DatabaseService,
  isSqliteBusyError,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import { readReferenceEntries } from '../../exams/application/reference-identity.js';
import type {
  ConfirmBookletWithJobInput,
  ConfirmBookletWithJobResult,
  BookletsRepositoryPort,
  BookletIdempotencyHit,
  BookletJobPage,
  RegisterPageObjectInput,
  RequestBookletRetryResult,
  ClaimedBookletJob,
  LinkDeduplicatedBookletResult,
} from '../application/ports/booklets-repository.port.js';
import {
  type BookletDetail,
  type BookletSummary,
  BookletDependencyUnavailableError,
  type BookletIssue,
  type Phase1Observation,
  type PageDownloadMetadata,
  type ReceivedPage,
  type ResultAssessment,
  type TranscribedStep,
  BOOKLET_IDEMPOTENCY_OPERATION,
  PROCESS_BOOKLET_JOB_TYPE,
} from '../application/types/booklets.types.js';
import { TERMINAL_REFERENCE_FAILURE_MESSAGE } from './resume-booklets.js';

interface BookletRow {
  id: string;
  inscripcion_id: string;
  version: number;
  estado: BookletStatus;
  actualizado_en: string;
}

interface BookletDetailRow extends BookletRow {
  puntaje_estimado: number | null;
  puntaje_maximo: number | null;
  transcripcion_json: string;
  observaciones_json: string;
  version_cuadernillo_comparada: number | null;
  referencia_version: string | null;
  ejercicios_referencia_json: string | null;
  hojas_completas: number;
  valoracion_resultado_json: string | null;
  incidencia_codigo: ProcessingIssueCode | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: number;
  informe_disponible: number;
  trabajo_intentos: number | null;
  trabajo_max_intentos: number | null;
}

interface JobCandidateRow {
  stage?: ClaimedBookletJob['stage'];
  id: string;
  recurso_id: string;
  intentos: number;
  max_intentos: number;
}

const ACTIVE_STATUSES: ReadonlySet<BookletStatus> = new Set([
  'EN_COLA',
  'TRANSCRIBIENDO',
  'COMPARANDO',
  'GENERANDO_PDF',
]);

function addSecondsIso(baseIso: string, seconds: number): string {
  return new Date(Date.parse(baseIso) + seconds * 1000).toISOString();
}

function scheduleUnconfirmedObjectsCleanupTx(
  db: Database.Database,
  objectIds: readonly string[],
  nowIso: string,
): void {
  if (objectIds.length === 0) {
    return;
  }
  const stmt = db.prepare(
    `UPDATE objeto_privado
     SET estado = 'PENDIENTE',
         reconciliacion_en = ?
     WHERE id = ? AND estado != 'CONFIRMADO'`,
  );
  for (const objectId of objectIds) {
    stmt.run(nowIso, objectId);
  }
}

function mapSummary(row: BookletRow): BookletSummary {
  return {
    id: row.id,
    inscripcionId: row.inscripcion_id,
    version: row.version,
    estado: row.estado,
    actualizadoEn: row.actualizado_en,
  };
}

function mapDetail(
  row: BookletDetailRow,
  pages: readonly ReceivedPage[],
): BookletDetail {
  const transcription = JSON.parse(
    row.transcripcion_json,
  ) as TranscribedStep[];
  const observations = JSON.parse(
    row.observaciones_json,
  ) as Phase1Observation[];

  const issue: BookletIssue[] = [];
  if (row.incidencia_codigo && row.incidencia_mensaje) {
    const withinLimit =
      row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
        ? row.trabajo_intentos < row.trabajo_max_intentos
        : row.incidencia_reintentable === 1;
    const retryable =
      (row.estado === 'FALLIDO' || row.estado === 'REQUIERE_REVISION') &&
      row.incidencia_reintentable === 1 &&
      withinLimit;
    issue.push({
      codigo: row.incidencia_codigo,
      mensaje: row.incidencia_mensaje,
      reintentable: retryable,
    });
  }

  return {
    ...mapSummary(row),
    paginas: pages,
    transcripcion: transcription,
    observaciones: observations,
    comparedReference:
      row.referencia_version !== null &&
      row.ejercicios_referencia_json !== null &&
      row.version_cuadernillo_comparada !== null
        ? {
            referenceVersionId: row.referencia_version,
            bookletVersion: row.version_cuadernillo_comparada,
            exercises: readReferenceEntries(
              row.referencia_version,
              row.ejercicios_referencia_json,
            ),
          }
        : null,
    puntajeEstimado: row.puntaje_estimado,
    hojasCompletas: row.hojas_completas === 1,
    valoracionPorResultado: row.valoracion_resultado_json === null
      ? null : JSON.parse(row.valoracion_resultado_json) as ResultAssessment,
    puntajeMaximo: row.puntaje_maximo,
    incidencia: issue,
    informeDisponible: row.estado === 'LISTO' && row.informe_disponible === 1,
  };
}

@Injectable()
export class BookletsSqliteRepository
  implements BookletsRepositoryPort
{
  constructor(private readonly databaseService: DatabaseService) {}

  isExamOwnedByTeacher(
    teacherId: string,
    sectionId: string,
    examId: string,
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
      .get(examId, sectionId, teacherId);
    return row !== undefined;
  }

  enrollmentBelongsToSection(
    teacherId: string,
    sectionId: string,
    enrollmentId: string,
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
      .get(enrollmentId, sectionId, teacherId);
    return row !== undefined;
  }

  listBookletsByExam(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): BookletSummary[] | null {
    const db = this.databaseService.getConnection();
    if (!this.isExamOwnedByTeacher(teacherId, sectionId, examId)) {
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
      .all(examId, sectionId, teacherId) as BookletRow[];

    return rows.map(mapSummary);
  }

  getBookletDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
  ): BookletDetail | null {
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
           c.version_cuadernillo_comparada,
           c.hojas_completas,
           c.valoracion_resultado_json,
           ref.id AS referencia_version,
           ref.ejercicios_json AS ejercicios_referencia_json,
           c.incidencia_codigo,
           c.incidencia_mensaje,
           c.incidencia_reintentable,
           c.informe_disponible,
           tc.intentos AS trabajo_intentos,
           tc.max_intentos AS trabajo_max_intentos
         FROM cuadernillo c
         INNER JOIN examen ex ON ex.id = c.examen_id
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         LEFT JOIN referencia_examen ref
           ON ref.id = c.referencia_comparada_id AND ref.examen_id = c.examen_id
         LEFT JOIN trabajo_cola tc
           ON tc.recurso_id = c.id AND tc.tipo = ?
         WHERE c.id = ?
           AND c.examen_id = ?
           AND ex.paralelo_id = ?
           AND p.docente_id = ?
         LIMIT 1`,
      )
      .get(
        PROCESS_BOOKLET_JOB_TYPE,
        bookletId,
        examId,
        sectionId,
        teacherId,
      ) as BookletDetailRow | undefined;

    if (!row) {
      return null;
    }

    const pagesRows = db
      .prepare(
        `SELECT cp.numero, op.mime_type
         FROM cuadernillo_pagina cp
         INNER JOIN objeto_privado op ON op.id = cp.objeto_id
         WHERE cp.cuadernillo_id = ?
         ORDER BY cp.numero ASC`,
      )
      .all(bookletId) as Array<{
      numero: number;
      mime_type: PageMimeType;
    }>;

    const pages: ReceivedPage[] = pagesRows.map((p) => ({
      numero: p.numero,
      tipo: p.mime_type,
    }));

    return mapDetail(row, pages);
  }

  getPageMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    number: number,
  ): PageDownloadMetadata | null {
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
      .get(bookletId, examId, sectionId, teacherId, number) as
      | {
          clave_almacenamiento: string;
          mime_type: PageMimeType;
          tamano_bytes: number;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      storageKey: row.clave_almacenamiento,
      mimeType: row.mime_type,
      sizeBytes: row.tamano_bytes,
    };
  }

  findIdempotencyBooklet(
    teacherId: string,
    idempotencyKey: string,
  ): BookletIdempotencyHit | null {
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
      .get(teacherId, BOOKLET_IDEMPOTENCY_OPERATION, idempotencyKey) as
      | (BookletRow & { huella_solicitud: string })
      | undefined;

    if (!row) {
      return null;
    }

    return {
      requestFingerprint: row.huella_solicitud,
      booklet: mapSummary(row),
    };
  }

  linkIdempotencyToDeduplicatedBooklet(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly inscripcionId: string;
    readonly idempotencyKey: string;
    readonly requestFingerprint: string;
    readonly pageFingerprint: string;
    readonly nowIso: string;
  }): LinkDeduplicatedBookletResult {
    const db = this.databaseService.getConnection();
    try {
      return runImmediateTransaction(db, (): LinkDeduplicatedBookletResult => {
        const examOk = db
          .prepare(
            `SELECT 1
             FROM examen ex
             INNER JOIN paralelo p ON p.id = ex.paralelo_id
             WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
             LIMIT 1`,
          )
          .get(input.examId, input.sectionId, input.teacherId);
        if (!examOk) {
          return { result: 'NO_ENCONTRADO' };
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
            input.teacherId,
            BOOKLET_IDEMPOTENCY_OPERATION,
            input.idempotencyKey,
          ) as (BookletRow & { huella_solicitud: string }) | undefined;

        if (existingKey) {
          if (existingKey.huella_solicitud === input.requestFingerprint) {
            return {
              result: 'REPLAY',
              booklet: mapSummary(existingKey),
            };
          }
          return { result: 'CLAVE_REUTILIZADA' };
        }

        const enrollmentOk = db
          .prepare(
            'SELECT 1 FROM inscripcion WHERE id = ? AND paralelo_id = ? LIMIT 1',
          )
          .get(input.inscripcionId, input.sectionId);
        if (!enrollmentOk) {
          return { result: 'NO_ENCONTRADO' };
        }

        const duplicate = db
          .prepare(
            `SELECT id, inscripcion_id, version, estado, actualizado_en
             FROM cuadernillo
             WHERE examen_id = ? AND inscripcion_id = ? AND huella_paginas = ?
             LIMIT 1`,
          )
          .get(
            input.examId,
            input.inscripcionId,
            input.pageFingerprint,
          ) as BookletRow | undefined;

        if (!duplicate) {
          return { result: 'SIN_COINCIDENCIA' };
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
          input.teacherId,
          BOOKLET_IDEMPOTENCY_OPERATION,
          input.idempotencyKey,
          input.requestFingerprint,
          duplicate.id,
          input.nowIso,
        );

        return {
          result: 'DEDUPLICADO',
          booklet: mapSummary(duplicate),
        };
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  registerPendingObjects(
    objects: readonly RegisterPageObjectInput[],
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
        for (const item of objects) {
          stmt.run(
            item.id,
            item.storageKey,
            item.mimeType,
            item.sizeBytes,
            item.sha256,
            item.createdAt,
            item.reservationExpiresAt,
          );
        }
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  scheduleUnconfirmedObjectsCleanup(
    objectIds: readonly string[],
    nowIso: string,
  ): void {
    const db = this.databaseService.getConnection();
    try {
      runImmediateTransaction(db, () => {
        scheduleUnconfirmedObjectsCleanupTx(db, objectIds, nowIso);
      });
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  confirmBookletWithJob(
    input: ConfirmBookletWithJobInput,
  ): ConfirmBookletWithJobResult {
    const db = this.databaseService.getConnection();
    const objectIds = input.pages.map((p) => p.objectId);

    try {
      return runImmediateTransaction(
        db,
        (): ConfirmBookletWithJobResult => {
          const examOk = db
            .prepare(
              `SELECT 1
               FROM examen ex
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
               LIMIT 1`,
            )
            .get(input.examId, input.sectionId, input.teacherId);
          if (!examOk) {
            scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return { result: 'NO_ENCONTRADO' };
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
              input.teacherId,
              BOOKLET_IDEMPOTENCY_OPERATION,
              input.idempotencyKey,
            ) as (BookletRow & { huella_solicitud: string }) | undefined;

          if (existingKey) {
            scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            if (existingKey.huella_solicitud === input.requestFingerprint) {
              return {
                result: 'REPLAY',
                booklet: mapSummary(existingKey),
              };
            }
            return { result: 'CLAVE_REUTILIZADA' };
          }

          const enrollmentOk = db
            .prepare(
              'SELECT 1 FROM inscripcion WHERE id = ? AND paralelo_id = ? LIMIT 1',
            )
            .get(input.enrollmentId, input.sectionId);
          if (!enrollmentOk) {
            scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return { result: 'NO_ENCONTRADO' };
          }

          const duplicate = db
            .prepare(
              `SELECT id, inscripcion_id, version, estado, actualizado_en
               FROM cuadernillo
               WHERE examen_id = ? AND inscripcion_id = ? AND huella_paginas = ?
               LIMIT 1`,
            )
            .get(
              input.examId,
              input.enrollmentId,
              input.pageFingerprint,
            ) as BookletRow | undefined;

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
              input.teacherId,
              BOOKLET_IDEMPOTENCY_OPERATION,
              input.idempotencyKey,
              input.requestFingerprint,
              duplicate.id,
              input.nowIso,
            );
            scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return {
              result: 'DEDUPLICADO',
              booklet: mapSummary(duplicate),
            };
          }

          const placeholders = objectIds.map(() => '?').join(', ');
          const eligibleRow = db
            .prepare(
              `SELECT COUNT(*) AS total
               FROM objeto_privado
               WHERE id IN (${placeholders})
                 AND estado = 'PENDIENTE'
                 AND reconciliacion_en IS NULL
                 AND (reserva_expira_en IS NULL OR reserva_expira_en > ?)`,
            )
            .get(...objectIds, input.nowIso) as { total: number };

          if (eligibleRow.total !== objectIds.length) {
            scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return { result: 'OBJETO_EXPIRADO' };
          }

          const confirmObjStmt = db.prepare(
            `UPDATE objeto_privado
             SET estado = 'CONFIRMADO', confirmado_en = ?
             WHERE id = ?
               AND estado = 'PENDIENTE'
               AND reconciliacion_en IS NULL
               AND (reserva_expira_en IS NULL OR reserva_expira_en > ?)`,
          );
          for (const objectId of objectIds) {
            const res = confirmObjStmt.run(
              input.nowIso,
              objectId,
              input.nowIso,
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
            .get(input.examId, input.enrollmentId) as {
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
            input.bookletId,
            input.examId,
            input.enrollmentId,
            version,
            input.pageFingerprint,
            input.nowIso,
            input.nowIso,
          );
          if (input.completePages) {
            db.prepare('UPDATE cuadernillo SET hojas_completas = 1 WHERE id = ?').run(input.bookletId);
          }

          const insertPageStmt = db.prepare(
            `INSERT INTO cuadernillo_pagina (
               id,
               cuadernillo_id,
               numero,
               objeto_id,
               creado_en
             ) VALUES (?, ?, ?, ?, ?)`,
          );
          for (const page of input.pages) {
            insertPageStmt.run(
              page.id,
              input.bookletId,
              page.number,
              page.objectId,
              input.nowIso,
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
            input.teacherId,
            BOOKLET_IDEMPOTENCY_OPERATION,
            input.idempotencyKey,
            input.requestFingerprint,
            input.bookletId,
            input.nowIso,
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
            input.jobId,
            PROCESS_BOOKLET_JOB_TYPE,
            input.bookletId,
            input.maxAttempts,
            input.nowIso,
            input.nowIso,
            input.nowIso,
          );

          return {
            result: 'CREADO',
            booklet: {
              id: input.bookletId,
              inscripcionId: input.enrollmentId,
              version,
              estado: 'EN_COLA',
              actualizadoEn: input.nowIso,
            },
          };
        },
      );
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  requestRetryBooklet(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    nowIso: string,
  ): RequestBookletRetryResult {
    const db = this.databaseService.getConnection();
    try {
      return runImmediateTransaction(
        db,
        (): RequestBookletRetryResult => {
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
              PROCESS_BOOKLET_JOB_TYPE,
              bookletId,
              examId,
              sectionId,
              teacherId,
            ) as
            | (BookletRow & {
                incidencia_reintentable: number;
                trabajo_id: string | null;
                trabajo_intentos: number | null;
                trabajo_max_intentos: number | null;
                trabajo_ultimo_error: ProcessingIssueCode | null;
              })
            | undefined;

          if (!row) {
            return { result: 'NO_ENCONTRADO' };
          }

          if (ACTIVE_STATUSES.has(row.estado)) {
            return {
              result: 'ACEPTADO',
              booklet: mapSummary(row),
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
            return { result: 'REINTENTO_NO_DISPONIBLE' };
          }

          db.prepare(
            `UPDATE trabajo_cola
             SET estado = 'EN_COLA',
                 lease_token = NULL,
                 lease_expira_en = NULL,
                 disponible_en = ?,
                 actualizado_en = ?
             WHERE id = ? AND estado IN ('FALLIDO', 'REQUIERE_REVISION')`,
          ).run(nowIso, nowIso, row.trabajo_id);

          const status = row.trabajo_ultimo_error === 'COMPILACION_FALLIDA' ? 'GENERANDO_PDF' : 'EN_COLA';
          db.prepare(
            `UPDATE cuadernillo
             SET estado = ?,
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = 0,
                 actualizado_en = ?
             WHERE id = ?`,
          ).run(status, nowIso, bookletId);

          return {
            result: 'ACEPTADO',
            booklet: {
              id: row.id,
              inscripcionId: row.inscripcion_id,
              version: row.version,
              estado: status,
              actualizadoEn: nowIso,
            },
          };
        },
      );
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  claimNextBookletJob(
    nowIso: string,
    leaseSeconds: number,
    continuePipeline = false,
  ): ClaimedBookletJob | null {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): ClaimedBookletJob | null => {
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
        .all(PROCESS_BOOKLET_JOB_TYPE, nowIso) as Array<{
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
            nowIso,
            exhausted.id,
            PROCESS_BOOKLET_JOB_TYPE,
            nowIso,
          );
          if (closed.changes === 1) {
            failExhaustedBookletStmt.run(nowIso, exhausted.recurso_id);
          }
        }
      }

      const candidate = db
        .prepare(
          `SELECT id, recurso_id, intentos, max_intentos
             ${continuePipeline ? ", COALESCE(etapa_cuadernillo, 'TRANSCRIBIENDO') AS stage" : ''}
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
        .get(PROCESS_BOOKLET_JOB_TYPE, nowIso, nowIso) as
        | JobCandidateRow
        | undefined;

      if (!candidate) {
        return null;
      }

      const leaseToken = randomUUID();
      const leaseExpiresAt = addSecondsIso(nowIso, leaseSeconds);
      const nextAttempts = candidate.intentos + 1;

      const updated = db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'PROCESANDO',
               ${continuePipeline ? "etapa_cuadernillo = COALESCE(etapa_cuadernillo, 'TRANSCRIBIENDO')," : ''}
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
          nextAttempts,
          leaseToken,
          leaseExpiresAt,
          nowIso,
          candidate.id,
          nowIso,
          nowIso,
        );

      if (updated.changes !== 1) {
        return null;
      }

      const stage = candidate.stage ?? 'TRANSCRIBIENDO';
      if (stage === 'COMPARANDO') {
        // Fix the version pair in the same transaction that grants the first comparison lease.
        db.prepare(`
          UPDATE cuadernillo SET referencia_comparada_id = (
            SELECT r.id FROM referencia_examen r WHERE r.examen_id = cuadernillo.examen_id AND r.vigente = 1
          ), version_cuadernillo_comparada = version
          WHERE id = ? AND referencia_comparada_id IS NULL AND EXISTS (
            SELECT 1 FROM referencia_examen r WHERE r.examen_id = cuadernillo.examen_id AND r.vigente = 1
          )
        `).run(candidate.recurso_id);
      }
      db.prepare(
        `UPDATE cuadernillo
         SET estado = ?,
             incidencia_codigo = NULL,
             incidencia_mensaje = NULL,
             incidencia_reintentable = 0,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(stage, nowIso, candidate.recurso_id);

      const bookletRow = db
        .prepare(
          `SELECT id, examen_id, version
           FROM cuadernillo
           WHERE id = ?
           LIMIT 1`,
        )
        .get(candidate.recurso_id) as
        | { id: string; examen_id: string; version: number }
        | undefined;

      if (!bookletRow) {
        return null;
      }

      const pagesRows = db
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
        .all(bookletRow.id) as Array<{
        numero: number;
        mime_type: PageMimeType;
        clave_almacenamiento: string;
      }>;

      const pages: BookletJobPage[] = pagesRows.map((p) => ({
        number: p.numero,
        mimeType: p.mime_type,
        storageKey: p.clave_almacenamiento,
      }));

      return {
        jobId: candidate.id,
        bookletId: bookletRow.id,
        examId: bookletRow.examen_id,
        version: bookletRow.version,
        attempts: nextAttempts,
        maxAttempts: candidate.max_intentos,
        leaseToken,
        stage: stage,
        pages: pages,
      };
    });
  }

  renewBookletJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): boolean {
    const db = this.databaseService.getConnection();
    const leaseExpiresAt = addSecondsIso(nowIso, leaseSeconds);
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
        leaseExpiresAt,
        nowIso,
        jobId,
        PROCESS_BOOKLET_JOB_TYPE,
        leaseToken,
        nowIso,
      );
    return result.changes === 1;
  }

  finalizeBookletTranscription(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly examId: string;
    readonly transcripcion: readonly TranscribedStep[];
    readonly continuePipeline?: boolean;
    readonly nowIso: string;
  }): boolean {
    const db = this.databaseService.getConnection();
    return runImmediateTransaction(db, (): boolean => {
      const examRow = db
        .prepare(
          'SELECT estado_referencia, incidencia_reintentable FROM examen WHERE id = ? LIMIT 1',
        )
        .get(input.examId) as
        | { estado_referencia: ReferenceStatus; incidencia_reintentable: number }
        | undefined;

      const referenceStatus = examRow?.estado_referencia ?? 'EN_COLA';
      const terminalFailure =
        examRow?.estado_referencia === 'FALLIDA' &&
        examRow.incidencia_reintentable === 0;

      let nextStatus: BookletStatus = 'ESPERA_REFERENCIA';
      let issueCode: ProcessingIssueCode | null = null;
      let issueMessage: string | null = null;

      if (referenceStatus === 'LISTA') {
        nextStatus = 'COMPARANDO';
      } else if (referenceStatus === 'REQUIERE_REVISION' || terminalFailure) {
        nextStatus = 'REQUIERE_REVISION';
        issueCode = 'REFERENCIA_INCOMPLETA';
        issueMessage = terminalFailure
          ? TERMINAL_REFERENCE_FAILURE_MESSAGE
          : 'La solucion de referencia del examen requiere revision docente.';
      }

      const jobStatus = input.continuePipeline && nextStatus === 'COMPARANDO' ? 'EN_COLA' :
        input.continuePipeline && nextStatus === 'REQUIERE_REVISION' ? 'REQUIERE_REVISION' : 'COMPLETADO';
      const updatedJob = db.prepare(`
        UPDATE trabajo_cola SET estado = ?, lease_token = NULL, lease_expira_en = NULL,
          ultimo_error_codigo = ?, disponible_en = ?, actualizado_en = ?
          ${input.continuePipeline ? ", etapa_cuadernillo = 'COMPARANDO', intentos = 0" : ''}
        WHERE id = ? AND recurso_id = ? AND tipo = ? AND estado = 'PROCESANDO'
          AND lease_token = ? AND lease_expira_en > ?
      `).run(jobStatus, issueCode, input.nowIso, input.nowIso,
        input.jobId, input.bookletId, PROCESS_BOOKLET_JOB_TYPE, input.leaseToken, input.nowIso);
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
        nextStatus,
        JSON.stringify(input.transcripcion),
        issueCode,
        issueMessage,
        input.nowIso,
        input.bookletId,
      );

      return true;
    });
  }

  markBookletJobForReview(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly reintentable: boolean;
    readonly transcripcion?: readonly TranscribedStep[];
    readonly observaciones?: readonly Phase1Observation[];
    readonly nowIso: string;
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
          input.nowIso,
          input.jobId,
          PROCESS_BOOKLET_JOB_TYPE,
          input.leaseToken,
          input.nowIso,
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
        input.nowIso,
        input.bookletId,
      );

      return true;
    });
  }

  markBookletJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly nowIso: string;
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
          input.nowIso,
          input.jobId,
          PROCESS_BOOKLET_JOB_TYPE,
          input.leaseToken,
          input.nowIso,
        );

      if (updatedJob.changes !== 1) {
        return false;
      }

      const retryable = input.attempts < input.maxAttempts ? 1 : 0;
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
        retryable,
        input.nowIso,
        input.bookletId,
      );

      return true;
    });
  }
}
