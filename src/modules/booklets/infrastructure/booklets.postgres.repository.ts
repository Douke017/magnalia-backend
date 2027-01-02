import { BookletNotFoundError, BookletRemovalConflictError } from '../application/types/booklets.types.js';
import { editableBooklet, rubricAvailable } from './booklet-review.sql.js';
import { correctStoredReading } from './reading-correction.js';
import type { ReadingCorrection } from '../application/types/booklets.types.js';
import { requireProcessingTerm } from '../../../database/processing-term.js';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  BookletStatus,
  ProcessingIssueCode,
} from '../../../common/constants/app.constants.js';
import type { PageMimeType } from '../../../common/validation/file-magic.js';
import { TERMINAL_REFERENCE_FAILURE_MESSAGE } from '../../../database/booklet-reference-resume.js';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import { ArtifactCache } from '../../../storage/artifact-cache.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import type {
  BookletIdempotencyHit,
  BookletJobPage,
  BookletsRepositoryPort,
  ClaimedBookletJob,
  ConfirmBookletWithJobInput,
  ConfirmBookletWithJobResult,
  LinkDeduplicatedBookletResult,
  RegisterPageObjectInput,
  RequestBookletRetryResult,
} from '../application/ports/booklets-repository.port.js';
import {
  BOOKLET_IDEMPOTENCY_OPERATION,
  BookletDependencyUnavailableError,
  type BookletDetail,
  type BookletIssue,
  type BookletSummary,
  type PageDownloadMetadata,
  type Phase1Observation,
  PROCESS_BOOKLET_JOB_TYPE,
  type ReceivedPage,
  type ResultAssessment,
  type TranscribedStep,
} from '../application/types/booklets.types.js';
import {
  type BookletProcessState,
  type BookletReportState,
  reviewScore,
  loadBookletAssessment,
  loadBookletStepsAndObservations,
  loadExamReferenceEntries,
  projectBookletStatus,
  replaceBookletDevelopmentSteps,
} from './booklet-records.helpers.js';

const waitingForRubric = `(c.estado_proceso='VERIFICANDO' AND NOT ${rubricAvailable}) AS espera_rubrica`;

const unreviewedBooklet = `(c.confirmado_en IS NULL
  AND NOT EXISTS (SELECT 1 FROM valoracion_ejercicio v WHERE v.cuadernillo_id=c.id AND v.accion_docente IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM paso_desarrollo pd WHERE pd.cuadernillo_id=c.id AND pd.latex_corregido_docente IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM envio_informe ei WHERE ei.cuadernillo_id=c.id))`;

// Shared between the list and the locked write. The list is only an indication.
const removableBooklet = `(
  ex.estado_ciclo = 'ABIERTO' AND s.vigente
  AND c.estado_proceso IN ('FALLIDO', 'POR_CONFIRMAR')
  AND c.estado_informe <> 'PENDIENTE' AND ${unreviewedBooklet}
  AND NOT EXISTS (SELECT 1 FROM trabajo_cola t WHERE
    ((t.referencia_entidad_id = c.id AND destino_trabajo(t.tipo)='cuadernillo')
     OR (t.referencia_entidad_id = ex.id AND t.tipo = 'RECALIFICAR_EXAMEN'))
    AND t.estado NOT IN ('FALLIDO','COMPLETADO'))
)`;

interface BookletRow {
  espera_rubrica?: boolean;
  puede_eliminar?: boolean;
  id: string;
  inscripcion_id: string;
  version: number;
  estado_proceso: BookletProcessState;
  estado_informe: BookletReportState;
  actualizado_en: string;
}

interface BookletDetailRow extends BookletRow {
  editable: boolean;
  examen_id: string;
  puntaje_propuesto: number | null;
  puntaje_confirmado: number | null;
  puntaje_total: number | null;
  referencia_version_comparada: string | null;
  hojas_completas: boolean;
  incidencia_codigo: ProcessingIssueCode | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: boolean;
  informe_objeto_id: string | null;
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

type DbExamReferenceStatus =
  | 'EN_COLA'
  | 'PROCESANDO'
  | 'POR_CONFIRMAR'
  | 'CONFIRMADA'
  | 'FALLIDA';

const ACTIVE_STATUSES: ReadonlySet<BookletStatus> = new Set([
  'EN_COLA',
  'TRANSCRIBIENDO',
  'ESPERA_RUBRICA',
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

async function scheduleSupersededConfirmedObjectsCleanupTx(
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
         reconciliacion_en = ?,
         reserva_expira_en = ?
     WHERE id = ?
       AND NOT EXISTS (SELECT 1 FROM cuadernillo_pagina cp WHERE cp.objeto_imagen_id=objeto_privado.id OR cp.transcripcion_objeto_id=objeto_privado.id)
       AND NOT EXISTS (SELECT 1 FROM cuadernillo c WHERE c.informe_objeto_id=objeto_privado.id)
       AND NOT EXISTS (
         SELECT 1 FROM envio_informe ei WHERE ei.informe_objeto_id = objeto_privado.id
       )`,
  );
  for (const objectId of objectIds) {
    await stmt.run(nowIso, nowIso, objectId);
  }
}

function mapSummary(row: BookletRow): BookletSummary {
  return {
    id: row.id,
    inscripcionId: row.inscripcion_id,
    ...(row.puede_eliminar !== undefined ? {puedeEliminar: row.puede_eliminar} : {}),
    version: row.version,
    estado: row.espera_rubrica ? 'ESPERA_RUBRICA' : projectBookletStatus(row.estado_proceso, row.estado_informe),
    actualizadoEn: row.actualizado_en,
  };
}

function mapDetail(
  row: BookletDetailRow,
  pages: readonly ReceivedPage[],
  transcription: readonly TranscribedStep[],
  observations: readonly Phase1Observation[],
  assessment: ResultAssessment | null,
  comparedExercises: readonly ReferenceEntry[] | null,
): BookletDetail {
  const summary = mapSummary(row);
  const issue: BookletIssue[] = [];
  if (row.incidencia_codigo && row.incidencia_mensaje) {
    const withinLimit =
      row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
        ? row.trabajo_intentos < row.trabajo_max_intentos
        : row.incidencia_reintentable;
    const retryable =
      (summary.estado === 'FALLIDO' ||
        summary.estado === 'REQUIERE_REVISION') &&
      row.incidencia_reintentable &&
      withinLimit;
    issue.push({
      codigo: row.incidencia_codigo,
      mensaje: row.incidencia_mensaje,
      reintentable: retryable,
    });
  }

  return {
    ...summary,
    puedeCorregir: row.editable === true,
    paginas: pages,
    transcripcion: row.editable ? transcription : transcription.map(step => ({...step,pasoId:undefined})),
    observaciones: observations,
    comparedReference:
      row.referencia_version_comparada !== null && comparedExercises !== null
        ? {
            referenceVersionId: row.referencia_version_comparada,
            bookletVersion: row.version,
            exercises: comparedExercises,
          }
        : null,
    puntajeEstimado: row.puntaje_confirmado ?? reviewScore(assessment, row.puntaje_propuesto),
    hojasCompletas: row.hojas_completas,
    valoracionPorResultado: assessment,
    puntajeMaximo: row.puntaje_total,
    incidencia: issue,
    informeDisponible:
      summary.estado === 'LISTO' &&
      row.estado_informe === 'LISTO' &&
      row.informe_objeto_id !== null,
  };
}

@Injectable()
export class BookletsPostgresRepository implements BookletsRepositoryPort {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly artifactCache: ArtifactCache,
  ) {}

  async removeBooklet(teacherId: string, sectionId: string, examId: string, bookletId: string, updatedAt: string): Promise<void> {
    const db = this.databaseService.sql;
    await db.transaction(async () => {
      const current = await db.prepare<[string,string,string,string],{actualizado_en:string; puede_eliminar:boolean}>(
        `SELECT c.actualizado_en, ${removableBooklet} AS puede_eliminar
         FROM cuadernillo c JOIN examen ex ON ex.id=c.examen_id
         JOIN paralelo p ON p.id=ex.paralelo_id JOIN semestre s ON s.id=p.semestre_id
         JOIN docente_materia dm ON dm.id=p.docente_materia_id
         WHERE c.id=? AND ex.id=? AND p.id=? AND dm.docente_id=?
         FOR UPDATE OF c,ex FOR SHARE OF s`
      ).get(bookletId,examId,sectionId,teacherId);
      if (!current) throw new BookletNotFoundError();
      if (!current.puede_eliminar || Date.parse(current.actualizado_en)!==Date.parse(updatedAt)) {
        throw new BookletRemovalConflictError();
      }
      const objects = await db.prepare<[string,string,string],{id:string}>(
        `SELECT objeto_imagen_id AS id FROM cuadernillo_pagina WHERE cuadernillo_id=?
         UNION SELECT transcripcion_objeto_id FROM cuadernillo_pagina WHERE cuadernillo_id=? AND transcripcion_objeto_id IS NOT NULL
         UNION SELECT informe_objeto_id FROM cuadernillo WHERE id=? AND informe_objeto_id IS NOT NULL`
      ).all(bookletId,bookletId,bookletId);
      await db.prepare(`DELETE FROM trabajo_cola WHERE referencia_entidad_id=?
          AND destino_trabajo(tipo)='cuadernillo' AND estado IN ('COMPLETADO','FALLIDO')`).run(bookletId);
      await db.prepare(`DELETE FROM clave_idempotencia WHERE recurso_id=? AND destino_operacion(tipo_operacion)='cuadernillo'`).run(bookletId);
      await db.prepare('DELETE FROM cuadernillo WHERE id=?').run(bookletId);
      // Reserve cleanup only after all cascades succeed. No remote calls inside this transaction.
      await scheduleSupersededConfirmedObjectsCleanupTx(db,objects.map(row=>row.id),new Date().toISOString());
    });
  }

  correctReading(teacherId:string,sectionId:string,examId:string,bookletId:string,change:ReadingCorrection) {
    return correctStoredReading(this.databaseService.sql,teacherId,sectionId,examId,bookletId,change);
  }

  requireCurrentTerm(scope: { sectionId: string } | { examId: string }): Promise<void> {
    return requireProcessingTerm(this.databaseService.sql, scope);
  }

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
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         WHERE ex.id = ? AND ex.paralelo_id = ? AND dm.docente_id = ?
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
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         WHERE ins.id = ? AND ins.paralelo_id = ? AND dm.docente_id = ?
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
           ${waitingForRubric},
           c.estado_proceso,
           c.estado_informe,
           c.actualizado_en,
           ${removableBooklet} AS puede_eliminar
         FROM cuadernillo c
         INNER JOIN examen ex ON ex.id = c.examen_id
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         JOIN semestre s ON s.id=p.semestre_id
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         WHERE c.examen_id = ? AND ex.paralelo_id = ? AND dm.docente_id = ?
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
           c.examen_id,
           ${editableBooklet} AS editable,
           c.inscripcion_id,
           c.version,
           ${waitingForRubric},
           c.estado_proceso,
           c.estado_informe,
           c.actualizado_en,
           c.puntaje_propuesto,
           c.puntaje_confirmado,
           ex.puntaje_total,
           c.hojas_completas,
           c.referencia_version_comparada,
           c.incidencia_codigo,
           c.incidencia_mensaje,
           c.incidencia_reintentable,
           c.informe_objeto_id,
           tc.intentos AS trabajo_intentos,
           tc.max_intentos AS trabajo_max_intentos
         FROM cuadernillo c
         INNER JOIN examen ex ON ex.id = c.examen_id
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         LEFT JOIN LATERAL (
           SELECT intentos, max_intentos
           FROM trabajo_cola
           WHERE referencia_entidad_id = c.id AND tipo = ?
           ORDER BY creado_en DESC
           LIMIT 1
         ) tc ON TRUE
         WHERE c.id = ?
           AND c.examen_id = ?
           AND ex.paralelo_id = ?
           AND dm.docente_id = ?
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
         INNER JOIN objeto_privado op ON op.id = cp.objeto_imagen_id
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

    const [stepsAndObs, assessment, referenceData] = await Promise.all([
      loadBookletStepsAndObservations(db, this.artifactCache, bookletId),
      loadBookletAssessment(db, {
        bookletId,
        referenceVersionId: row.referencia_version_comparada,
        bookletVersion: row.version,
        examMaximum: row.puntaje_total,
      }),
      row.referencia_version_comparada !== null
        ? loadExamReferenceEntries(db, this.artifactCache, row.examen_id, row.referencia_version_comparada)
        : Promise.resolve(null),
    ]);

    return mapDetail(
      row,
      pages,
      stepsAndObs.transcription,
      stepsAndObs.observations,
      assessment,
      referenceData?.entries.length ? referenceData.entries : null,
    );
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
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         INNER JOIN objeto_privado op ON op.id = cp.objeto_imagen_id
         WHERE c.id = ?
           AND c.examen_id = ?
           AND ex.paralelo_id = ?
           AND dm.docente_id = ?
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
           ${waitingForRubric},
           c.estado_proceso,
           c.estado_informe,
           c.actualizado_en
         FROM clave_idempotencia ci
         INNER JOIN cuadernillo c ON c.id = ci.recurso_id
         WHERE ci.docente_id = ?
           AND ci.tipo_operacion = ?
           AND ci.clave = ?
           AND ci.expira_en > NOW()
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
      return await db.transaction(
        async (): Promise<LinkDeduplicatedBookletResult> => {
          const examOk = await db
            .prepare(
              `SELECT 1
               FROM examen ex
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
               WHERE ex.id = ? AND ex.paralelo_id = ? AND dm.docente_id = ?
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
                 ${waitingForRubric},
                 c.estado_proceso,
                 c.estado_informe,
                 c.actualizado_en
               FROM clave_idempotencia ci
               INNER JOIN cuadernillo c ON c.id = ci.recurso_id
               WHERE ci.docente_id = ?
                 AND ci.tipo_operacion = ?
                 AND ci.clave = ?
                 AND ci.expira_en > NOW()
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
              `SELECT id, inscripcion_id, version, estado_proceso, estado_informe, actualizado_en, ${waitingForRubric}
               FROM cuadernillo c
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

          await db
            .prepare(
              `INSERT INTO clave_idempotencia (
                 docente_id,
                 tipo_operacion,
                 clave,
                 huella_solicitud,
                 recurso_id,
                 creado_en
               ) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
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
           ) VALUES (?, 'PAGINA_ANONIMIZADA', ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL, ?)`,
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
      return await db.transaction(
        async (): Promise<ConfirmBookletWithJobResult> => {
          const examRow = (await db
            .prepare(
              `SELECT ex.estado_ciclo
               FROM examen ex
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
               WHERE ex.id = ? AND ex.paralelo_id = ? AND dm.docente_id = ?
               FOR SHARE OF ex
               LIMIT 1`,
            )
            .get(input.examId, input.sectionId, input.teacherId)) as
            | { estado_ciclo: string }
            | undefined;

          if (!examRow) {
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
                 ${waitingForRubric},
                 c.estado_proceso,
                 c.estado_informe,
                 c.actualizado_en
               FROM clave_idempotencia ci
               INNER JOIN cuadernillo c ON c.id = ci.recurso_id
               WHERE ci.docente_id = ?
                 AND ci.tipo_operacion = ?
                 AND ci.clave = ?
                 AND ci.expira_en > NOW()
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

          await requireProcessingTerm(db, { examId: input.examId }, true);
          if (examRow.estado_ciclo !== 'ABIERTO') {
            await scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return { result: 'CICLO_CERRADO' };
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

          const existingBooklet = (await db
            .prepare(
              `SELECT
                 id,
                 inscripcion_id,
                 version,
                 huella_paginas,
                 ${waitingForRubric},
                 estado_proceso,
                 estado_informe,
                 informe_objeto_id,
                 actualizado_en
               FROM cuadernillo c
               WHERE examen_id = ? AND inscripcion_id = ?
               FOR UPDATE`,
            )
            .get(input.examId, input.enrollmentId)) as
            | (BookletRow & {
                huella_paginas: string;
                informe_objeto_id: string | null;
              })
            | undefined;

          if (
            existingBooklet &&
            existingBooklet.huella_paginas === input.pageFingerprint
          ) {
            await db
              .prepare(
                `INSERT INTO clave_idempotencia (
                   docente_id,
                   tipo_operacion,
                   clave,
                   huella_solicitud,
                   recurso_id,
                   creado_en
                 ) VALUES (?, ?, ?, ?, ?, ?)`,
              )
              .run(
                input.teacherId,
                BOOKLET_IDEMPOTENCY_OPERATION,
                input.idempotencyKey,
                input.requestFingerprint,
                existingBooklet.id,
                input.nowIso,
              );
            await scheduleUnconfirmedObjectsCleanupTx(
              db,
              objectIds,
              input.nowIso,
            );
            return {
              result: 'DEDUPLICADO',
              booklet: mapSummary(existingBooklet),
            };
          }

          // An identical retry above is harmless. Different pages must never erase a teacher's work.
          if (existingBooklet) {
            const unreviewed = await db.prepare(
              `SELECT 1 FROM cuadernillo c WHERE c.id=? AND ${unreviewedBooklet}`,
            ).get(existingBooklet.id);
            if (!unreviewed) {
              await scheduleUnconfirmedObjectsCleanupTx(db, objectIds, input.nowIso);
              return {result: 'REVISION_PROTEGIDA'};
            }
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

          let effectiveBookletId = input.bookletId;
          let version = 1;

          if (existingBooklet) {
            effectiveBookletId = existingBooklet.id;
            version = existingBooklet.version + 1;

            const oldPageObjects = (await db
              .prepare(
                `SELECT objeto_imagen_id, transcripcion_objeto_id
                 FROM cuadernillo_pagina
                 WHERE cuadernillo_id = ?`,
              )
              .all(existingBooklet.id)) as Array<{
              objeto_imagen_id: string;
              transcripcion_objeto_id: string | null;
            }>;

            const supersededObjectIds: string[] = [];
            if (existingBooklet.informe_objeto_id) {
              supersededObjectIds.push(existingBooklet.informe_objeto_id);
            }
            for (const oldPage of oldPageObjects) {
              supersededObjectIds.push(oldPage.objeto_imagen_id);
              if (oldPage.transcripcion_objeto_id) {
                supersededObjectIds.push(oldPage.transcripcion_objeto_id);
              }
            }

            await db
              .prepare(
                `UPDATE cuadernillo
                 SET version = ?,
                     huella_paginas = ?,
                     hojas_completas = ?,
                     estado_proceso = 'EN_COLA',
                     referencia_version_comparada = NULL,
                     rubrica_objeto_comparada_id = NULL,
                     modelo_comparacion = NULL,
                     puntaje_propuesto = NULL,
                     puntaje_confirmado = NULL,
                     confirmado_por = NULL,
                     confirmado_en = NULL,
                     informe_objeto_id = NULL,
                     estado_informe = 'SIN_GENERAR',
                     incidencia_codigo = NULL,
                     incidencia_mensaje = NULL,
                     incidencia_reintentable = FALSE,
                     actualizado_en = ?
                 WHERE id = ?`,
              )
              .run(
                version,
                input.pageFingerprint,
                input.completePages,
                input.nowIso,
                existingBooklet.id,
              );

            await db
              .prepare(
                'DELETE FROM valoracion_ejercicio WHERE cuadernillo_id = ?',
              )
              .run(existingBooklet.id);
            await db
              .prepare('DELETE FROM paso_desarrollo WHERE cuadernillo_id = ?')
              .run(existingBooklet.id);
            await db
              .prepare(
                'DELETE FROM cuadernillo_pagina WHERE cuadernillo_id = ?',
              )
              .run(existingBooklet.id);
            await db
              .prepare(
                'DELETE FROM trabajo_cola WHERE referencia_entidad_id = ? AND tipo = ?',
              )
              .run(existingBooklet.id, PROCESS_BOOKLET_JOB_TYPE);

            await scheduleSupersededConfirmedObjectsCleanupTx(
              db,
              supersededObjectIds,
              input.nowIso,
            );
          } else {
            await db
              .prepare(
                `INSERT INTO cuadernillo (
                   id,
                   examen_id,
                   inscripcion_id,
                   version,
                   huella_paginas,
                   hojas_completas,
                   estado_proceso,
                   estado_informe,
                   creado_en,
                   actualizado_en
                 ) VALUES (?, ?, ?, 1, ?, ?, 'EN_COLA', 'SIN_GENERAR', ?, ?)`,
              )
              .run(
                effectiveBookletId,
                input.examId,
                input.enrollmentId,
                input.pageFingerprint,
                input.completePages,
                input.nowIso,
                input.nowIso,
              );
          }

          const insertPageStmt = db.prepare(
            `INSERT INTO cuadernillo_pagina (
               id,
               cuadernillo_id,
               numero,
               objeto_imagen_id,
               creado_en
             ) VALUES (?, ?, ?, ?, ?)`,
          );
          for (const page of input.pages) {
            await insertPageStmt.run(
              page.id,
              effectiveBookletId,
              page.number,
              page.objectId,
              input.nowIso,
            );
          }

          await db
            .prepare(
              `INSERT INTO clave_idempotencia (
                 docente_id,
                 tipo_operacion,
                 clave,
                 huella_solicitud,
                 recurso_id,
                 creado_en
               ) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              input.teacherId,
              BOOKLET_IDEMPOTENCY_OPERATION,
              input.idempotencyKey,
              input.requestFingerprint,
              effectiveBookletId,
              input.nowIso,
            );

          await db
            .prepare(
              `INSERT INTO trabajo_cola (
                 id,
                 tipo,
                 referencia_entidad_id,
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
            )
            .run(
              input.jobId,
              PROCESS_BOOKLET_JOB_TYPE,
              effectiveBookletId,
              input.maxAttempts,
              input.nowIso,
              input.nowIso,
              input.nowIso,
            );

          return {
            result: 'CREADO',
            booklet: {
              id: effectiveBookletId,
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
      return await db.transaction(
        async (): Promise<RequestBookletRetryResult> => {
          const row = (await db
            .prepare(
              `SELECT
                 c.id,
                 c.inscripcion_id,
                 c.version,
                 ${waitingForRubric},
                 c.estado_proceso,
                 c.estado_informe,
                 c.actualizado_en,
                 c.incidencia_reintentable,
                 EXISTS (
                   SELECT 1
                   FROM paso_desarrollo pd
                   WHERE pd.cuadernillo_id = c.id
                     AND pd.tipo_error_codigo = 'REVALIDACION_PENDIENTE'
                 ) AS has_selective_revalidation,
                 tc.id AS trabajo_id,
                 tc.etapa_cuadernillo AS trabajo_etapa,
                 tc.intentos AS trabajo_intentos,
                 tc.max_intentos AS trabajo_max_intentos,
                 tc.ultimo_error_codigo AS trabajo_ultimo_error
               FROM cuadernillo c
               INNER JOIN examen ex ON ex.id = c.examen_id
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
               LEFT JOIN LATERAL (
                 SELECT id, etapa_cuadernillo, intentos, max_intentos, ultimo_error_codigo
                 FROM trabajo_cola
                 WHERE referencia_entidad_id = c.id AND tipo = ?
                 ORDER BY creado_en DESC
                 LIMIT 1
               ) tc ON TRUE
               WHERE c.id = ?
                 AND c.examen_id = ?
                 AND ex.paralelo_id = ?
                 AND dm.docente_id = ?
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
                has_selective_revalidation: boolean;
                trabajo_id: string | null;
                trabajo_etapa: ClaimedBookletJob['stage'] | null;
                trabajo_intentos: number | null;
                trabajo_max_intentos: number | null;
                trabajo_ultimo_error: ProcessingIssueCode | null;
              })
            | undefined;

          if (!row) {
            return { result: 'NO_ENCONTRADO' };
          }

          const currentSummary = mapSummary(row);
          if (ACTIVE_STATUSES.has(currentSummary.estado)) {
            return {
              result: 'ACEPTADO',
              booklet: currentSummary,
            };
          }

          await requireProcessingTerm(db, { examId }, true);
          const canRetry =
            (currentSummary.estado === 'FALLIDO' ||
              currentSummary.estado === 'REQUIERE_REVISION') &&
            row.incidencia_reintentable &&
            row.trabajo_id !== null &&
            row.trabajo_intentos !== null &&
            row.trabajo_max_intentos !== null &&
            row.trabajo_intentos < row.trabajo_max_intentos;

          if (!canRetry) {
            return { result: 'REINTENTO_NO_DISPONIBLE' };
          }

          await db
            .prepare(
              `UPDATE trabajo_cola
               SET estado = 'EN_COLA',
                   lease_token = NULL,
                   lease_expira_en = NULL,
                   disponible_en = ?,
                   actualizado_en = ?
               WHERE id = ? AND estado IN ('FALLIDO', 'REQUIERE_REVISION')`,
            )
            .run(nowIso, nowIso, row.trabajo_id);

          const isPdfRetry =
            row.trabajo_etapa === 'GENERANDO_PDF' ||
            row.trabajo_ultimo_error === 'COMPILACION_FALLIDA';
          const isSelectiveComparisonRetry =
            row.trabajo_etapa === 'COMPARANDO' &&
            row.has_selective_revalidation;
          const nextProcessState: BookletProcessState = isPdfRetry
            ? 'POR_CONFIRMAR'
            : isSelectiveComparisonRetry
              ? 'VERIFICANDO'
              : 'EN_COLA';
          const nextReportState: BookletReportState = isPdfRetry
            ? 'PENDIENTE'
            : 'SIN_GENERAR';

          await db
            .prepare(
              `UPDATE cuadernillo
               SET estado_proceso = ?,
                   estado_informe = ?,
                   incidencia_codigo = NULL,
                   incidencia_mensaje = NULL,
                   incidencia_reintentable = FALSE,
                   actualizado_en = ?
               WHERE id = ?`,
            )
            .run(nextProcessState, nextReportState, nowIso, bookletId);

          return {
            result: 'ACEPTADO',
            booklet: {
              id: row.id,
              inscripcionId: row.inscripcion_id,
              version: row.version,
              estado: projectBookletStatus(nextProcessState, nextReportState),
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
          `SELECT id, referencia_entidad_id AS cuadernillo_id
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
           SET estado_proceso = 'FALLIDO',
               incidencia_codigo = 'DEPENDENCIA_TEMPORAL',
               incidencia_mensaje = 'Se agoto el limite de intentos tras vencer la reserva de procesamiento.',
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ? AND estado_informe != 'LISTO' AND estado_proceso != 'CONFIRMADO'`,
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
          `SELECT id, referencia_entidad_id AS cuadernillo_id, intentos, max_intentos
             ${continuePipeline ? ", COALESCE(etapa_cuadernillo, 'TRANSCRIBIENDO') AS stage" : ''}
           FROM trabajo_cola
           WHERE tipo = ?
             AND intentos < max_intentos
             AND (etapa_cuadernillo IS DISTINCT FROM 'COMPARANDO' OR EXISTS (
               SELECT 1 FROM cuadernillo c WHERE c.id=trabajo_cola.referencia_entidad_id AND ${rubricAvailable}
             ))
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
        // The edit archived the old assessment and cleared only its rubric.
        // Pin the replacement in the claim transaction, including across lease recovery.
        await db.prepare(
          `UPDATE valoracion_ejercicio v
           SET rubrica_objeto_id = COALESCE(
             e.rubrica_objeto_id,
             CASE WHEN dm.rubrica_confirmada_en IS NOT NULL THEN dm.rubrica_objeto_id END
           )
           FROM paso_desarrollo pd
           JOIN cuadernillo c ON c.id = pd.cuadernillo_id
           JOIN examen e ON e.id = c.examen_id
           JOIN paralelo p ON p.id = e.paralelo_id
           JOIN docente_materia dm ON dm.id = p.docente_materia_id
           WHERE pd.cuadernillo_id = ?
             AND pd.tipo_error_codigo = 'REVALIDACION_PENDIENTE'
             AND v.cuadernillo_id = pd.cuadernillo_id
             AND v.ejercicio_id = pd.ejercicio_id
             AND v.rubrica_objeto_id IS NULL
             AND e.estado_referencia = 'CONFIRMADA'
             AND e.referencia_version = c.referencia_version_comparada`,
        ).run(candidate.cuadernillo_id);

        await db
          .prepare(
            `UPDATE cuadernillo
             SET referencia_version_comparada = (
               SELECT e.referencia_version
               FROM examen e
               WHERE e.id = cuadernillo.examen_id
                 AND e.estado_referencia = 'CONFIRMADA'
             ),
             rubrica_objeto_comparada_id = COALESCE(
               cuadernillo.rubrica_objeto_comparada_id,
               (
                 SELECT COALESCE(
                   e.rubrica_objeto_id,
                   CASE WHEN dm.rubrica_confirmada_en IS NOT NULL THEN dm.rubrica_objeto_id END
                 )
                 FROM examen e
                 JOIN paralelo p ON p.id = e.paralelo_id
                 JOIN docente_materia dm ON dm.id = p.docente_materia_id
                 WHERE e.id = cuadernillo.examen_id
               )
             )
             WHERE id = ?
               AND (
                 referencia_version_comparada IS NULL
                 OR NOT EXISTS (
                   SELECT 1
                   FROM paso_desarrollo pd
                   WHERE pd.cuadernillo_id = cuadernillo.id
                     AND pd.tipo_error_codigo = 'REVALIDACION_PENDIENTE'
                 )
               )
               AND EXISTS (
                 SELECT 1
                 FROM examen e
                 WHERE e.id = cuadernillo.examen_id
                   AND e.estado_referencia = 'CONFIRMADA'
                   AND e.referencia_version IS NOT NULL
               )`,
          )
          .run(candidate.cuadernillo_id);
      }

      const nextProcessState: BookletProcessState =
        stage === 'TRANSCRIBIENDO'
          ? 'TRANSCRIBIENDO'
          : stage === 'COMPARANDO'
            ? 'VERIFICANDO'
            : 'POR_CONFIRMAR';
      const nextReportState: BookletReportState =
        stage === 'GENERANDO_PDF' ? 'PENDIENTE' : 'SIN_GENERAR';

      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_proceso = ?,
               estado_informe = ?,
               incidencia_codigo = NULL,
               incidencia_mensaje = NULL,
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ? AND estado_informe != 'LISTO' AND estado_proceso != 'CONFIRMADO'`,
        )
        .run(
          nextProcessState,
          nextReportState,
          nowIso,
          candidate.cuadernillo_id,
        );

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
           INNER JOIN objeto_privado op ON op.id = cp.objeto_imagen_id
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
        stage,
        pages,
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
        | {
            estado_referencia: DbExamReferenceStatus;
            incidencia_reintentable: boolean;
          }
        | undefined;

      const referenceStatus = examRow?.estado_referencia ?? 'EN_COLA';
      const terminalFailure =
        examRow?.estado_referencia === 'FALLIDA' &&
        !examRow.incidencia_reintentable;

      let nextProcessState: BookletProcessState = 'ESPERA_REFERENCIA';
      let issueCode: ProcessingIssueCode | null = null;
      let issueMessage: string | null = null;

      if (referenceStatus === 'CONFIRMADA') {
        nextProcessState = 'VERIFICANDO';
      } else if (referenceStatus === 'POR_CONFIRMAR' || terminalFailure) {
        nextProcessState = 'POR_CONFIRMAR';
        issueCode = 'REFERENCIA_INCOMPLETA';
        issueMessage = terminalFailure
          ? TERMINAL_REFERENCE_FAILURE_MESSAGE
          : 'La solucion de referencia del examen requiere revision docente.';
      }

      const jobStatus =
        input.continuePipeline && nextProcessState === 'VERIFICANDO'
          ? 'EN_COLA'
          : input.continuePipeline && nextProcessState === 'POR_CONFIRMAR'
            ? 'REQUIERE_REVISION'
            : 'COMPLETADO';

      const updatedJob = await db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = ?,
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = ?,
               disponible_en = ?,
               actualizado_en = ?
               ${input.continuePipeline ? ", etapa_cuadernillo = 'COMPARANDO', intentos = 0" : ''}
           WHERE id = ?
             AND referencia_entidad_id = ?
             AND tipo = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en > ?`,
        )
        .run(
          jobStatus,
          issueCode,
          input.nowIso,
          input.nowIso,
          input.jobId,
          input.bookletId,
          PROCESS_BOOKLET_JOB_TYPE,
          input.leaseToken,
          input.nowIso,
        );
      if (updatedJob.changes !== 1) return false;

      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_proceso = ?,
               incidencia_codigo = ?,
               incidencia_mensaje = ?,
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ? AND estado_informe != 'LISTO' AND estado_proceso != 'CONFIRMADO'`,
        )
        .run(
          nextProcessState,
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
    readonly observaciones?: readonly Phase1Observation[];
    readonly transcripcion?: readonly TranscribedStep[];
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

      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_proceso = 'POR_CONFIRMAR',
               estado_informe = 'SIN_GENERAR',
               incidencia_codigo = ?,
               incidencia_mensaje = ?,
               incidencia_reintentable = ?,
               actualizado_en = ?
           WHERE id = ? AND estado_informe != 'LISTO' AND estado_proceso != 'CONFIRMADO'`,
        )
        .run(
          input.codigo,
          input.mensaje,
          input.reintentable,
          input.nowIso,
          input.bookletId,
        );

      if (
        input.observaciones !== undefined ||
        input.transcripcion !== undefined
      ) {
        await replaceBookletDevelopmentSteps(
          db,
          input.bookletId,
          { transcription: input.transcripcion ?? [], observations: input.observaciones ?? [] },
        );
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
      const reportFailed = input.codigo === 'COMPILACION_FALLIDA';
      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_proceso = 'FALLIDO',
               estado_informe = CASE WHEN ? THEN 'FALLIDO' ELSE estado_informe END,
               incidencia_codigo = ?,
               incidencia_mensaje = ?,
               incidencia_reintentable = ?,
               actualizado_en = ?
           WHERE id = ? AND estado_informe != 'LISTO' AND estado_proceso != 'CONFIRMADO'`,
        )
        .run(
          reportFailed,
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
