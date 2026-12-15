import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { SqlConnection } from '../../../database/sql-connection.js';
import type {
  ProcessingIssueCode,
  BookletStatus,
  ReferenceStatus,
} from '../../../common/constants/app.constants.js';
import type { PageMimeType } from '../../../common/validation/file-magic.js';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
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
import {
  loadBookletAssessment,
  loadBookletObservations,
  loadBookletTranscription,
  replaceBookletObservations,
} from './booklet-records.helpers.js';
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
  referencia_version: string | null;
  ejercicios_referencia_json: string | null;
  hojas_completas: boolean;
  incidencia_codigo: ProcessingIssueCode | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: boolean;
  informe_disponible: boolean;
  trabajo_intentos: number | null;
  trabajo_max_intentos: number | null;
}

interface JobCandidateRow {
  stage?: ClaimedBookletJob['stage'];
  id: string;
  cuadernillo_id: string;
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

async function scheduleUnconfirmedObjectsCleanupTx(
  db: SqlConnection,
  objectIds: readonly string[],
  nowIso: string,
): Promise<void> {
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
    await stmt.run(nowIso, objectId);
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
  transcription: readonly TranscribedStep[],
  observations: readonly Phase1Observation[],
  assessment: ResultAssessment | null,
): BookletDetail {
  const issue: BookletIssue[] = [];
  if (row.incidencia_codigo && row.incidencia_mensaje) {
    const withinLimit =
      row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
        ? row.trabajo_intentos < row.trabajo_max_intentos
        : row.incidencia_reintentable;
    const retryable =
      (row.estado === 'FALLIDO' || row.estado === 'REQUIERE_REVISION') &&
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
    paginas: pages,
    transcripcion: transcription,
    observaciones: observations,
    comparedReference:
      row.referencia_version !== null && row.ejercicios_referencia_json !== null
        ? {
            referenceVersionId: row.referencia_version,
            bookletVersion: row.version,
            exercises: readReferenceEntries(
              row.referencia_version,
              row.ejercicios_referencia_json,
            ),
          }
        : null,
    puntajeEstimado: row.puntaje_estimado,
    hojasCompletas: row.hojas_completas,
    valoracionPorResultado: assessment,
    puntajeMaximo: row.puntaje_maximo,
    incidencia: issue,
    informeDisponible: row.estado === 'LISTO' && row.informe_disponible,
  };
}

@Injectable()
export class BookletsPostgresRepository
  implements BookletsRepositoryPort
{
  constructor(private readonly databaseService: DatabaseService) {}

  async isExamOwnedByTeacher(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const row = await db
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

  async enrollmentBelongsToSection(
    teacherId: string,
    sectionId: string,
    enrollmentId: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const row = await db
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

  async listBookletsByExam(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<BookletSummary[] | null> {
    const db = this.databaseService.sql;
    if (!(await this.isExamOwnedByTeacher(teacherId, sectionId, examId))) {
      return null;
    }

    const rows = (await db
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
      .all(examId, sectionId, teacherId)) as BookletRow[];

    return rows.map(mapSummary);
  }

  async getBookletDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
  ): Promise<BookletDetail | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `SELECT
           c.id,
           c.inscripcion_id,
           c.version,
           c.estado,
           c.actualizado_en,
           c.puntaje_estimado,
           ex.puntaje_maximo,
           c.hojas_completas,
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
           ON tc.cuadernillo_id = c.id AND tc.tipo = ?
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
      )) as BookletDetailRow | undefined;

    if (!row) {
      return null;
    }

    const pagesRows = (await db
      .prepare(
        `SELECT cp.numero, op.mime_type
         FROM cuadernillo_pagina cp
         INNER JOIN objeto_privado op ON op.id = cp.objeto_id
         WHERE cp.cuadernillo_id = ?
         ORDER BY cp.numero ASC`,
      )
      .all(bookletId)) as Array<{
      numero: number;
      mime_type: PageMimeType;
    }>;

    const pages: ReceivedPage[] = pagesRows.map((p) => ({
      numero: p.numero,
      tipo: p.mime_type,
    }));

    const [transcription, observations, assessment] = await Promise.all([
      loadBookletTranscription(db, bookletId),
      loadBookletObservations(db, bookletId),
      loadBookletAssessment(db, {
        bookletId,
        referenceVersionId: row.referencia_version,
        bookletVersion: row.version,
        examMaximum: row.puntaje_maximo,
      }),
    ]);

    return mapDetail(row, pages, transcription, observations, assessment);
  }

  async getPageMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    number: number,
  ): Promise<PageDownloadMetadata | null> {
    const db = this.databaseService.sql;
    const row = (await db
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
      .get(bookletId, examId, sectionId, teacherId, number)) as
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

  async findIdempotencyBooklet(
    teacherId: string,
    idempotencyKey: string,
  ): Promise<BookletIdempotencyHit | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `SELECT
           ci.huella_solicitud,
           c.id,
           c.inscripcion_id,
           c.version,
           c.estado,
           c.actualizado_en
         FROM clave_idempotencia ci
         INNER JOIN cuadernillo c ON c.id = ci.cuadernillo_id
         WHERE ci.docente_id = ?
           AND ci.tipo_operacion = ?
           AND ci.clave = ?
         LIMIT 1`,
      )
      .get(teacherId, BOOKLET_IDEMPOTENCY_OPERATION, idempotencyKey)) as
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

  async linkIdempotencyToDeduplicatedBooklet(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly inscripcionId: string;
    readonly idempotencyKey: string;
    readonly requestFingerprint: string;
    readonly pageFingerprint: string;
    readonly nowIso: string;
  }): Promise<LinkDeduplicatedBookletResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<LinkDeduplicatedBookletResult> => {
        const examOk = await db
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

        const existingKey = (await db
          .prepare(
            `SELECT
               ci.huella_solicitud,
               c.id,
               c.inscripcion_id,
               c.version,
               c.estado,
               c.actualizado_en
             FROM clave_idempotencia ci
             INNER JOIN cuadernillo c ON c.id = ci.cuadernillo_id
             WHERE ci.docente_id = ?
               AND ci.tipo_operacion = ?
               AND ci.clave = ?
             LIMIT 1`,
          )
          .get(
            input.teacherId,
            BOOKLET_IDEMPOTENCY_OPERATION,
            input.idempotencyKey,
          )) as (BookletRow & { huella_solicitud: string }) | undefined;

        if (existingKey) {
          if (existingKey.huella_solicitud === input.requestFingerprint) {
            return {
              result: 'REPLAY',
              booklet: mapSummary(existingKey),
            };
          }
          return { result: 'CLAVE_REUTILIZADA' };
        }

        const enrollmentOk = await db
          .prepare(
            'SELECT 1 FROM inscripcion WHERE id = ? AND paralelo_id = ? LIMIT 1',
          )
          .get(input.inscripcionId, input.sectionId);
        if (!enrollmentOk) {
          return { result: 'NO_ENCONTRADO' };
        }

        const duplicate = (await db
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
          )) as BookletRow | undefined;

        if (!duplicate) {
          return { result: 'SIN_COINCIDENCIA' };
        }

        await db.prepare(
          `INSERT INTO clave_idempotencia (
             docente_id,
             tipo_operacion,
             clave,
             huella_solicitud,
             cuadernillo_id,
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
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async registerPendingObjects(
    objects: readonly RegisterPageObjectInput[],
  ): Promise<void> {
    const db = this.databaseService.sql;
    try {
      await db.transaction(async () => {
        const stmt = db.prepare(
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
             reconciliacion_en,
             reserva_expira_en
           ) VALUES (?, 'PAGINA_CUADERNILLO', ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL, ?)`,
        );
        for (const item of objects) {
          await stmt.run(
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
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async scheduleUnconfirmedObjectsCleanup(
    objectIds: readonly string[],
    nowIso: string,
  ): Promise<void> {
    const db = this.databaseService.sql;
    try {
      await db.transaction(async () => {
        await scheduleUnconfirmedObjectsCleanupTx(db, objectIds, nowIso);
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async confirmBookletWithJob(
    input: ConfirmBookletWithJobInput,
  ): Promise<ConfirmBookletWithJobResult> {
    const db = this.databaseService.sql;
    const objectIds = input.pages.map((p) => p.objectId);

    try {
      return await db.transaction(async (): Promise<ConfirmBookletWithJobResult> => {
          const examOk = await db
            .prepare(
              `SELECT 1
               FROM examen ex
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               WHERE ex.id = ? AND ex.paralelo_id = ? AND p.docente_id = ?
               LIMIT 1`,
            )
            .get(input.examId, input.sectionId, input.teacherId);
          if (!examOk) {
            await scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return { result: 'NO_ENCONTRADO' };
          }

          const existingKey = (await db
            .prepare(
              `SELECT
                 ci.huella_solicitud,
                 c.id,
                 c.inscripcion_id,
                 c.version,
                 c.estado,
                 c.actualizado_en
               FROM clave_idempotencia ci
               INNER JOIN cuadernillo c ON c.id = ci.cuadernillo_id
               WHERE ci.docente_id = ?
                 AND ci.tipo_operacion = ?
                 AND ci.clave = ?
               LIMIT 1`,
            )
            .get(
              input.teacherId,
              BOOKLET_IDEMPOTENCY_OPERATION,
              input.idempotencyKey,
            )) as (BookletRow & { huella_solicitud: string }) | undefined;

          if (existingKey) {
            await scheduleUnconfirmedObjectsCleanupTx(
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

          const enrollmentOk = await db
            .prepare(
              'SELECT 1 FROM inscripcion WHERE id = ? AND paralelo_id = ? FOR UPDATE',
            )
            .get(input.enrollmentId, input.sectionId);
          if (!enrollmentOk) {
            await scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return { result: 'NO_ENCONTRADO' };
          }

          const duplicate = (await db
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
            )) as BookletRow | undefined;

          if (duplicate) {
            await db.prepare(
              `INSERT INTO clave_idempotencia (
                 docente_id,
                 tipo_operacion,
                 clave,
                 huella_solicitud,
                 cuadernillo_id,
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
            await scheduleUnconfirmedObjectsCleanupTx(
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
          const eligibleRow = (await db
            .prepare(
              `SELECT COUNT(*) AS total
               FROM objeto_privado
               WHERE id IN (${placeholders})
                 AND estado = 'PENDIENTE'
                 AND reconciliacion_en IS NULL
                 AND (reserva_expira_en IS NULL OR reserva_expira_en > ?)`,
            )
            .get(...objectIds, input.nowIso)) as { total: number };

          if (eligibleRow.total !== objectIds.length) {
            await scheduleUnconfirmedObjectsCleanupTx(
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
            const res = await confirmObjStmt.run(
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

          const versionRow = (await db
            .prepare(
              `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
               FROM cuadernillo
               WHERE examen_id = ? AND inscripcion_id = ?`,
            )
            .get(input.examId, input.enrollmentId)) as {
            next_version: number;
          };
          const version = versionRow.next_version;

          await db.prepare(
            `INSERT INTO cuadernillo (
               id,
               paralelo_id,
               examen_id,
               inscripcion_id,
               version,
               huella_paginas,
               estado,
               puntaje_estimado,
               incidencia_codigo,
               incidencia_mensaje,
               incidencia_reintentable,
               informe_disponible,
               hojas_completas,
               creado_en,
               actualizado_en
             ) VALUES (?, ?, ?, ?, ?, ?, 'EN_COLA', NULL, NULL, NULL, FALSE, FALSE, ?, ?, ?)`,
          ).run(
            input.bookletId,
            input.sectionId,
            input.examId,
            input.enrollmentId,
            version,
            input.pageFingerprint,
            input.completePages,
            input.nowIso,
            input.nowIso,
          );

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
            await insertPageStmt.run(
              page.id,
              input.bookletId,
              page.number,
              page.objectId,
              input.nowIso,
            );
          }

          await db.prepare(
            `INSERT INTO clave_idempotencia (
               docente_id,
               tipo_operacion,
               clave,
               huella_solicitud,
               cuadernillo_id,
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

          await db.prepare(
            `INSERT INTO trabajo_cola (
               id,
               tipo,
               cuadernillo_id,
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
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async requestRetryBooklet(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    nowIso: string,
  ): Promise<RequestBookletRetryResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<RequestBookletRetryResult> => {
          const row = (await db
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
                 ON tc.cuadernillo_id = c.id AND tc.tipo = ?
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
            )) as
            | (BookletRow & {
                incidencia_reintentable: boolean;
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
             WHERE id = ? AND estado IN ('FALLIDO', 'REQUIERE_REVISION')`,
          ).run(nowIso, nowIso, row.trabajo_id);

          const status = row.trabajo_ultimo_error === 'COMPILACION_FALLIDA' ? 'GENERANDO_PDF' : 'EN_COLA';
          await db.prepare(
            `UPDATE cuadernillo
             SET estado = ?,
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = FALSE,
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
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new BookletDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async claimNextBookletJob(
    nowIso: string,
    leaseSeconds: number,
    continuePipeline = false,
  ): Promise<ClaimedBookletJob | null> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<ClaimedBookletJob | null> => {
      const exhaustedJobs = (await db
        .prepare(
          `SELECT id, cuadernillo_id
           FROM trabajo_cola
           WHERE tipo = ?
             AND estado = 'PROCESANDO'
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en <= ?
             AND intentos >= max_intentos
           FOR UPDATE SKIP LOCKED`,
        )
        .all(PROCESS_BOOKLET_JOB_TYPE, nowIso)) as Array<{
        id: string;
        cuadernillo_id: string;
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
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ? AND estado != 'LISTO'`,
        );

        for (const exhausted of exhaustedJobs) {
          const closed = await failExhaustedJobStmt.run(
            nowIso,
            exhausted.id,
            PROCESS_BOOKLET_JOB_TYPE,
            nowIso,
          );
          if (closed.changes === 1) {
            await failExhaustedBookletStmt.run(nowIso, exhausted.cuadernillo_id);
          }
        }
      }

      const candidate = (await db
        .prepare(
          `SELECT id, cuadernillo_id, intentos, max_intentos
             ${continuePipeline ? ", COALESCE(etapa_cuadernillo, 'TRANSCRIBIENDO') AS stage" : ''}
           FROM trabajo_cola
           WHERE tipo = ?
             AND intentos < max_intentos
             AND (
               (estado = 'EN_COLA' AND disponible_en <= ?)
               OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
             )
           ORDER BY creado_en ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1`,
        )
        .get(PROCESS_BOOKLET_JOB_TYPE, nowIso, nowIso)) as
        | JobCandidateRow
        | undefined;

      if (!candidate) {
        return null;
      }

      const leaseToken = randomUUID();
      const leaseExpiresAt = addSecondsIso(nowIso, leaseSeconds);
      const nextAttempts = candidate.intentos + 1;

      const updated = await db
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
        // Fix the reference version in the same transaction that grants the first comparison lease.
        await db.prepare(`
          UPDATE cuadernillo SET referencia_comparada_id = (
            SELECT r.id FROM referencia_examen r WHERE r.examen_id = cuadernillo.examen_id AND r.vigente = TRUE
          )
          WHERE id = ? AND referencia_comparada_id IS NULL AND EXISTS (
            SELECT 1 FROM referencia_examen r WHERE r.examen_id = cuadernillo.examen_id AND r.vigente = TRUE
          )
        `).run(candidate.cuadernillo_id);
      }
      await db.prepare(
        `UPDATE cuadernillo
         SET estado = ?,
             incidencia_codigo = NULL,
             incidencia_mensaje = NULL,
             incidencia_reintentable = FALSE,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(stage, nowIso, candidate.cuadernillo_id);

      const bookletRow = (await db
        .prepare(
          `SELECT id, examen_id, version
           FROM cuadernillo
           WHERE id = ?
           LIMIT 1`,
        )
        .get(candidate.cuadernillo_id)) as
        | { id: string; examen_id: string; version: number }
        | undefined;

      if (!bookletRow) {
        return null;
      }

      const pagesRows = (await db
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
        .all(bookletRow.id)) as Array<{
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

  async renewBookletJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const leaseExpiresAt = addSecondsIso(nowIso, leaseSeconds);
    const result = await db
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

  async finalizeBookletTranscription(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly examId: string;
    readonly transcripcion: readonly TranscribedStep[];
    readonly continuePipeline?: boolean;
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      const examRow = (await db
        .prepare(
          'SELECT estado_referencia, incidencia_reintentable FROM examen WHERE id = ? LIMIT 1',
        )
        .get(input.examId)) as
        | { estado_referencia: ReferenceStatus; incidencia_reintentable: boolean }
        | undefined;

      const referenceStatus = examRow?.estado_referencia ?? 'EN_COLA';
      const terminalFailure =
        examRow?.estado_referencia === 'FALLIDA' &&
        !examRow.incidencia_reintentable;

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
      const updatedJob = await db.prepare(`
        UPDATE trabajo_cola SET estado = ?, lease_token = NULL, lease_expira_en = NULL,
          ultimo_error_codigo = ?, disponible_en = ?, actualizado_en = ?
          ${input.continuePipeline ? ", etapa_cuadernillo = 'COMPARANDO', intentos = 0" : ''}
        WHERE id = ? AND cuadernillo_id = ? AND tipo = ? AND estado = 'PROCESANDO'
          AND lease_token = ? AND lease_expira_en > ?
      `).run(jobStatus, issueCode, input.nowIso, input.nowIso,
        input.jobId, input.bookletId, PROCESS_BOOKLET_JOB_TYPE, input.leaseToken, input.nowIso);
      if (updatedJob.changes !== 1) return false;

      await db.prepare(
        `UPDATE cuadernillo
         SET estado = ?,
             incidencia_codigo = ?,
             incidencia_mensaje = ?,
             incidencia_reintentable = FALSE,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(
        nextStatus,
        issueCode,
        issueMessage,
        input.nowIso,
        input.bookletId,
      );

      return true;
    });
  }

  async markBookletJobForReview(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly reintentable: boolean;
    readonly transcripcion?: readonly TranscribedStep[];
    readonly observaciones?: readonly Phase1Observation[];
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

      await db.prepare(
        `UPDATE cuadernillo
         SET estado = 'REQUIERE_REVISION',
             incidencia_codigo = ?,
             incidencia_mensaje = ?,
             incidencia_reintentable = ?,
             actualizado_en = ?
         WHERE id = ? AND estado != 'LISTO'`,
      ).run(
        input.codigo,
        input.mensaje,
        input.reintentable,
        input.nowIso,
        input.bookletId,
      );

      if (input.observaciones !== undefined) {
        await replaceBookletObservations(db, input.bookletId, input.observaciones);
      }

      return true;
    });
  }

  async markBookletJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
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

      const retryable = input.attempts < input.maxAttempts;
      await db.prepare(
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
